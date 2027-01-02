import type { AccountRequest } from "@tuki/client/shared/session";
import type { Workflow } from "@tuki/protocol";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { peer, peersDir } from "@tuki/testing/paths";
import {
  useServer,
  connect,
  latestChat,
  openThread,
  primary,
  request,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

const id = "registry-test";
const remove = (revision: string) => ({ type: "uninstallAgent" as const, id, revision });
const clean = { type: "cleanAgentFiles" as const };
function registration(installId?: string, revision: string | null = null) {
  const agent: {
    name: string;
    version: string;
    installId?: string;
    command: string[];
    enabled: boolean;
    env?: Record<string, string>;
  } = {
    name: "Example",
    version: revision ? "2.0.0" : "1.0.0",
    installId,
    command: [process.execPath, peer],
    enabled: true,
  };
  return {
    type: "saveAgent" as const,
    id,
    revision,
    agent,
  };
}
function installation(root: string, installId: string) {
  const folder = join(root, "agents", installId);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "install.json"), JSON.stringify({ id, installId }));
  writeFileSync(join(folder, "agent"), "fixture");
  return folder;
}

test("a managed npm adapter and its sign-in terminal use the current app runtime after restart", async (t) => {
  const { root } = await request({ type: "projects" });
  const install = registration(randomUUID());
  assert.ok(install.agent.installId);
  const folder = installation(root, install.agent.installId);
  const script = join(folder, "example agent.mjs");
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
     import { delimiter } from "node:path";
     writeFileSync(new URL("./launch.json", import.meta.url), JSON.stringify({
       exe: process.execPath,
       path: process.env.PATH.split(delimiter),
       args: process.argv.slice(2),
     }));
     await import(${JSON.stringify(pathToFileURL(peer).href)});`,
  );
  install.agent.command = ["tuki:node", script, "--name", "Example agent"];
  install.agent.env = { PATH: folder };
  const [agent] = await request(install);
  assert.ok(agent?.revision);
  const prior = process.env.TUKI_AGENT_NODE;
  t.after(async () => {
    if (prior === undefined) delete process.env.TUKI_AGENT_NODE;
    else process.env.TUKI_AGENT_NODE = prior;
    await restartAfter(0);
  });
  const account = () =>
    request({
      type: "account",
      input: { workspace: root, provider: id, browserAccess: false, id: randomUUID() },
      operation: { type: "account", method: null, logout: false },
    });
  const log = join(folder, "launch.json");
  const lastLaunch = () => JSON.parse(readFileSync(log, "utf8"));
  process.env.TUKI_AGENT_NODE = "node";
  await restartAfter(0);
  await assert.rejects(account(), /Enable this agent/);
  assert.equal(existsSync(log), false);
  for (const name of ["Tuki 1", "Tuki 2"]) {
    const runtime = join(root, name);
    symlinkSync(dirname(process.execPath), runtime, "junction");
    process.env.TUKI_AGENT_NODE = join(runtime, basename(process.execPath));
    await restartAfter(0);
    const result = await account();
    assert.equal(result.type, "account");
    const { terminals } = result;
    assert.ok(terminals[0]);
    const args = ["--name", "Example agent"];
    const path = [runtime, folder];
    const exe = process.platform === "win32" ? process.env.TUKI_AGENT_NODE : process.execPath;
    assert.deepEqual(lastLaunch(), { exe, path, args });
    const terminal = randomUUID();
    await request({
      type: "terminal",
      command: { type: "open", id: terminal, root, cols: 80, rows: 24, login: terminals[0].id },
    });
    let replied = false;
    await t.waitFor(
      async () => {
        const output = primary.terminals
          .filter((packet) => packet.terminal === terminal)
          .map(({ event }) => ("data" in event ? event.data : ""))
          .join("");
        // Answer ConPTY's cursor-position query as the terminal viewer does.
        if (!replied && output.includes("\x1b[6n")) {
          replied = true;
          await request({
            type: "terminal",
            command: { type: "write", id: terminal, data: "\x1b[1;1R" },
          });
        }
        assert.ok(output.includes("ACP login terminal ready"));
        assert.deepEqual(lastLaunch(), { exe, path, args: [...args, "--test-login"] });
      },
      { timeout: 10000 },
    );
    await request({ type: "terminal", command: { type: "close", id: terminal } });
  }
  // Earlier source builds persisted their absolute Node path for npm installations.
  const old = registration(randomUUID(), agent.revision);
  assert.ok(old.agent.installId);
  const previous = installation(root, old.agent.installId);
  const modules = join(previous, "test-build", "node_modules", "example");
  mkdirSync(modules, { recursive: true });
  // Published packages ship JavaScript. Node will not strip types under node_modules.
  const entry = join(modules, "agent.mjs");
  writeFileSync(entry, readFileSync(script));
  old.agent.command = [join(root, "Removed Node", basename(process.execPath)), entry, "--old"];
  old.agent.env = { PATH: previous };
  const [migrated] = await request(old);
  assert.ok(migrated?.revision);
  await account();
  const current = join(root, "Tuki 2");
  assert.deepEqual(JSON.parse(readFileSync(join(modules, "launch.json"), "utf8")), {
    exe: process.platform === "win32" ? process.env.TUKI_AGENT_NODE : process.execPath,
    path: [current, previous],
    args: ["--old"],
  });
  const external = registration(undefined, migrated.revision);
  external.agent.command = [process.execPath, script, "--external"];
  external.agent.env = { PATH: folder };
  const [legacy] = await request(external);
  assert.ok(legacy?.revision);
  await account();
  assert.deepEqual(lastLaunch(), { exe: process.execPath, path: [folder], args: ["--external"] });
  await request(remove(legacy.revision));
  await request(clean);
});

test("two viewers cannot remove or replace a newer installation and web cannot manage files", async (t) => {
  const { root } = await request({ type: "projects" });
  const old = randomUUID();
  const active = randomUUID();
  const prior = installation(root, old);
  const current = installation(root, active);
  const web = await connect(undefined, true);
  await assert.rejects(web.request(registration(old)), /requires the profile owner/);
  await assert.rejects(web.request(clean), /requires the profile owner/);
  const [initial] = await request(registration(old));
  assert.ok(initial?.revision);
  const second = await connect();
  assert.deepEqual(second.views[0].agents, [initial]);
  assert.equal(initial.installId, old);
  await assert.rejects(web.request(remove(initial.revision)), /requires the profile owner/);
  const disable = { type: "enable" as const, id, enabled: false, revision: initial.revision };
  const [disabled] = await web.request(disable);
  assert.ok(disabled?.revision);
  assert.equal(disabled.enabled, false);
  assert.notEqual(initial.revision, disabled.revision);
  await assert.rejects(second.request(remove(initial.revision)), /changed/);
  const stale = randomUUID();
  const abandoned = installation(root, stale);
  await assert.rejects(second.request(registration(stale, initial.revision)), /changed/);
  await assert.rejects(second.request(registration(old, initial.revision)), /changed/);
  const [updated] = await request(registration(active, disabled.revision));
  assert.ok(updated?.revision);
  assert.equal(updated.enabled, false);
  assert.equal(updated.version, "2.0.0");
  assert.equal(updated.installId, active);
  await t.waitFor(() =>
    assert.deepEqual(second.views.findLast((v) => v.agents)?.agents, [updated]),
  );
  await assert.rejects(second.request(disable), /changed/);
  await assert.rejects(request(registration(old, updated.revision)), /no longer available/);
  await assert.rejects(
    request({ ...remove(updated.revision), id: "claude" }),
    /configured by the host/,
  );
  await restartAfter(0);
  assert.deepEqual(primary.views[0].agents, [updated]);
  assert.deepEqual(await request(clean), { removed: 2, retained: 0 });
  assert.equal(existsSync(abandoned), false);
  assert.equal(existsSync(prior), false);
  assert.equal(readFileSync(join(current, "agent"), "utf8"), "fixture");
  assert.deepEqual(await request(remove(updated.revision)), []);
  await assert.rejects(request(remove(updated.revision)), /changed/);
  assert.deepEqual(await request(clean), { removed: 1, retained: 0 });
  assert.deepEqual(await request(clean), { removed: 0, retained: 0 });
  assert.equal(existsSync(current), false);
});

test("a cold agent confirms the saved model before the first prompt", async (t) => {
  const { root } = await request({ type: "projects" });
  const [agent] = await request(registration());
  assert.ok(agent?.revision);
  await assert.rejects(request({ type: "preferences", changes: { defaultModel: "other" } }));
  await assert.rejects(request({ type: "setProjectProvider", root, provider: id, model: " " }));
  await request({
    type: "preferences",
    changes: { provider: id, defaultModel: "other" },
  });
  const viewer = await connect();
  const threadId = await openThread(t, viewer, root, { draft: "First" });
  const { act } = thread(viewer, threadId);
  await request({ type: "preferences", changes: { provider: "claude" } });
  assert.equal((await connect()).views[0].preferences.defaultModel, undefined);
  await t.waitFor(
    () =>
      assert.equal(
        latestChat(viewer, threadId)?.options.find((o) => o.id === "model")?.value,
        "other",
      ),
    { timeout: 15000 },
  );
  const before = viewer.views.length;
  await act({ type: "submit", text: "show checkout and model", expectedModel: "other" });
  await t.waitFor(
    () => {
      const entries = viewer.views.slice(before).flatMap((v) => v.entries?.changed ?? []);
      assert.ok(
        entries.some(([, e]) => e.type === "agent" && e.text === JSON.stringify([root, "other"])),
      );
      assert.equal(latestChat(viewer, threadId)?.status, "ready");
    },
    { timeout: 15000 },
  );
  await act({ type: "disconnect" });

  await request({ type: "setProjectProvider", root, provider: id, model: "unavailable" });
  const second = await openThread(t, viewer, root, { draft: "Do not send on another model" });
  const { act: retry } = thread(viewer, second);
  const start = viewer.views.length;
  await t.waitFor(() => assert.match(latestChat(viewer, second)?.modelError ?? "", /model/i), {
    timeout: 15000,
  });
  await assert.rejects(retry({ type: "submit", text: "Do not send on another model" }));
  assert.equal(
    (await connect(second)).views[0].threads[second]?.draft,
    "Do not send on another model",
  );
  assert.equal(!!latestChat(viewer, second)?.paused, false);
  const entries = viewer.views.slice(start).flatMap((v) => v.entries?.changed ?? []);
  assert.ok(!entries.some(([, e]) => e.type === "user" || e.type === "agent"));
  await retry({ type: "disconnect" });
  await request(remove(agent.revision));
});

test("live sessions and schedules block removal, disconnected history survives and defaults reset", async (t) => {
  const { root } = await request({ type: "projects" });
  const [agent] = await request(registration());
  assert.ok(agent?.revision);
  await request({
    type: "preferences",
    changes: { provider: id, labScheduledTasks: true, labWorkflows: true },
  });
  await request({ type: "setProjectProvider", root, provider: id });
  const other = await connect();
  const threadId = await openThread(t, other, root, { provider: id });
  const { act } = thread(other, threadId);
  await act({ type: "connect" });
  await t.waitFor(() => assert.equal(other.views.findLast((v) => v.chat)?.chat?.status, "ready"), {
    timeout: 15000,
  });
  await assert.rejects(request(remove(agent.revision)), /Disconnect/);
  assert.equal((await request({ type: "agents" }))[0]?.inUse, true);
  await assert.rejects(request(registration(undefined, agent.revision)), /Disconnect/);
  await act({ type: "setDraft", draft: "Keep this agent history" });
  await act({ type: "disconnect" });
  const task = await request({
    type: "createSchedule",
    spec: {
      name: "Report",
      root,
      provider: id,
      prompt: "identify",
      timing: { type: "interval", minutes: 90 },
    },
  });
  await assert.rejects(request(remove(agent.revision)), /scheduled tasks/);
  const disable = { type: "enable" as const, id, enabled: false, revision: agent.revision };
  await assert.rejects(request(disable), /Pause.*scheduled tasks/);
  const paused = await request({
    type: "setScheduleEnabled",
    id: task.id,
    revision: task.revision,
    enabled: false,
  });
  const workflow = await request({
    type: "createWorkflow",
    root,
    definition: {
      name: "Agent review",
      trigger: { type: "schedule", timing: { type: "interval", minutes: 20 } },
      steps: [
        { id: "review", run: { type: "agents", agents: [{ provider: id, prompt: "inspect" }] } },
      ],
    },
  });
  const target = (flow: Workflow) => ({
    root,
    id: flow.id,
    revision: flow.revision,
  });
  const active = await request({
    type: "setWorkflowEnabled",
    target: target(workflow),
    enabled: true,
  });
  await assert.rejects(request(disable), /Pause.*workflow/);
  const stopped = await request({
    type: "setWorkflowEnabled",
    target: target(active),
    enabled: false,
  });
  const [disabled] = await request(disable);
  assert.ok(disabled?.revision);
  await assert.rejects(request({ type: "runWorkflow", target: target(stopped) }), /enabled agent/);
  await assert.rejects(request(remove(disabled.revision)), /workflows/);
  await request({ type: "deleteWorkflow", target: target(stopped) });
  const key = { id: task.id, revision: paused.revision };
  await assert.rejects(request({ type: "runSchedule", ...key }), /enabled agent/);
  await assert.rejects(
    request({ type: "setScheduleEnabled", ...key, enabled: true }),
    /enabled agent/,
  );
  const after = (await connect()).views[0].schedules.find((s) => s.id === task.id);
  assert.deepEqual(after, paused);
  await request({ type: "deleteSchedule", ...key });
  await request(remove(disabled.revision));
  await restartAfter(0);
  const view = (await connect(threadId)).views[0];
  assert.equal(view.threads[threadId]?.provider, id);
  assert.equal(view.threads[threadId]?.draft, "Keep this agent history");
  assert.notEqual(view.preferences.provider, id);
  assert.equal(view.preferences.overrides[root], undefined);
  assert.deepEqual(view.agents, []);
});

test("reinstalling an agent invalidates a pending sign-in from its old session", async () => {
  const { root } = await request({ type: "projects" });
  const install = registration();
  install.agent.command = [process.execPath, join(peersDir, "capabilities.ts"), "--login-form"];
  const [previous] = await request(install);
  assert.ok(previous?.revision);
  const viewer = await connect();
  const input = { workspace: root, provider: id, browserAccess: false, id: randomUUID() };
  const account = (operation: AccountRequest) =>
    viewer.request({ type: "account", input, operation });
  const question = await account({ type: "account", method: "test", logout: false });
  assert.equal(question.type, "question");
  assert.equal(question.message, "Account name");
  await request(remove(previous.revision));
  const [current] = await request(install);
  assert.ok(current?.revision);
  await assert.rejects(
    account({
      type: "answer",
      requestId: question.requestId,
      action: "accept",
      content: JSON.stringify({ name: "Work" }),
    }),
    /expired/,
  );
  await request(remove(current.revision));
});

test("cleanup refuses unrelated records, junctions and untracked folders", async () => {
  const { root } = await request({ type: "projects" });
  const wrong = randomUUID();
  const linked = randomUUID();
  const prior = installation(root, wrong);
  writeFileSync(
    join(prior, "install.json"),
    JSON.stringify({ installId: wrong, id: "registry-other" }),
  );
  const untracked = installation(root, randomUUID());
  const other = join(root, "other");
  mkdirSync(other);
  writeFileSync(join(other, "install.json"), JSON.stringify({ installId: linked, id }));
  symlinkSync(other, join(root, "agents", linked), "junction");
  for (const key of [wrong, linked]) {
    const [agent] = await request(registration(key));
    assert.ok(agent?.revision);
    await request(remove(agent.revision));
  }
  assert.deepEqual(await request(clean), { removed: 0, retained: 2 });
  for (const folder of [prior, untracked, other])
    assert.equal(existsSync(join(folder, "install.json")), true);
});

test("local providers require opt-in and keep their identity after restart", async (t) => {
  const { root } = await request({ type: "projects" });
  const options = { dataDir: join(root, "local-providers"), noAdapters: true };
  await restartAfter(0, options);
  t.after(() => restartAfter(0));
  const web = await connect(undefined, true);
  const selected = primary.views[0].selected;
  const { act } = thread(primary, selected);
  await act({ type: "setDraft", draft: "Waiting for a model" });
  await assert.rejects(
    act({ type: "submit", text: "Waiting for a model" }),
    /Choose an enabled agent/,
  );
  for (const id of ["claude", "codex"]) {
    const install = { ...registration(), id };
    await assert.rejects(web.request(install), /requires the profile owner/);
    await assert.rejects(act({ type: "changeProvider", provider: id }), /Choose an enabled agent/);
    const saved = await request(install);
    const agent = saved.find((a) => a.id === id);
    assert.ok(agent?.revision);
    await t.waitFor(() =>
      assert.ok(web.views.findLast((v) => v.agents)?.agents?.some((a) => a.id === id)),
    );
    if (id === "codex") {
      const created = await openThread(t, web, root, { draft: "Implicit default" });
      await t.waitFor(() =>
        assert.equal(
          web.views.findLast((v) => v.threads?.[created])?.threads?.[created]?.provider,
          "codex",
        ),
      );
      assert.equal((await connect(selected)).views[0].threads[selected]?.provider, "claude");
    }
    const before = primary.views.length;
    await act({ type: "changeProvider", provider: id });
    await t.waitFor(
      () =>
        assert.equal(latestChat({ views: primary.views.slice(before) }, selected)?.status, "ready"),
      { timeout: 15000 },
    );
    assert.equal((await connect(selected)).views[0].threads[selected]?.provider, id);
    await act({ type: "disconnect" });
    await request({ type: "enable", id, revision: agent.revision, enabled: false });
    await assert.rejects(act({ type: "connect" }), /Choose an enabled agent/);
  }
  await restartAfter(0, options);
  const snapshot = primary.views[0];
  assert.deepEqual(snapshot.builtinProviders, []);
  assert.deepEqual(snapshot.agents.map((a) => [a.id, a.enabled]).sort(), [
    ["claude", false],
    ["codex", false],
  ]);
  assert.equal(snapshot.threads[selected]?.provider, "codex");
  assert.equal(snapshot.threads[selected]?.draft, "Waiting for a model");
});
