import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempDisposableSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { peer, peersDir } from "@tuki/testing/paths";
import {
  useServer,
  connect,
  createRpcProfile,
  latestChat,
  primary,
  requiredChat,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

test("new chats use viewer defaults once, without granting existing sessions or agent control of defaults", async (t) => {
  const viewer = await connect();
  const { root } = await viewer.request({ type: "projects" });
  const open = async () => {
    const previous = viewer.views.at(-1)!.selected;
    await viewer.request({
      type: "newThread",
      root,
      provider: "claude",
      draft: "",
      parentId: null,
    });
    await t.waitFor(
      () => {
        const id = viewer.views.at(-1)!.selected;
        assert.notEqual(id, previous);
        assert.ok(latestChat(viewer, id)?.workspaceTools);
      },
      { timeout: 15000 },
    );
    return thread(viewer, viewer.views.at(-1)!.selected);
  };
  const first = await open();
  const state = () => requiredChat(viewer, first.threadId);
  assert.equal(
    state().workspaceTools?.enabled,
    true,
    "New chats must apply the workspace tools default on discovery",
  );
  assert.equal(state().browserAccess, true);
  assert.equal((await first.call(t, "tuki_settings_read")).fontSize, 14);
  const defaults = { defaultBrowserAccess: false, defaultWorkspaceTools: false };
  assert.ok((await first.call(t, "tuki_settings_update", defaults)).error);
  assert.ok((await first.call(t, "tuki_settings_update", { openLinksExternally: true })).error);
  for (const key of [
    "labWorkflows",
    "labScheduledTasks",
    "labContexts",
    "labThreadProfiler",
    "labPinnedPhrases",
    "labHome",
  ] as const) {
    assert.match(
      (await first.call(t, "tuki_settings_update", { [key]: true })).error,
      /Invalid arguments/,
    );
    assert.equal((await connect()).views[0].preferences[key], false);
  }
  const other = await connect(first.threadId, true);
  await other.request({ type: "preferences", changes: { labHome: true } });
  const homeLayout = [{ section: "recent", hidden: true }];
  assert.match(
    (await first.call(t, "tuki_settings_update", { homeLayout })).error,
    /Invalid arguments/,
  );
  assert.deepEqual((await connect()).views[0].preferences.homeLayout, []);
  await other.request({ type: "preferences", changes: { labHome: false } });
  assert.equal(other.views[0].preferences.defaultBrowserAccess, true);
  assert.equal(other.views[0].preferences.defaultWorkspaceTools, true);
  assert.equal(other.views[0].preferences.openLinksExternally, false);
  await other.request({ type: "preferences", changes: defaults });
  assert.equal((await connect(first.threadId)).views[0].chat.workspaceTools?.enabled, true);
  assert.equal(state().browserAccess, true);
  await first.act({ type: "disconnect" });
  assert.match((await first.call(t, "tuki_settings_read")).error, /workspace tools/i);
  assert.equal(state().browserAccess, false);
  const second = await open();
  const next = latestChat(viewer, second.threadId);
  assert.ok(next);
  assert.equal(next.browserAccess, false);
  assert.equal(next.workspaceTools?.enabled, false);
  await other.request({ type: "resetPreferences" });
  assert.equal((await connect()).views[0].preferences.defaultWorkspaceTools, true);
  assert.equal(latestChat(viewer, second.threadId)?.workspaceTools?.enabled, false);
});

async function workspace(t: TestContext) {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  await client.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  const ready = () =>
    client.views.find(
      (v, i) => i && v.selected !== client.views[0].selected && v.chat?.workspaceTools,
    );
  await t.waitFor(() => assert.ok(ready()), { timeout: 15000 });
  const initial = ready();
  assert.ok(initial?.chat?.workspaceTools);
  // Writes are refused until the connection reports its settings.
  await t.waitFor(() => assert.ok(latestChat(client, initial.selected)?.options.length), {
    timeout: 15000,
  });
  const agent = thread(client, initial.selected);
  await agent.act({ type: "setDraft", draft: "Shared workspace" });
  await agent.act({ type: "setDraft", draft: "" });
  await agent.access(true, initial.chat.workspaceTools.revision);
  return agent;
}

test("an agent cannot register an alias of a removed project", async (t) => {
  const { call } = await workspace(t);
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-removed-"));
  const root = dir.path;
  assert.equal((await call(t, "tuki_project_create", { root })).root, root);
  const viewer = await connect();
  const { projectFolders, resourceRevision } = viewer.views[0];
  const projectId = projectFolders.find((f) => f.root === root)?.id;
  assert.ok(projectId);
  await viewer.request({ type: "removeProject", projectId, revision: resourceRevision });
  const alias = root + sep + ".";
  const reply = await call(t, "tuki_project_create", { root: alias });
  assert.match(String(reply.error), /Reopen this project/);
  assert.ok(!(await connect()).views[0].projects.includes(alias));
});

test("agent messages need one live review and refusals never reach the destination", async (t) => {
  const p = await workspace(t);
  const other = await connect(p.threadId, true);
  const { threadId, taskId } = await p.call(t, "tuki_thread_launch", {
    title: "Report",
    message: "first",
  });
  assert.equal((await p.call(t, "task_wait", { taskId })).result, "Received: first");
  const child = await connect(threadId);
  const before = child.views.length;
  const send = () => p.call(t, "tuki_thread_send", { threadId, message: "follow up" });
  const mode = (agentMessages: "off" | "onRequest" | "automatic") =>
    other.request({ type: "preferences", changes: { agentMessages } });
  assert.equal(other.views[0].preferences.agentMessages, "onRequest");
  assert.ok((await p.call(t, "tuki_settings_update", { agentMessages: "automatic" })).error);
  await mode("off");
  assert.match(
    (await send()).error ?? "",
    /messages are off/i,
    "Off must refuse a follow-up before it starts a turn",
  );
  await mode("onRequest");
  const review = async () => {
    await t.waitFor(() => assert.ok(requiredChat(other, p.threadId).agentMessageRequest));
    const request = requiredChat(other, p.threadId).agentMessageRequest!;
    assert.equal(request.targetId, threadId);
    assert.equal(request.message, "follow up");
    return {
      type: "answerAgentMessage" as const,
      threadId: p.threadId,
      requestId: request.requestId,
      approve: true,
    };
  };
  const declined = send();
  const first = await review();
  await other.request({ ...first, approve: false });
  assert.match((await declined).error, /declined/i);
  const changed = send();
  const second = await review();
  await mode("off");
  await mode("onRequest");
  await assert.rejects(other.request(second));
  assert.ok((await changed).error);
  const revoked = send();
  const third = await review();
  const grant = () => requiredChat(p.client, p.threadId).workspaceTools!;
  await p.access(false, grant().revision);
  assert.ok((await revoked).error);
  await t.waitFor(() => assert.equal(grant().enabled, false));
  await p.access(true, grant().revision);
  await assert.rejects(other.request(third));
  assert.ok(
    child.views
      .slice(before)
      .every((v) => !v.entries?.changed.length && v.chat?.status !== "working"),
  );
  assert.deepEqual((await connect(threadId)).views[0].outbox.queue, []);
  await p.act({
    type: "submit",
    text:
      "tuki:" +
      JSON.stringify({ name: "tuki_thread_send", arguments: { threadId, message: "follow up" } }),
  });
  const stopped = await review();
  await p.act({ type: "stop" });
  await assert.rejects(other.request(stopped));
  await t.waitFor(() => {
    const chat = requiredChat(other, p.threadId);
    assert.equal(chat.agentMessageRequest, undefined);
    assert.equal(chat.status, "ready");
  });
  const stale = send();
  const ticket = await review();
  await assert.rejects(child.request(ticket), /Select/);
  await thread(child, threadId).act({ type: "setBrowserAccess", enabled: true });
  await other.request(ticket);
  assert.match((await stale).error, /permissions/);
  await thread(child, threadId).act({ type: "setBrowserAccess", enabled: false });
  const allowed = send();
  const current = await review();
  await assert.rejects(other.request(first));
  const answers = await Promise.allSettled([other.request(current), p.client.request(current)]);
  assert.equal(answers.filter((a) => a.status === "fulfilled").length, 1);
  const receipt = await allowed;
  assert.equal(
    (await p.call(t, "task_wait", { taskId: receipt.taskId })).result,
    "Received: follow up",
  );
  await assert.rejects(other.request(current));
  const history = await p.call(t, "tuki_thread_read", { threadId });
  assert.deepEqual(
    history.messages.map((m: { text: string }) => m.text),
    ["first", "Received: first", "follow up", "Received: follow up"],
  );
});

test("agent message preferences persist but pending sends do not survive a restart", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const restart = () => restartAfter(0, { dataDir: profile.path });
  await restart();
  await primary.request({ type: "preferences", changes: { agentMessages: "off" } });
  await restart();
  assert.equal(primary.views[0].preferences.agentMessages, "off");
  const p = await workspace(t);
  const { threadId, taskId } = await p.call(t, "tuki_thread_launch", {
    title: "Report",
    message: "original",
  });
  assert.equal((await p.call(t, "task_wait", { taskId })).result, "Received: original");
  await primary.request({ type: "preferences", changes: { agentMessages: "onRequest" } });
  await p.act({
    type: "submit",
    text:
      "tuki:" +
      JSON.stringify({
        name: "tuki_thread_send",
        arguments: { threadId, message: "never deliver" },
      }),
  });
  const pending = () => requiredChat(p.client, p.threadId).agentMessageRequest;
  await t.waitFor(() => assert.ok(pending()));
  const requestId = pending()!.requestId;
  await restart();
  const reopened = await connect(p.threadId);
  assert.equal(reopened.views[0].chat.agentMessageRequest, undefined);
  await assert.rejects(
    reopened.request({
      type: "answerAgentMessage",
      threadId: p.threadId,
      requestId,
      approve: true,
    }),
  );
  const target = (await connect(threadId)).views[0];
  assert.deepEqual(target.outbox.queue, []);
  assert.ok(!JSON.stringify(target.entries).includes("never deliver"));
});

test("whiteboard access belongs to this thread and stale agent edits cannot change another shape", async (t) => {
  const agent = await workspace(t);
  const viewer = await connect(agent.threadId);
  const call = (args: Record<string, unknown>) => agent.call(t, "tuki_whiteboard", args);
  const board = (action: import("@tuki/protocol").BoardAction) =>
    viewer.request({ type: "board", threadId: agent.threadId, action });
  const box = {
    id: "fixed",
    type: "rectangle",
    x: 120,
    y: 24,
    width: 100,
    height: 50,
  };
  const initial = await board({ type: "publish", elements: [box] });
  assert.match(
    String((await call({ action: "read" })).error),
    /access/i,
    "Board read requires opt-in",
  );
  const view = await board({
    type: "agent",
    revision: initial.revision,
    access: "view",
  });
  assert.deepEqual((await call({ action: "read" })).elements, [box]);
  assert.deepEqual(await call({ action: "export" }), {
    type: "excalidraw",
    version: 2,
    source: "Tuki",
    elements: [box],
    files: {},
    appState: {},
  });
  assert.match((await call({ action: "read", threadId: "other" })).error, /invalid arguments/i);
  const shape = {
    type: "text",
    text: "Trail",
    x: 10,
    y: 20,
    width: 90,
    height: 26,
  };
  const add = (revision: string) => call({ action: "add", revision, shape });
  assert.ok((await add(view.revision)).error);
  const edit = await board({
    type: "agent",
    revision: view.revision,
    access: "edit",
  });
  const created = await add(edit.revision);
  assert.ok(created.id);
  assert.match((await add(edit.revision)).error, /changed/i);
  const after = await board({ type: "read" });
  assert.deepEqual(after.elements?.[0], box);
  assert.equal(after.elements?.length, 2);
  assert.partialDeepStrictEqual(after.elements![1], { text: "Trail" });
  const moved = await call({
    action: "update",
    id: created.id,
    revision: after.revision,
    shape: { x: 99 },
  });
  assert.ok(moved.revision);
  assert.equal((await call({ action: "read" })).elements[1].x, 99);
  await call({ action: "remove", id: created.id, revision: moved.revision });
  const remaining = await board({ type: "read" });
  assert.deepEqual(remaining.elements, [box]);
  await board({ type: "agent", revision: remaining.revision, access: "off" });
  assert.match((await call({ action: "read" })).error, /access/i);
});

test("agents curate project resources without changing another project or the underlying files", async (t) => {
  const agent = await workspace(t);
  const viewer = await connect(agent.threadId);
  const projectId = viewer.views[0].projectFolders!.find((f) => f.primary)!.id!;
  const list = () => viewer.request({ type: "projectResources", projectId });
  const call = (args: Record<string, unknown>) => agent.call(t, "tuki_project_resources", args);
  const add = {
    action: "save",
    category: "documentation",
    target: "https://GUIDE.example.org:443/start",
    title: "Getting started",
    description: "Setup instructions",
  };
  const item = await call(add);
  assert.equal(item.target, "https://guide.example.org/start");
  assert.equal(item.source, "agent");
  assert.deepEqual(
    await list(),
    [item],
    "Saving a resource must publish the exact reference to another viewer",
  );
  assert.deepEqual((await call({ action: "list", search: "setup" })).items, [item]);
  assert.deepEqual((await call({ action: "list", search: "absent" })).items, []);
  const other = await connect();
  await other.request({ type: "createProject", name: "Independent", git: false });
  const another = () =>
    other.views
      .flatMap((v) => v.projectFolders ?? [])
      .find((f) => f.primary && f.name === "Independent")?.id;
  await t.waitFor(() => assert.ok(another()));
  assert.deepEqual(await other.request({ type: "projectResources", projectId: another()! }), []);
  await assert.rejects(
    other.request({ type: "dismissResource", projectId: another()!, revision: item.revision }),
    /changed/,
  );
  assert.match((await call({ ...add, projectId: "another" })).error, /Invalid arguments/);
  assert.match((await call({ ...add, target: item.target })).error, /changed/);
  for (const target of [
    "javascript:alert(1)",
    "https://user@example.org",
    "https://example.org/?token=private",
    "file:///outside",
  ]) {
    assert.ok((await call({ ...add, target })).error);
  }
  for (const target of ["../other", ".env", "/absolute"]) {
    assert.ok((await call({ ...add, category: "file", target })).error);
  }
  const revised = await call({
    ...add,
    revision: item.revision,
    title: "Install",
  });
  assert.notEqual(revised.revision, item.revision);
  assert.equal(revised.title, "Install");
  assert.deepEqual((await call({ action: "list" })).items, [revised]);
  assert.match((await call({ action: "retire", revision: item.revision })).error, /changed/);
  const site = await call({
    ...add,
    category: "website",
    title: "Dashboard",
    target: "https://status.example.org/",
  });
  assert.deepEqual(await call({ action: "retire", revision: revised.revision }), { retired: true });
  assert.deepEqual(await list(), [site]);
  assert.deepEqual(await viewer.request({ type: "projectResources", projectId, offset: 1 }), []);
  await assert.rejects(
    viewer.requestRaw({ type: "projectResources", projectId, offset: -1 }),
    /Invalid workspace command/,
  );
  await assert.rejects(
    viewer.request({
      type: "dismissResource",
      projectId,
      revision: item.revision,
    }),
    /changed/,
  );
  await viewer.request({
    type: "dismissResource",
    projectId,
    revision: site.revision,
  });
  assert.deepEqual(await list(), []);
  assert.ok((await call({ ...add, target: site.target })).error);
  const grant = requiredChat(viewer, agent.threadId).workspaceTools!;
  await agent.access(false, grant.revision);
  assert.match((await call({ action: "list" })).error, /workspace tools/i);
  assert.deepEqual(await list(), []);
});

test("a linked working folder shares web resources while local files stay scoped", async (t) => {
  using folder = mkdtempDisposableSync(join(tmpdir(), "tuki-references-"));
  const main = await workspace(t);
  const viewer = await connect(main.threadId);
  const initial = viewer.views[0];
  const projectId = initial.projectFolders.find(
    (f) => f.root === initial.threads[main.threadId]!.workspace,
  )!.id!;
  const root = folder.path;
  await viewer.request({ type: "preferences", changes: { labContexts: true } });
  await viewer.request({ type: "linkFolder", threadId: main.threadId, projectId, root });
  const site = await main.call(t, "tuki_project_resources", {
    action: "save",
    category: "website",
    title: "Map",
    target: "https://maps.example.org/",
    description: "",
  });
  assert.ok(site.revision);
  await viewer.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  const selected = () => viewer.views.at(-1)!.selected;
  await t.waitFor(
    () => {
      assert.notEqual(selected(), main.threadId);
      assert.ok(latestChat(viewer, selected())?.workspaceTools);
    },
    { timeout: 15000 },
  );
  const linked = thread(viewer, selected());
  assert.deepEqual((await linked.call(t, "tuki_project_resources", { action: "list" })).items, [
    site,
  ]);
  const ref = await linked.call(t, "tuki_project_resources", {
    action: "save",
    category: "folder",
    title: "Maps",
    target: "maps",
    description: "",
  });
  assert.ok(ref.error);
  mkdirSync(join(root, "maps"));
  const saved = await linked.call(t, "tuki_project_resources", {
    action: "save",
    category: "folder",
    title: "Maps",
    target: "maps",
    description: "",
  });
  assert.equal(saved.root, root);
  const rows = () => viewer.request({ type: "projectResources", projectId });
  assert.equal((await rows()).length, 2);
  assert.deepEqual((await main.call(t, "tuki_project_resources", { action: "list" })).items, [
    site,
  ]);
  assert.ok(
    (await main.call(t, "tuki_project_resources", { action: "retire", revision: saved.revision }))
      .error,
  );
  await linked.act({ type: "deleteThread" });
  assert.deepEqual(await main.call(t, "tuki_project_delete", { root }), { removed: root });
  assert.deepEqual(await rows(), [site]);
  await main.call(t, "tuki_project_resources", { action: "retire", revision: site.revision });
  await viewer.request({ type: "preferences", changes: { labContexts: false } });
});

test("a pending permission can be revoked before the first adapter connects", async (t) => {
  const viewer = await connect();
  const { root } = await viewer.request({ type: "projects" });
  await viewer.request({ type: "addRoot", root });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
  const id = viewer.views.at(-1)!.selected;
  const current = () => requiredChat(viewer, id);
  assert.equal(current().workspaceTools, undefined);
  assert.equal(current().pendingWorkspaceTools?.enabled, true);
  const stale = current().pendingWorkspaceTools!.revision;
  const second = thread(await connect(id), id);
  await second.access(false, stale);
  const owner = thread(viewer, id);
  await assert.rejects(owner.access(true, stale), /changed/);
  assert.match((await owner.call(t, "tuki_settings_read")).error, /workspace tools/i);
  assert.equal(current().workspaceTools?.enabled, false);
  assert.equal(current().pendingWorkspaceTools, undefined);
  assert.equal(current().browserAccess, true);
});

for (const protocol of ["v1", "v2"]) {
  test(protocol + " plan mode refuses a project write on the first turn", async (t) => {
    const viewer = await connect();
    const { root } = await viewer.request({ type: "projects" });
    const provider = "registry-" + randomUUID();
    await viewer.request({
      type: "saveAgent",
      revision: null,
      id: provider,
      agent: {
        name: "Planning agent",
        version: "1",
        enabled: true,
        command: [process.execPath, join(peersDir, "capabilities.ts"), "--workspace", protocol],
        env: { TUKI_TEST_WORKSPACE_MODE: "plan" },
      },
    });
    await viewer.request({ type: "newThread", root, provider, draft: "", parentId: null });
    await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
    const agent = thread(viewer, viewer.views.at(-1)!.selected);
    const observer = await connect(agent.threadId);
    const projectId = observer.views[0].projectFolders!.find((f) => f.primary)!.id!;
    const list = () => observer.request({ type: "projectResources", projectId });
    const before = await list();
    assert.equal(requiredChat(viewer, agent.threadId).status, "idle");
    const result = await agent.call(t, "tuki_project_resources", {
      action: "save",
      category: "documentation",
      target: "https://example.org/planning/" + protocol,
      title: "Planning guide",
      description: "",
    });
    assert.match(result.error, /still starting|read-only or planning/i);
    const chat = requiredChat(viewer, agent.threadId);
    assert.equal(chat.workspaceTools?.enabled, true);
    assert.equal(chat.options.find((o) => o.id === "mode")?.value, "plan");
    assert.deepEqual(await list(), before, "a first-turn plan must leave project resources intact");
  });

  test(protocol + " relays workspace tools only when supported and authorized", async (t) => {
    for (const supported of [false, true]) {
      const client = await connect();
      const { root } = await client.request({ type: "projects" });
      const provider = "registry-" + randomUUID();
      const command = [
        process.execPath,
        join(peersDir, "capabilities.ts"),
        supported ? "--workspace" : "--no-mcp",
        protocol,
      ];
      await client.request({
        type: "saveAgent",
        revision: null,
        id: provider,
        agent: { name: "Relay", version: "1", command, enabled: true },
      });
      await client.request({ type: "newThread", root, provider, draft: "", parentId: null });
      await t.waitFor(() =>
        assert.notEqual(client.views.at(-1)!.selected, client.views[0].selected),
      );
      const agent = thread(client, client.views.at(-1)!.selected);
      await agent.act({ type: "connect" });
      const chat = () => requiredChat(client, agent.threadId);
      await t.waitFor(() => assert.equal(chat().status, "ready"), { timeout: 15000 });
      if (!supported) {
        assert.equal(chat().workspaceTools, undefined);
        await assert.rejects(agent.access(true, "invented"), /unavailable/);
        continue;
      }
      await t.waitFor(() => assert.ok(chat().workspaceTools));
      assert.equal(chat().workspaceTools?.enabled, true);
      await agent.access(false, chat().workspaceTools!.revision);
      assert.match((await agent.call(t, "tuki_settings_read")).error, /workspace tools/i);
      await agent.access(true, chat().workspaceTools!.revision);
      const fontSize = protocol === "v1" ? 15 : 16;
      assert.equal((await agent.call(t, "tuki_settings_update", { fontSize })).fontSize, fontSize);
      assert.equal((await connect()).views[0].preferences.fontSize, fontSize);
    }
  });
}

test("workspace tools need a live grant and reject stale viewer decisions", async (t) => {
  const id = primary.views[0].selected;
  const { call, access, act } = thread(primary, id);
  const names = await call(t);
  assert.deepEqual(names.sort(), [
    "delegate_task",
    "delegate_tasks",
    "delete_scheduled_task",
    "github",
    "html_preview",
    "html_render",
    "list_scheduled_tasks",
    "orchestrator_capabilities",
    "preview_action",
    "preview_open",
    "preview_screenshot",
    "preview_snapshot",
    "preview_status",
    "request_secret",
    "run_scheduled_task_now",
    "schedule_task",
    "set_scheduled_task_enabled",
    "task_answer",
    "task_cancel",
    "task_group_wait",
    "task_status",
    "task_wait",
    "tuki_attachment_discard",
    "tuki_attachment_prepare_upload",
    "tuki_label_create",
    "tuki_label_list",
    "tuki_project_create",
    "tuki_project_delete",
    "tuki_project_list",
    "tuki_project_read",
    "tuki_project_resources",
    "tuki_project_update",
    "tuki_queue",
    "tuki_settings_read",
    "tuki_settings_update",
    "tuki_tasks",
    "tuki_theme_read",
    "tuki_theme_set",
    "tuki_thread_configure",
    "tuki_thread_interrupt",
    "tuki_thread_labels",
    "tuki_thread_launch",
    "tuki_thread_list",
    "tuki_thread_organize",
    "tuki_thread_read",
    "tuki_thread_search",
    "tuki_thread_send",
    "tuki_thread_send_attachments",
    "tuki_thread_update",
    "tuki_whiteboard",
    "worktree_list",
    "worktree_status",
  ]);
  const guide = readFileSync(
    new URL("../../../../docs/src/content/docs/agents/tools.mdx", import.meta.url),
    "utf8",
  );
  // The extra history tool is advertised only after sending a handoff.
  for (const name of [...names, "read_handoff_message"]) {
    assert.ok(
      guide.includes("`" + name + "`"),
      "Document the scope of " + name + " in agents/tools",
    );
  }
  assert.match((await call(t, "list_scheduled_tasks")).error, /workspace tools/i);
  assert.match((await call(t, "tuki_tasks", { action: "list" })).error, /workspace tools/i);
  assert.match((await call(t, "tuki_theme_read")).error, /workspace tools/i);
  const other = await connect(id);
  assert.ok(other.views[0].chat.workspaceTools);
  assert.equal(other.views[0].chat.workspaceTools.enabled, false);
  const stale = other.views[0].chat.workspaceTools.revision;
  await access(true, stale);
  const observer = thread(other, id);
  await assert.rejects(observer.access(true, stale), /changed/);
  const active = (await connect(id)).views[0].chat.workspaceTools;
  assert.ok(active);
  assert.equal(active.enabled, true);
  await observer.access(false, active.revision);
  await assert.rejects(access(true, stale), /changed/);
  const denied = await call(t, "delegate_task", {
    title: "Denied",
    task: "Do not run",
    start: true,
  });
  assert.match(denied.error, /workspace tools/i);
  const off = (await connect(id)).views[0].chat.workspaceTools;
  assert.ok(off);
  await access(true, off.revision);
  await act({ type: "disconnect" });
  assert.equal((await connect(id)).views[0].chat.workspaceTools, undefined);
  assert.match((await call(t, "tuki_settings_read")).error, /workspace tools/i);
  await assert.rejects(access(true, off.revision), /changed/);
});

test("project tools report the managed name and effective agent after linking and clearing overrides", async (t) => {
  const { call } = await workspace(t);
  using folder = mkdtempDisposableSync(join(tmpdir(), "tuki-link-"));
  const viewer = await connect();
  await viewer.request({ type: "createProject", name: "Orchard", git: false });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
  const threadId = viewer.views.at(-1)!.selected;
  const view = (await connect(threadId)).views[0];
  const main = view.threads[threadId]!.workspace;
  const projectId = view.projectFolders.find((f) => f.root === main)?.id;
  assert.ok(projectId);
  const root = folder.path;
  await viewer.request({ type: "preferences", changes: { labContexts: true } });
  await viewer.request({ type: "linkFolder", threadId, projectId, root });
  const provider = view.preferences.provider === "codex" ? "claude" : "codex";
  const updated = await call(t, "tuki_project_update", { root: main, provider });
  assert.equal(updated.title, "Orchard");
  const linked = await call(t, "tuki_project_read", { root });
  assert.equal(linked.provider, provider);
  assert.equal(linked.inheritsProvider, true);
  assert.equal(linked.title, "Orchard");
  const changed = await call(t, "tuki_project_update", {
    root,
    provider: view.preferences.provider,
  });
  assert.equal(changed.inheritsProvider, false);
  assert.equal(changed.provider, view.preferences.provider);
  const cleared = await call(t, "tuki_project_update", { root, provider: null });
  assert.deepEqual(cleared, linked);
  const list = await call(t, "tuki_project_list");
  assert.deepEqual(
    list.projects.find((p: { root: string }) => p.root === root),
    linked,
  );
  await viewer.request({ type: "setProjectDisplay", projectId, title: "Orchard notes" });
  assert.equal((await call(t, "tuki_project_read", { root })).title, "Orchard notes");
  await call(t, "tuki_project_update", { root, title: "Picking" });
  assert.equal((await call(t, "tuki_project_read", { root })).title, "Picking");
  const mainProject = await call(t, "tuki_project_read", { root: main });
  assert.equal(mainProject.title, "Orchard notes");
  assert.equal(mainProject.provider, provider);
});

test("the saved default theme migrates without replacing either custom palette", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const restart = () => restartAfter(0, { dataDir: profile.path });
  await restart();
  const custom = { appearance: "dark", colors: { accent: "#1188aa" } };
  const neighbor = { appearance: "light", colors: { accent: "#ee9944" } };
  const legacy = { theme: "laser", customThemes: { tuki: custom, "tuki-custom": neighbor } };
  using db = new DatabaseSync(join(profile.path, "tuki.sqlite3"), { timeout: 5000 });
  db.prepare("INSERT OR REPLACE INTO preferences VALUES(1, ?)").run(JSON.stringify(legacy));
  await restart();
  const saved = JSON.parse(String(db.prepare("SELECT data FROM preferences").get()?.data));
  // The viewer can fall back to Tuki even when migration never updated the profile.
  assert.equal(saved.theme, "tuki", "Upgrade the saved default theme on restart");
  assert.deepEqual(saved.customThemes, { "tuki-custom": neighbor, "tuki-custom-2": custom });
  const web = await connect(undefined, true);
  // Older profiles can omit defaults on disk. Both viewers must see the effective policy.
  for (const prefs of [primary.views[0].preferences, web.views[0].preferences]) {
    assert.equal(prefs.agentMessages, "onRequest");
    assert.equal(prefs.theme, saved.theme);
    assert.deepEqual(prefs.customThemes, saved.customThemes);
  }
  db.prepare("UPDATE preferences SET data=?").run(
    JSON.stringify({ ...saved, theme: "tuki-custom" }),
  );
  await restart();
  for (const viewer of [primary, await connect(undefined, true)]) {
    assert.equal(viewer.views[0].preferences.theme, "tuki");
    assert.deepEqual(viewer.views[0].preferences.customThemes["tuki-custom"], neighbor);
  }
  await assert.rejects(
    primary.request({ type: "preferences", changes: { theme: "tuki-custom" } }),
    /accent on background/,
  );
});

test("theme, preferences and project updates reach other viewers with validated partial changes", async (t) => {
  const { call, client } = await workspace(t);
  const second = await connect();
  const colors = { accent: "#33aacc", background: "#001122" };
  const theme = await call(t, "tuki_theme_set", { theme: "night", colors });
  assert.deepEqual(theme.builtIn, ["tuki", "light", "system"]);
  assert.deepEqual(theme.customThemes.night, { appearance: "dark", colors });
  await t.waitFor(() => assert.ok(second.views.some((v) => v.preferences?.theme === "night")));
  for (const [pair, overrides] of [
    [
      "foreground on background",
      { accent: "#101010", foreground: "#111111", background: "#101010" },
    ],
    [
      "muted on surface",
      { accent: "#66ccff", muted: "#888888", surface: "#555555", foreground: "#ffffff" },
    ],
    ["accent on background", { accent: "#171d2b" }],
  ] as const) {
    const result = await call(t, "tuki_theme_set", { theme: "night", colors: overrides });
    assert.match(result.error, new RegExp(pair));
    assert.deepEqual((await connect()).views[0].preferences.customThemes.night, {
      appearance: "dark",
      colors,
    });
  }
  for (const bad of [
    { theme: "tuki", colors },
    { theme: "laser", colors },
    { theme: "missing" },
    { theme: "bad", colors: { accent: "url(x)" } },
    { theme: "night", css: "*{}" },
  ])
    assert.ok((await call(t, "tuki_theme_set", bad)).error);
  assert.deepEqual(await call(t, "tuki_theme_read"), theme);
  assert.ok((await call(t, "tuki_settings_update", { fontSize: 90 })).error);
  assert.ok((await call(t, "tuki_settings_update", { steerWhileBusy: true })).error);
  assert.notEqual((await connect()).views[0].preferences.steerWhileBusy, true);
  const changed = await call(t, "tuki_settings_update", { fontSize: 18, sendKey: "mod-enter" });
  assert.equal(changed.theme, "night");
  assert.equal(changed.fontSize, 18);
  assert.deepEqual(await call(t, "tuki_settings_read"), changed);
  const builtIn = { ...theme, theme: "tuki" };
  const before = second.views.length;
  assert.deepEqual(await call(t, "tuki_theme_set", { theme: "tuki" }), builtIn);
  await t.waitFor(() =>
    assert.ok(second.views.slice(before).some((v) => v.preferences?.theme === "tuki")),
  );
  for (const tool of ["tuki_theme_set", "tuki_settings_update"]) {
    await second.request({ type: "preferences", changes: { theme: "light" } });
    assert.equal((await call(t, tool, { theme: "laser" })).theme, "tuki");
    assert.deepEqual(await call(t, "tuki_theme_read"), builtIn);
  }
  await second.request({ type: "preferences", changes: { theme: "night" } });
  await second.request({ type: "preferences", changes: { theme: "laser" } });
  const fresh = (await connect()).views[0].preferences;
  assert.equal(fresh.theme, "tuki");
  assert.equal(fresh.fontSize, 18);
  assert.deepEqual(fresh.customThemes.night?.colors, colors);
  const folder = mkdtempDisposableSync(join(tmpdir(), "tuki-registered-"));
  t.after(() => folder.remove());
  const root = folder.path;
  const startup = (await client.request({ type: "projects" })).root;
  assert.ok((await call(t, "tuki_project_delete", { root: startup })).error);
  assert.equal((await call(t, "tuki_project_create", { root })).root, root);
  assert.ok(
    (await call(t, "tuki_project_list")).projects.some((p: { root: string }) => p.root === root),
  );
  const updated = await call(t, "tuki_project_update", {
    root,
    provider: "codex",
    title: "Sandbox",
    icon: "SB",
  });
  assert.equal(updated.provider, "codex");
  assert.equal(updated.title, "Sandbox");
  assert.equal(updated.icon, "SB");
  // A viewer editing another project must never replace the whole override map.
  await second.request({ type: "setProjectProvider", root: startup, provider: "codex" });
  const prior = second.views.at(-1)!.selected;
  await second.request({
    type: "newThread",
    root: startup,
    provider: null,
    draft: "Check default provider",
    parentId: null,
  });
  await t.waitFor(() => assert.notEqual(second.views.at(-1)!.selected, prior));
  const created = second.views.at(-1)!.selected;
  assert.equal((await connect(created)).views[0].threads[created]?.provider, "codex");
  assert.equal((await call(t, "tuki_project_read", { root })).provider, "codex");
  await assert.rejects(
    second.request({ type: "setProjectProvider", root: startup, provider: "unknown" }),
    /enabled agent/,
  );
  await call(t, "tuki_project_update", { root, provider: null });
  const project = await call(t, "tuki_project_read", { root });
  assert.equal(project.title, "Sandbox");
  assert.equal(project.inheritsProvider, true);
  const projectId = (await connect()).views[0].projectFolders.find((f) => f.root === root)?.id;
  assert.ok(projectId);
  assert.deepEqual(await call(t, "tuki_project_delete", { root }), { removed: root });
  await assert.rejects(
    second.request({ type: "setProjectDisplay", projectId, icon: "D" }),
    /no longer registered/,
  );
  await assert.rejects(second.request({ type: "setProjectProvider", root, provider: "codex" }));
  await assert.rejects(second.request({ type: "clearProjectProvider", root }));
  assert.ok((await call(t, "tuki_project_read", { root })).error);
  const snapshot = (await connect()).views[0];
  assert.ok(!snapshot.projects.includes(root));
  assert.equal(snapshot.preferences.projectTitles?.[root], undefined);
  assert.equal(snapshot.preferences.projectIcons?.[root], undefined);
  assert.equal(snapshot.preferences.overrides[startup], "codex");
  await second.request({ type: "clearProjectProvider", root: startup });
  assert.equal((await connect()).views[0].preferences.overrides[startup], undefined);
  await second.request({ type: "preferences", changes: { theme: "night" } });
  await second.request({ type: "resetPreferences" });
  const reset = (await connect()).views[0].preferences;
  assert.equal(reset.theme, "tuki");
  assert.equal(reset.fontSize, 14);
  assert.equal(reset.sendKey, "enter");
  assert.deepEqual(reset.customThemes.night?.colors, colors);
});

test("delegation returns the right turn, preserves drafts and scopes task ownership", async (t) => {
  const { call, act: parentAction, threadId: parent } = await workspace(t);
  const child = await call(t, "delegate_task", {
    start: true,
    title: "Linked worker",
    task: "First result",
  });
  assert.ok(child.taskId, JSON.stringify(child));
  const { threadId, taskId } = child;
  const done = await call(t, "task_wait", { taskId });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.result, "Received: First result");
  const viewer = await connect(threadId);
  const snapshot = viewer.views[0];
  assert.equal(snapshot.threads[threadId]?.parentId, parent);
  assert.equal(snapshot.chat.workspaceTools?.enabled, false);
  const { act } = thread(viewer, threadId);
  await act({ type: "setDraft", draft: "private unsent text" });
  const read = await call(t, "tuki_thread_read", { threadId });
  assert.deepEqual(
    read.messages.map((m: { role: string; text: string }) => [m.role, m.text]),
    [
      ["user", "First result"],
      ["agent", done.result],
    ],
  );
  assert.ok(!JSON.stringify(read).includes("private unsent text"));
  const rename = await call(t, "tuki_thread_update", { threadId, title: "New title" });
  assert.equal(rename.title, "New title");
  assert.ok(
    (await call(t, "tuki_thread_search", { query: "New title" })).threads.some(
      (v: { threadId: string }) => v.threadId === threadId,
    ),
  );
  assert.ok(
    (await call(t, "tuki_thread_list")).threads.some(
      (v: { threadId: string }) => v.threadId === threadId,
    ),
  );
  assert.ok(
    (await call(t, "tuki_thread_configure", { threadId, configId: "mode", value: "auto" })).error,
  );
  const model = await call(t, "tuki_thread_configure", {
    threadId,
    configId: "model",
    value: "other",
  });
  assert.equal(model.requested, true, JSON.stringify(model));
  await t.waitFor(() =>
    assert.ok(
      viewer.views.some((v) =>
        v.chat?.options.some((o) => o.id === "model" && o.value === "other"),
      ),
    ),
  );
  await (await connect()).request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const next = await call(t, "tuki_thread_send", { threadId, message: "Next result" });
  assert.notEqual(next.taskId, taskId);
  assert.equal(
    (await call(t, "task_wait", { taskId: next.taskId })).result,
    "Received: Next result",
  );
  assert.equal((await call(t, "task_status", { taskId })).result, done.result);
  assert.ok((await call(t, "task_cancel", { taskId })).error);
  assert.equal((await connect(threadId)).views[0].threads[threadId]?.draft, "private unsent text");
  const stranger = await workspace(t);
  assert.ok((await stranger.call(t, "task_status", { taskId })).error);
  const blocked = await call(t, "tuki_thread_launch", { title: "Blocked", message: "approval" });
  assert.ok(blocked.taskId && blocked.threadId, JSON.stringify(blocked));
  const waiting = await connect(blocked.threadId);
  await t.waitFor(
    () =>
      assert.ok(
        waiting.views.some(
          (v) => v.selected === blocked.threadId && v.chat?.permissions.length === 1,
        ),
      ),
    { timeout: 15000 },
  );
  const handoff = { type: "handoff" as const, from: "claude", provider: "codex" };
  const observer = await connect(parent);
  assert.equal(observer.views[0].chat.canHandoff, false);
  await assert.rejects(parentAction(handoff), /delegated tasks/);
  assert.ok((await call(t, "tuki_thread_interrupt", { threadId, taskId: blocked.taskId })).error);
  assert.ok((await stranger.call(t, "task_cancel", { taskId: blocked.taskId })).error);
  const cancellation = await call(t, "task_cancel", { taskId: blocked.taskId });
  assert.equal(cancellation.status, "stopping");
  // The child can stop before the parent processes its completion notice.
  await t.waitFor(
    () => {
      assert.ok(
        observer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => "wakeId" in e && e.wakeId === "completion:" + blocked.taskId,
          ),
        ),
      );
      assert.equal(requiredChat(observer, parent).canHandoff, true);
    },
    { timeout: 15000 },
  );
  assert.equal((await call(t, "task_wait", { taskId: blocked.taskId })).status, "cancelled");
  await parentAction(handoff);
  const target = await connect(parent);
  await t.waitFor(() => assert.ok(target.views.some((v) => v.chat?.status === "ready")));
  const send = await stranger.call(t, "tuki_thread_send", {
    threadId: parent,
    message: "consume history before the user sends",
  });
  assert.ok(send.error);
  assert.equal((await connect(parent)).views[0].entries.changed.at(-1)![1].type, "handoff");
});

test("a delayed approval-mode change blocks delegation through confirmation", async (t) => {
  const { call } = await workspace(t);
  const folder = mkdtempDisposableSync(join(tmpdir(), "tuki-mode-"));
  t.after(() => folder.remove());
  const gate = join(folder.path, "waiting");
  const viewer = await connect();
  const { root } = await viewer.request({ type: "projects" });
  const provider = "registry-" + randomUUID();
  await viewer.request({
    type: "saveAgent",
    revision: null,
    id: provider,
    agent: {
      name: "Delayed permissions",
      version: "1",
      enabled: true,
      command: [process.execPath, peer],
      env: { TUKI_TEST_MODE_GATE: gate },
    },
  });
  await viewer.request({ type: "newThread", root, provider, draft: "", parentId: null });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
  const threadId = viewer.views.at(-1)!.selected;
  const { act } = thread(viewer, threadId);
  await act({ type: "setDraft", draft: "Review access" });
  await act({ type: "setDraft", draft: "" });
  await act({ type: "connect" });
  const chat = () => requiredChat(viewer, threadId);
  const mode = () => chat().options.find((o) => o.id === "mode")?.value;
  // Negotiating v1 starts a second adapter. Session readiness and the
  // initial configuration can arrive in separate viewer updates.
  await t.waitFor(
    () => {
      assert.equal(chat().status, "ready");
      assert.equal(mode(), "default");
    },
    { timeout: 15000 },
  );
  const other = thread(await connect(threadId), threadId);
  const setMode = (value: string) => ({ type: "setOption" as const, configId: "mode", value });
  await viewer.request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const send = (message: string) => call(t, "tuki_thread_send", { threadId, message });
  await other.access(false, chat().workspaceTools!.revision);
  await other.act({ type: "setBrowserAccess", enabled: false });
  await act(setMode("auto"));
  await t.waitFor(() => assert.equal(readFileSync(gate, "utf8"), "auto"));
  assert.equal(mode(), "default");
  assert.ok((await send("pending")).error);
  await assert.rejects(other.act(setMode("default")), /pending/);
  unlinkSync(gate);
  await t.waitFor(() => assert.equal(mode(), "auto"));
  assert.ok((await send("elevated")).error);
  await other.act(setMode("default"));
  await t.waitFor(() => assert.equal(mode(), "default"));
  const { taskId } = await send("reviewed");
  assert.equal((await call(t, "task_wait", { taskId })).result, "Received: reviewed");
  const { messages } = await call(t, "tuki_thread_read", { threadId });
  assert.deepEqual(
    messages.map((m: { text: string }) => m.text),
    ["reviewed", "Received: reviewed"],
  );
  await other.act(setMode("read-only"));
  await t.waitFor(() => assert.equal(mode(), "read-only"));
  await other.access(true, chat().workspaceTools!.revision);
  const blocked = await other.call(t, "delegate_task", {
    start: true,
    title: "Blocked worker",
    task: "No checkout",
    isolation: "worktree",
  });
  assert.match(blocked.error, /read-only/i);
  const reference = await other.call(t, "tuki_project_resources", {
    action: "save",
    category: "website",
    target: "https://example.org",
    title: "Example",
    description: "",
  });
  assert.match(reference.error, /read-only/i);
});

test("an agent cannot change the provider for another viewer's unsent draft or attachment", async (t) => {
  const { call } = await workspace(t);
  const other = await connect();
  const { root } = await other.request({ type: "projects" });
  await other.request({ type: "newThread", root, provider: "claude", draft: "", parentId: null });
  await t.waitFor(() => assert.notEqual(other.views.at(-1)!.selected, other.views[0].selected));
  const threadId = other.views.at(-1)!.selected;
  const { act } = thread(other, threadId);
  const change = () => call(t, "tuki_thread_configure", { threadId, provider: "codex" });

  await act({ type: "setDraft", draft: "unsent" });
  await t.waitFor(() => assert.ok(latestChat(other, threadId)?.workspaceTools), {
    timeout: 15000,
  });
  await thread(other, threadId).access(
    false,
    requiredChat(other, threadId).workspaceTools!.revision,
  );
  await act({ type: "setBrowserAccess", enabled: false });
  assert.match((await change()).error, /empty threads/i);
  const draft = (await connect(threadId)).views[0].threads[threadId];
  assert.ok(draft);
  assert.equal(draft.provider, "claude");
  assert.equal(draft.draft, "unsent");

  await act({ type: "setDraft", draft: "" });
  const images = [{ mimeType: "image/png", data: "AQ==" }];
  await act({ type: "attachImages", images });
  assert.match((await change()).error, /empty threads/i);
  const attached = (await connect(threadId)).views[0];
  assert.equal(attached.threads[threadId]?.provider, "claude");
  const [attachment] = attached.outbox.images;
  assert.ok(attachment?.id);
  assert.deepEqual(attached.outbox.images, [{ ...images[0], id: attachment.id }]);

  await act({ type: "removeImage", id: attachment.id });
  assert.equal((await change()).provider, "codex");
});

test("a failed delegated Codex prompt never becomes a user's draft or paused queue", async (t) => {
  const { call, client } = await workspace(t);
  const provider = "registry-codex-acp";
  await client.request({
    type: "saveAgent",
    revision: null,
    id: provider,
    agent: {
      name: "Scripted Codex",
      version: "1",
      enabled: true,
      command: [process.execPath, peer],
    },
  });
  const { threadId, taskId } = await call(t, "delegate_task", {
    provider,
    start: true,
    title: "Lost session",
    task: "lose empty session",
  });
  const result = await call(t, "task_wait", { taskId });
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.match(result.error, /was lost when the Codex app-server restarted/);
  const snapshot = (await connect(threadId)).views[0];
  assert.equal(snapshot.threads[threadId]?.draft, "");
  assert.equal(snapshot.threads[threadId]?.sessionId, null);
  assert.deepEqual(snapshot.outbox.queue, []);
  assert.equal(snapshot.chat.status, "idle");
});

test("a bounded wait and a stale cancellation cannot stop a newer run", async (t) => {
  const { call, client, access, threadId: ownerId } = await workspace(t);
  const first = await call(t, "tuki_thread_launch", { title: "Worker", message: "first" });
  assert.equal((await call(t, "task_wait", { taskId: first.taskId })).status, "completed");
  await client.request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const { threadId, taskId } = await call(t, "tuki_thread_send", {
    threadId: first.threadId,
    message: "approval",
  });
  const child = await connect(threadId);
  await t.waitFor(() => assert.ok(child.views.some((v) => v.chat?.permissions.length)));
  assert.ok((await call(t, "task_cancel", { taskId: first.taskId })).error);
  assert.equal((await call(t, "task_wait", { taskId, timeoutMs: 1 })).status, "running");
  const before = client.views.length;
  const pending = call(t, "task_wait", { taskId, timeoutMs: 10000 });
  await t.waitFor(() =>
    assert.ok(client.views.slice(before).some((v) => v.chat?.status === "working")),
  );
  const revision = () => {
    const tools = latestChat(client, ownerId)?.workspaceTools;
    assert.ok(tools);
    return tools;
  };
  await access(false, revision().revision);
  assert.match((await pending).error, /workspace tools/i);
  await t.waitFor(() => assert.equal(revision().enabled, false));
  await access(true, revision().revision);
  assert.equal((await call(t, "task_status", { taskId })).status, "running");
  await call(t, "tuki_thread_interrupt", { threadId, taskId });
  assert.equal((await call(t, "task_wait", { taskId })).status, "cancelled");
});

test("project boundaries and extra authority prevent cross-thread writes", async (t) => {
  const { call } = await workspace(t);
  const trusted = await workspace(t);
  const threadId = trusted.threadId;
  assert.ok((await call(t, "tuki_thread_send", { threadId, message: "do not run" })).error);
  const folder = mkdtempDisposableSync(join(tmpdir(), "tuki-unrelated-"));
  t.after(() => folder.remove());
  const other = await connect();
  await other.request({ type: "addRoot", root: folder.path });
  await t.waitFor(() => assert.notEqual(other.views.at(-1)!.selected, other.views[0].selected));
  const foreign = other.views.at(-1)!.selected;
  await thread(other, foreign).act({ type: "setDraft", draft: "keep this thread" });
  const target = (await connect(foreign)).views[0].threads[foreign]!;
  assert.ok(target.organizationRevision);
  assert.ok(
    (
      await call(t, "tuki_thread_organize", {
        threadId: foreign,
        revision: target.organizationRevision,
        action: "pin",
      })
    ).error,
  );
  assert.equal((await connect(foreign)).views[0].threads[foreign]?.pinned, target.pinned);
  assert.ok(
    !(await call(t, "tuki_thread_list")).threads.some(
      (v: { threadId: string }) => v.threadId === foreign,
    ),
  );
  assert.ok((await call(t, "tuki_thread_read", { threadId: foreign })).error);
  assert.ok(
    (await call(t, "tuki_thread_send", { threadId: foreign, message: "do not run" })).error,
  );
});

test("credential prompts belong to the selected session, resolve once and expire on revoke", async (t) => {
  const { call, threadId, client, access } = await workspace(t);
  const second = await connect(threadId);
  await second.request({ type: "preferences", changes: { labThreadProfiler: true } });
  const background = await connect(primary.views[0].selected);
  await background.request({ type: "watchThread", threadId });
  const ask = async () => {
    const before = second.views.length;
    const result = call(t, "request_secret", {
      label: "Test token",
      reason: "Use once for the test command",
    });
    const request = () =>
      second.views.slice(before).find((v) => v.chat?.secretRequest)?.chat?.secretRequest;
    await t.waitFor(() => assert.ok(request()));
    const pending = request();
    assert.ok(pending);
    const requestId = pending.requestId;
    assert.equal(pending.label, "Test token");
    const timing = await second.request({ type: "loadProfile", threadId, limit: 1 });
    assert.equal(
      timing.turns[0]?.categories.at(-1)?.category,
      "question",
      "time the workspace question",
    );
    assert.ok(!JSON.stringify(timing).includes(requestId));
    return { result, requestId };
  };
  const first = await ask();
  await t.waitFor(() => assert.ok(background.views.some((v) => v.threads?.[threadId]?.waiting)));
  assert.ok(
    background.views.every((v) => !v.side?.chat?.secretRequest && !v.side?.chat?.workspaceTools),
  );
  const value = randomUUID();
  const answer = { type: "answerSecret" as const, threadId, requestId: first.requestId, value };
  await assert.rejects(background.request(answer), /Select/);
  await client.request(answer);
  await assert.rejects(second.request(answer), /expired|resolved/);
  const permission = () =>
    second.views.find((v) => v.chat?.permissions.length)?.chat?.permissions[0];
  await t.waitFor(() => assert.ok(permission()));
  const approval = permission();
  assert.ok(approval && approval.type === "permission");
  await thread(client, threadId).act({
    type: "respond",
    requestId: approval.requestId,
    optionId: "once",
  });
  assert.deepEqual(await first.result, {
    status: 200,
    digest: createHash("sha256").update(value).digest("hex"),
    reused: 401,
    echo: "[credential hidden]",
  });
  assert.equal(approval.title, "POST with Bearer [credential hidden]");
  assert.equal(JSON.parse(approval.detail).command, approval.title);
  const entries = (await connect(threadId)).views[0].entries.changed.map(([, entry]) => entry);
  assert.equal(
    JSON.parse(entries.find((e) => e.type === "tool")!.detail).secretRef,
    "[credential hidden]",
  );
  assert.equal(entries.find((e) => e.type === "thought")?.text, "Reference [credential hidden]");
  const declined = await ask();
  await second.request({ type: "declineSecret", threadId, requestId: declined.requestId });
  assert.match((await declined.result).error, /declined/);
  const pending = await ask();
  const enabled = latestChat(second, threadId)?.workspaceTools;
  assert.ok(enabled);
  await access(false, enabled.revision);
  assert.match((await pending.result).error, /expired|resolved/);
  await assert.rejects(
    second.request({ ...answer, requestId: pending.requestId }),
    /expired|resolved/,
  );
  for (const c of [client, second, background, await connect(threadId)]) {
    assert.ok(!JSON.stringify(c.views).includes(value));
    assert.ok(!JSON.stringify(c.views).includes("tuki_secret_"));
  }
});

test("schedule tools manage only the caller's project and reject stale revisions", async (t) => {
  const { call, client } = await workspace(t);
  const { root } = await client.request({ type: "projects" });
  const spec = {
    name: "Report",
    prompt: "identify",
    timing: { type: "interval" as const, minutes: 90 },
  };
  const disabled = /Turn on Scheduled tasks in Settings.*Lab/i;
  assert.match((await call(t, "list_scheduled_tasks")).error, disabled);
  assert.match((await call(t, "schedule_task", spec)).error, disabled);
  await client.request({ type: "preferences", changes: { labScheduledTasks: true } });
  assert.deepEqual(await call(t, "list_scheduled_tasks"), []);
  const task = await call(t, "schedule_task", spec);
  assert.deepEqual(task.spec, { ...spec, root, provider: "claude" });
  const key = ({ id, revision }: { id: string; revision: string }) => ({ id, revision });
  const edited = await call(t, "schedule_task", { ...spec, ...key(task), name: "Edited" });
  assert.equal(edited.spec.name, "Edited");
  assert.match((await call(t, "delete_scheduled_task", key(task))).error, /changed/);
  const paused = await call(t, "set_scheduled_task_enabled", { ...key(edited), enabled: false });
  assert.equal(paused.enabled, false);
  const run = await call(t, "run_scheduled_task_now", key(paused));
  assert.ok(run.lastThreadId);
  assert.equal(run.nextRunAt, null);
  const folder = mkdtempDisposableSync(join(tmpdir(), "tuki-schedules-"));
  t.after(() => folder.remove());
  const other = folder.path;
  await call(t, "tuki_project_create", { root: other });
  const foreign = await client.request({
    type: "createSchedule",
    spec: { ...spec, root: other, provider: "claude" },
  });
  assert.ok((await call(t, "tuki_project_delete", { root: other })).error);
  assert.ok((await call(t, "run_scheduled_task_now", key(foreign))).error);
  assert.ok((await call(t, "delete_scheduled_task", key(foreign))).error);
  assert.deepEqual(await call(t, "list_scheduled_tasks"), [run]);
  assert.equal(await call(t, "delete_scheduled_task", key(run)), null);
  assert.deepEqual(await call(t, "list_scheduled_tasks"), []);
  await client.request({ type: "deleteSchedule", ...key(foreign) });
  assert.deepEqual(await call(t, "tuki_project_delete", { root: other }), { removed: other });
});

test("agents reuse profile labels and only assign or find them in this project", async (t) => {
  const { call, threadId: parent } = await workspace(t);
  const ci = await call(t, "tuki_label_create", { name: "CI", description: "Builds" });
  assert.ok(ci.id, JSON.stringify(ci));
  assert.deepEqual(await call(t, "tuki_label_create", { name: " ci " }), ci);
  assert.ok((await call(t, "tuki_label_list")).labels.some((l: { id: string }) => l.id === ci.id));
  assert.deepEqual((await call(t, "tuki_thread_labels", { add: [ci.id] })).labelIds, [ci.id]);
  const child = await call(t, "tuki_thread_launch", {
    message: "Finish",
    title: "Label example",
    labelIds: [ci.id],
  });
  assert.ok(child.threadId, JSON.stringify(child));
  assert.equal((await call(t, "task_wait", { taskId: child.taskId })).status, "completed");
  const search = async () =>
    (await call(t, "tuki_thread_search", { labelIds: [ci.id] })).threads
      .map((row: { threadId: string }) => row.threadId)
      .sort();
  assert.deepEqual(await search(), [parent, child.threadId].sort());
  assert.deepEqual(
    (await call(t, "tuki_thread_labels", { threadId: child.threadId, remove: [ci.id] })).labelIds,
    [],
  );
  using dir = mkdtempDisposableSync(join(tmpdir(), "labels-project-"));
  const root = dir.path;
  await call(t, "tuki_project_create", { root });
  const viewer = await connect();
  const foreign = await viewer.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "Another folder",
    parentId: null,
  });
  assert.ok((await call(t, "tuki_thread_labels", { threadId: foreign, add: [ci.id] })).error);
  await viewer.request({
    type: "changeLabels",
    change: { type: "assign", threadIds: [foreign], add: [ci.id], remove: [] },
  });
  assert.deepEqual(await search(), [parent]);
  await viewer.request({
    type: "changeLabels",
    change: { type: "delete", id: ci.id, revision: ci.revision },
  });
  assert.ok((await call(t, "tuki_thread_labels", { add: [ci.id] })).error);
});

test("organization tools enforce the current project and revision and preserve the parent", async (t) => {
  const { call, threadId: parent } = await workspace(t);
  const { threadId, taskId } = await call(t, "delegate_task", {
    start: true,
    title: "Organize",
    task: "Finish",
  });
  assert.equal((await call(t, "task_wait", { taskId })).status, "completed");
  const organize = (action: string, revision: string) =>
    call(t, "tuki_thread_organize", { threadId, revision, action });
  const prior = await call(t, "tuki_thread_read", { threadId });
  const target = thread(await connect(threadId), threadId);
  await target.act({ type: "pin", pinned: true });
  await target.act({ type: "pin", pinned: false });
  assert.ok((await organize("archive", prior.revision)).error);
  const beforePin = await call(t, "tuki_thread_read", { threadId });
  const pinned = await organize("pin", beforePin.revision);
  assert.equal(pinned.pinned, true, "Agent pin must persist the requested state");
  assert.ok((await organize("unpin", beforePin.revision)).error);
  const unread = await organize("markUnread", pinned.revision);
  assert.equal(unread.unread, true);
  const check = (await connect(parent)).views[0].threads;
  assert.equal(check[threadId]?.pinned, true);
  assert.equal(check[threadId]?.unread, true);
  assert.ok(!check[parent]?.pinned);
  assert.ok(
    (
      await call(t, "tuki_thread_organize", {
        threadId: parent,
        revision: beforePin.revision,
        action: "archive",
      })
    ).error,
  );
  const archived = await organize("archive", unread.revision);
  assert.equal(archived.archived, true, JSON.stringify(archived));
  assert.equal((await connect(parent)).views[0].threads[threadId]?.archived, true);
  assert.equal((await organize("restore", archived.revision)).archived, false);
});

test("agent settings have durable, field-specific undo and schedules retain their source", async (t) => {
  const p = await workspace(t);
  const observer = await connect();
  await observer.request({
    type: "preferences",
    changes: { fontSize: 14, sendKey: "enter", labScheduledTasks: true },
  });
  await p.call(t, "tuki_settings_update", { fontSize: 22, sendKey: "mod-enter" });
  const current = async () => (await connect()).views[0].preferences;
  const prefs = await current();
  const font = prefs.agentChanges?.find((c) => c.field === "fontSize");
  const key = prefs.agentChanges?.find((c) => c.field === "sendKey");
  assert.equal(font?.threadId, p.threadId);
  assert.ok(font && key);
  assert.equal(font.provider, "claude");
  assert.equal(font.before, 14);
  assert.equal(font.after, 22);
  const task = await p.call(t, "schedule_task", {
    name: "Audit",
    prompt: "identify",
    timing: { type: "interval", minutes: 1 },
  });
  assert.equal(task.createdBy, undefined);
  assert.deepEqual(await p.call(t, "list_scheduled_tasks"), [task]);
  const visible = (await connect()).views[0].schedules.find((s) => s.id === task.id);
  assert.deepEqual(visible?.createdBy, { threadId: p.threadId, provider: "claude", pending: true });
  await t.waitFor(() =>
    assert.ok(
      observer.views.some((v) =>
        v.schedules?.some((s) => s.id === task.id && s.createdBy?.threadId === p.threadId),
      ),
    ),
  );
  await observer.request({ type: "preferences", changes: { fontSize: 18 } });
  const review = (id: string) => ({ type: "reviewAgentSetting" as const, id, undo: true });
  await assert.rejects(observer.request(review(font.id)), /changed/);
  assert.equal((await current()).fontSize, 18);
  await observer.request({ type: "preferences", changes: { fontSize: 22 } });
  await assert.rejects(observer.request(review(font.id)), /changed/);
  await p.call(t, "tuki_theme_set", { theme: "harbor", colors: { accent: "#66ccff" } });
  await p.call(t, "tuki_theme_set", { theme: "harbor", colors: { accent: "#44cc44" } });
  const theme = (await current()).agentChanges.find((c) => c.field === "theme");
  assert.ok(theme);
  await observer.request(review(theme.id));
  assert.equal((await current()).customThemes.harbor?.colors.accent, "#66ccff");
  await restartAfter(0);
  const other = await connect();
  await other.request(review(key.id));
  assert.equal((await current()).sendKey, "enter");
  await assert.rejects(other.request(review(key.id)), /changed/);
  await other.request({ type: "acknowledgeSchedule", id: task.id, revision: task.revision });
  const saved = (await connect()).views[0].schedules?.find((s) => s.id === task.id);
  assert.equal(saved?.createdBy?.pending, false);
  assert.equal(saved?.createdBy?.threadId, p.threadId);
  assert.ok(saved);
  await other.request({ type: "deleteSchedule", id: saved.id, revision: saved.revision });
});

test("agent diagram commits once with bound text and connectors or leaves the board untouched", async (t) => {
  const p = await workspace(t);
  const view = await connect(p.threadId);
  const board = (action: import("@tuki/protocol").BoardAction) =>
    view.request({ type: "board", threadId: p.threadId, action });
  const start = await board({ type: "publish", elements: [] });
  const box = { type: "rectangle", x: 0, y: 0, width: 120, height: 60, key: "a", label: "Start" };
  const shapes = [
    box,
    { ...box, key: "b", label: "Finish", x: 200 },
    { type: "arrow", from: "a", to: "b" },
  ];
  const add = (revision: string, shapes: object[]) =>
    p.call(t, "tuki_whiteboard", { action: "addMany", revision, shapes });
  assert.ok((await add(start.revision, shapes)).error);
  const edit = await board({ type: "agent", revision: start.revision, access: "edit" });
  for (const bad of [
    [...shapes, box],
    [box, shapes[2]!],
    Array.from({ length: 51 }, (_, i) => ({ ...box, key: String(i) })),
    [box, { ...box, key: "bad", width: -1 }],
    [box, { type: "rectangle", x: 2, y: 4, width: 0, height: 0 }],
  ]) {
    assert.ok((await add(edit.revision, bad)).error);
    assert.deepEqual((await board({ type: "read" })).elements, []);
  }
  const saved = await add(edit.revision, shapes);
  assert.ok(saved.revision, "valid diagram was refused");
  assert.ok((await add(edit.revision, shapes)).error);
  const scene = await board({ type: "read" });
  assert.equal(scene.revision, saved.revision);
  assert.equal(scene.elements?.length, 5);
  const [first, label, last, , arrow] = scene.elements as Record<string, unknown>[];
  assert.equal(label!.containerId, first!.id, "Bind the label to the created box");
  assert.equal(label!.text, "Start");
  assert.deepEqual(first!.boundElements, [
    { id: label!.id, type: "text" },
    { id: arrow!.id, type: "arrow" },
  ]);
  assert.partialDeepStrictEqual(arrow!, {
    startBinding: { elementId: first!.id },
    endBinding: { elementId: last!.id },
  });
  const move = await p.call(t, "tuki_whiteboard", {
    action: "update",
    id: first!.id,
    revision: saved.revision,
    shape: { x: 20 },
  });
  assert.ok(move.revision);
  const moved = (await board({ type: "read" })).elements as Record<string, unknown>[];
  assert.equal(moved[1]!.x, Number(label!.x) + 20);
  assert.equal(moved[4]!.x, Number(arrow!.x) + 20);
});
