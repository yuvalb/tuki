import type { WorkspacePage } from "@tuki/client/shared/workspace";
import type {
  RepositoryInfo,
  GithubAction,
  GithubLink,
  GithubDetail,
  ProjectActionCommand,
  WorktreeList,
  WorktreeTarget,
} from "@tuki/protocol";
import type { RpcClient } from "@tuki/testing/workspace-rpc";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import {
  useServer,
  connect,
  request,
  restartAfter,
  rejectUnauthenticated,
  setupTarget,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

function project(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-actions-"));
  t.after(() => dir.remove());
  // Tracked repositories require a canonical path, including on Windows 8.3 TEMP.
  const root = join(realpathSync.native(dir.path), "my project");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  // Keep Git's generated settings and avoid five extra processes per fresh repository.
  appendFileSync(
    join(root, ".git", "config"),
    `\n[user]
  name = Test
  email = test@example.com
[core]
  hooksPath = ${JSON.stringify(join(dir.path, "disabled"))}
  autocrlf = false
[commit]
  gpgSign = false
`,
  );
  git("commit", "--allow-empty", "-qm", "base");
  return { root, git };
}
async function open(root: string) {
  await request({ type: "addRoot", root });
  const threadId = (await connect()).views[0].selected;
  const viewer = await connect(threadId);
  const scope = { threadId, root };
  const actions = <T extends ProjectActionCommand>(operation: T, client = viewer) =>
    client.request({ type: "projectActions", ...scope, operation });
  return { scope, viewer, actions };
}
const inspect = { type: "inspect" } as const;
const trust = (revision: string, id = "test", trusted = true) => ({
  type: "trust" as const,
  revision,
  id,
  trusted,
});
const run = (revision: string, id = "test") => ({
  type: "run" as const,
  revision,
  id,
  terminalId: crypto.randomUUID(),
});
const action = {
  id: "test",
  label: "Test",
  command: "echo reviewed > proof",
  hook: null,
  preview: null,
};
async function outcome(t: TestContext, viewer: RpcClient, id: string) {
  const events = () =>
    viewer.terminals.filter((item) => item.terminal === id).map(({ event }) => event);
  const code = await t.waitFor(
    () => {
      const last = events().at(-1);
      assert.ok(last && "exitCode" in last && Number.isInteger(last.exitCode));
      return last.exitCode;
    },
    { timeout: 15000 },
  );
  return {
    code,
    text: events()
      .map((e) => ("data" in e ? e.data : ""))
      .join(""),
  };
}
test("a preview never opens an occupied port or hides a failed start", async (t) => {
  const { root } = project(t);
  await using other = createServer((socket) => socket.end());
  other.listen(0, "127.0.0.1");
  await once(other, "listening");
  const address = other.address();
  assert.ok(address && typeof address !== "string");
  const preview = "http://127.0.0.1:" + address.port + "/map";
  const command = "echo 'could not start'; exit 7";
  writeFileSync(
    join(root, "tuki.json"),
    JSON.stringify({ actions: [{ ...action, preview, command }] }),
  );
  const { viewer, actions } = await open(root);
  const { revision } = await actions(trust((await actions(inspect)).revision));
  for (const occupied of [true, false]) {
    if (!occupied) {
      other.close();
      await once(other, "close");
    }
    const start = run(revision);
    await actions(start);
    const result = await outcome(t, viewer, start.terminalId);
    assert.equal(result.code, 7);
    assert.match(result.text, /could not start/);
    const events = viewer.terminals
      .filter((f) => f.terminal === start.terminalId)
      .map((f) => f.event);
    assert.ok(!events.some((event) => "preview" in event), "Never open an existing listener");
    const warning = events.find((event) => "data" in event && event.previewError);
    assert.ok(warning && "data" in warning);
    assert.match(warning.data, occupied ? /already in use/ : /exited before/);
  }
});

test("a preview opens after restarting a server on its recently closed port", async (t) => {
  // The server closes first, leaving a connection in TIME_WAIT on Unix.
  await using previous = createServer((socket) => socket.end("done"));
  previous.listen(0, "127.0.0.1");
  await once(previous, "listening");
  const address = previous.address();
  assert.ok(address && typeof address !== "string");
  const client = createConnection(address.port, "127.0.0.1");
  client.resume();
  await once(client, "close");
  previous.close();
  await once(previous, "close");
  const { root } = project(t);
  const preview = "http://127.0.0.1:" + address.port;
  writeFileSync(
    join(root, "restart.cjs"),
    [
      "const server = require('node:net').createServer(socket => socket.end());",
      "server.listen(" + address.port + ", '127.0.0.1', () => console.log('restarted'));",
      "server.once('connection', () => setTimeout(() => server.close(), 500));",
      "setTimeout(() => server.close(), 6000).unref();",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "tuki.json"),
    JSON.stringify({ actions: [{ ...action, preview, command: "node restart.cjs" }] }),
  );
  const { viewer, actions } = await open(root);
  const { revision } = await actions(trust((await actions(inspect)).revision));
  const start = run(revision);
  await actions(start);
  const result = await outcome(t, viewer, start.terminalId);
  assert.equal(result.code, 0);
  assert.match(result.text, /restarted/);
  assert.deepEqual(
    viewer.terminals
      .filter((f) => f.terminal === start.terminalId && "preview" in f.event)
      .map((f) => f.event),
    [{ preview }],
  );
});

test("project removal waits for a running action opened through an alias", async (t) => {
  const { root } = project(t);
  const alias = [root, "..", basename(root)].join(sep);
  writeFileSync(
    join(root, "tuki.json"),
    JSON.stringify({ actions: [{ ...action, command: "node wait.cjs" }] }),
  );
  writeFileSync(
    join(root, "wait.cjs"),
    [
      'const fs = require("node:fs");',
      'fs.writeFileSync("started", "");',
      'setInterval(() => { if (fs.existsSync("done")) process.exit(0) }, 25);',
      "setTimeout(() => process.exit(1), 20000);",
    ].join("\n"),
  );
  const { viewer, actions } = await open(alias);
  const reviewed = await actions(trust((await actions(inspect)).revision));
  const start = run(reviewed.revision);
  const view = (await connect()).views[0];
  const projectId = view.projectFolders.find((f) => f.root === alias)?.id;
  assert.ok(projectId);
  const remove = { type: "removeProject", projectId, revision: view.resourceRevision } as const;
  await actions(start);
  try {
    await t.waitFor(() => assert.ok(existsSync(join(root, "started"))), { timeout: 15000 });
    await assert.rejects(viewer.request(remove), /Finish or stop/);
  } finally {
    writeFileSync(join(root, "done"), "");
    assert.equal((await outcome(t, viewer, start.terminalId)).code, 0);
  }
  await viewer.request(remove);
  assert.ok(!(await connect()).views[0].projects.includes(alias));
});

test("a performance action fences heavy jobs across projects without blocking the viewer", async (t) => {
  const a = project(t);
  const b = project(t);
  writeFileSync(
    join(a.root, "hold.cjs"),
    `
    const fs = require("node:fs");
    fs.writeFileSync("started", "");
    setInterval(() => { if (fs.existsSync("finish")) process.exit(7) }, 30);
    setTimeout(() => process.exit(9), 45000);
  `,
  );
  writeFileSync(
    join(a.root, "tuki.json"),
    JSON.stringify({
      actions: [{ ...action, resource: "performance", command: "node hold.cjs" }],
    }),
  );
  writeFileSync(join(b.root, "proof.cjs"), "require('node:fs').appendFileSync('proof', 'ran')");
  writeFileSync(
    join(b.root, "tuki.json"),
    JSON.stringify({
      actions: [
        { ...action, resource: "heavy", command: "node proof.cjs" },
        { ...action, id: "quick", command: "echo fast" },
      ],
    }),
  );
  const first = await open(a.root);
  const second = await open(b.root);
  assert.notEqual(first.scope.threadId, second.scope.threadId);
  const [observer, inspected] = await Promise.all([
    connect(second.scope.threadId, true),
    first.actions(inspect),
  ]);
  const jobs = () => observer.views.findLast((v) => v.jobs)?.jobs;
  const reviewed = await first.actions(trust(inspected.revision));
  const check = run(reviewed.revision);
  await first.actions(check);
  await t.waitFor(
    () =>
      assert.ok(
        existsSync(join(a.root, "started")),
        JSON.stringify([jobs(), first.viewer.terminals]),
      ),
    { timeout: 15000 },
  );
  const saved = await second.actions(trust((await second.actions(inspect)).revision));
  const { revision } = await second.actions(trust(saved.revision, "quick"));
  const cancelled = run(revision);
  await second.actions(cancelled);
  await t.waitFor(() =>
    assert.ok(
      second.viewer.terminals.some(
        ({ terminal, event }) =>
          terminal === cancelled.terminalId && "queued" in event && event.queued,
      ),
    ),
  );
  await assert.rejects(second.actions(cancelled), /terminal/i);
  await assert.rejects(second.actions(cancelled, observer), /terminal/i);
  await t.waitFor(() =>
    assert.deepEqual(
      jobs()?.map((j) => [j.threadId, j.resource, j.running]),
      [
        [first.scope.threadId, "performance", true],
        [second.scope.threadId, "heavy", false],
      ],
    ),
  );
  assert.ok(!JSON.stringify(jobs()).includes("proof"));
  const queued = second.viewer.terminals.find(
    ({ terminal, event }) => terminal === cancelled.terminalId && "queued" in event && event.queued,
  )?.event;
  const [benchmark, build] = jobs() ?? [];
  assert.ok(benchmark && build);
  assert.deepEqual(queued, { queued: true, jobId: build.id });
  await t.waitFor(() => assert.deepEqual(jobs()?.[1]?.waiting, { job: benchmark.id }));
  const view = (await connect()).views[0];
  const projectId = view.projectFolders.find((f) => f.root === b.root)?.id;
  assert.ok(projectId);
  await assert.rejects(
    observer.request({ type: "removeProject", projectId, revision: view.resourceRevision }),
    /Finish or stop/,
  );
  assert.ok((await connect()).views[0].projects.includes(b.root));
  await second.viewer.request({
    type: "terminal",
    command: { type: "close", id: cancelled.terminalId },
  });
  const quick = run(revision, "quick");
  await second.actions(quick);
  assert.match((await outcome(t, second.viewer, quick.terminalId)).text, /fast/);
  const stale = run(revision);
  await second.actions(stale);
  const revoked = await second.actions(trust(revision, "test", false), observer);
  const ready = await second.actions(trust(revoked.revision));
  const next = run(ready.revision);
  await second.actions(next);
  const fresh = await connect(second.scope.threadId, true);
  await fresh.request({
    type: "newThread",
    root: b.root,
    provider: "claude",
    draft: "",
    parentId: null,
  });
  await t.waitFor(() => assert.notEqual(fresh.views.at(-1)?.selected, second.scope.threadId));
  const empty = fresh.views.at(-1)!.selected;
  const fromDraft = run(ready.revision);
  await fresh.request({
    type: "projectActions",
    root: b.root,
    threadId: empty,
    operation: fromDraft,
  });
  await thread(fresh, second.scope.threadId).act({ type: "selectThread" });
  await t.waitFor(() => assert.equal(fresh.views.at(-1)?.selected, second.scope.threadId));
  await second.actions(trust(ready.revision, "quick", false), observer);
  await thread(second.viewer, first.scope.threadId).act({ type: "selectThread" });
  assert.equal(existsSync(join(b.root, "proof")), false);
  writeFileSync(join(a.root, "finish"), "");
  assert.equal((await outcome(t, first.viewer, check.terminalId)).code, 7);
  assert.equal((await outcome(t, second.viewer, stale.terminalId)).code, -1);
  assert.equal((await outcome(t, second.viewer, next.terminalId)).code, 0);
  assert.equal((await outcome(t, fresh, fromDraft.terminalId)).code, 0);
  await t.waitFor(() => assert.deepEqual(jobs(), []));
  assert.equal(readFileSync(join(b.root, "proof"), "utf8").trim(), "ranran");
  await assert.rejects(thread(fresh, empty).act({ type: "selectThread" }), /Unknown thread/i);
  const revisionAfterJobs = (await connect()).views[0].resourceRevision;
  await observer.request({ type: "removeProject", projectId, revision: revisionAfterJobs });
  assert.ok(!(await connect()).views[0].projects.includes(b.root));
});

test("archiving a parent preserves children with running and queued project actions", async (t) => {
  const profile = mkdtempDisposableSync(join(tmpdir(), "tuki-job-family-"));
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  await restartAfter(0, { dataDir: profile.path });
  const initial = await connect();
  const scratch = join(profile.path, "managed", "scratch");
  const folders = () => (existsSync(scratch) ? readdirSync(scratch) : []);
  const { root } = project(t);
  writeFileSync(
    join(root, "hold.cjs"),
    [
      'const fs = require("node:fs");',
      'fs.writeFileSync("started", "");',
      'setInterval(() => { if (fs.existsSync("release")) process.exit(0) }, 30);',
      "setTimeout(() => process.exit(1), 45000);",
    ].join("\n"),
  );
  writeFileSync(join(root, "build.cjs"), "require('node:fs').appendFileSync('proof', 'built')");
  writeFileSync(
    join(root, "tuki.json"),
    JSON.stringify({
      actions: [
        { ...action, resource: "performance", command: "node hold.cjs" },
        {
          ...action,
          id: "build",
          resource: "heavy",
          command: "node build.cjs",
        },
      ],
    }),
  );
  const { viewer, actions, scope } = await open(root);
  const parent = thread(viewer, scope.threadId);
  await parent.act({ type: "setDraft", draft: "Parent" });
  await thread(initial, initial.views[0].selected).act({ type: "setArchived", archived: true });
  await viewer.request({
    type: "editWork",
    ...scope,
    ownerId: scope.threadId,
    revision: (await viewer.request({ type: "taskGraph", ...scope })).revision,
    edit: { action: "create", title: "Keep working" },
  });
  await assert.rejects(parent.act({ type: "deleteThread" }), /unfinished/);
  assert.deepEqual(folders(), [], "A refused deletion must not leave a scratch folder");
  const reviewed = await actions(trust((await actions(inspect)).revision));
  const { revision } = await actions(trust(reviewed.revision, "build"));
  const worker = await connect(scope.threadId);
  async function start(id: string) {
    const threadId = await worker.request({
      type: "newThread",
      root,
      parentId: scope.threadId,
      provider: "claude",
      draft: id,
    });
    await thread(worker, threadId).act({ type: "submit", text: id });
    await t.waitFor(
      () => {
        const child = worker.views.findLast((v) => v.threads?.[threadId])?.threads?.[threadId];
        assert.ok(child?.hasLocalTurn && !child.busy);
      },
      { timeout: 15000 },
    );
    const operation = run(revision, id);
    await worker.request({ type: "projectActions", root, threadId, operation });
    return { threadId, terminal: operation.terminalId };
  }
  const benchmark = await start("test");
  try {
    await t.waitFor(() => assert.ok(existsSync(join(root, "started"))), {
      timeout: 15000,
    });
    const build = await start("build");
    await t.waitFor(() =>
      assert.ok(
        worker.terminals.some(
          ({ terminal, event }) => terminal === build.terminal && "queued" in event && event.queued,
        ),
      ),
    );
    const before = (await connect()).views[0].threads;
    const settle = (id: string) =>
      thread(viewer, id).act({
        type: "setOrganization",
        revision: before[id]!.organizationRevision!,
        state: { type: "settled" },
      });
    await assert.rejects(settle(build.threadId), /finish/);
    const queued = thread(worker, build.threadId);
    await assert.rejects(queued.act({ type: "setArchived", archived: true }), /jobs/);
    await assert.rejects(queued.act({ type: "deleteThread" }), /jobs/);
    const { settlement } = await viewer.request({
      type: "threadImpact",
      threadId: scope.threadId,
      settle: true,
    });
    assert.ok(settlement?.needsReview);
    await parent.act({
      type: "setOrganization",
      revision: before[scope.threadId]!.organizationRevision!,
      state: { type: "settled" },
      review: settlement.revision,
    });
    const settled = (await connect()).views[0].threads;
    assert.equal(settled[scope.threadId]?.organization?.type, "settled");
    assert.equal(settled[build.threadId]?.organization, undefined);
    assert.equal(settled[benchmark.threadId]?.organization, undefined);
    await parent.act({ type: "setArchived", archived: true });
    const { threads } = (await connect()).views[0];
    assert.ok(threads[scope.threadId]?.archived);
    assert.deepEqual(folders(), []);
    assert.ok(!existsSync(join(root, "proof")));
    writeFileSync(join(root, "release"), "");
    assert.equal((await outcome(t, worker, build.terminal)).code, 0);
    assert.equal(readFileSync(join(root, "proof"), "utf8"), "built");
    for (const { threadId } of [benchmark, build]) {
      assert.ok(threads[threadId] && !threads[threadId].archived);
    }
    await parent.act({ type: "setArchived", archived: false });
    await parent.act({ type: "setArchived", archived: true });
    const after = (await connect()).views[0].threads;
    assert.ok(after[benchmark.threadId]?.archived && after[build.threadId]?.archived);
    assert.equal(folders().length, 1);
  } finally {
    writeFileSync(join(root, "release"), "");
    assert.equal((await outcome(t, worker, benchmark.terminal)).code, 0);
  }
});

test("only the selected project can review exact commands, observe output and authorize a new revision", async (t) => {
  const { root, git } = project(t);
  const file = join(root, "tuki.json");
  const proof = join(root, "proof");
  const shared = (command: string) =>
    writeFileSync(file, JSON.stringify({ actions: [{ ...action, command }] }));
  writeFileSync(
    join(root, "probe.cjs"),
    [
      "if (Object.keys(process.env).some(key => /^(TUKI|ELECTRON)_/i.test(key))) process.exit(47);",
      'console.log("ran-test"); process.exitCode=7;',
    ].join("\n"),
  );
  shared("node probe.cjs");
  const { scope, viewer, actions } = await open(root);
  const web = await connect(scope.threadId, true);
  const initial = await actions(inspect);
  assert.equal(initial.shared[0]?.id, "test");
  assert.deepEqual(initial.trusted, []);
  assert.equal(existsSync(proof), false);
  await assert.rejects(actions(run(initial.revision)), /review/i);
  await assert.rejects(
    web.request({
      type: "projectActions",
      ...scope,
      root: join(root, "else"),
      operation: trust(initial.revision),
    }),
  );
  const reviewed = await actions(trust(initial.revision));
  await assert.rejects(actions(trust(initial.revision), web), /changed/i);
  const start = run(reviewed.revision);
  await rejectUnauthenticated({ type: "projectActions", ...scope, operation: start });
  await actions(start, web);
  // Distinguish a slow shell launch from a missing terminal exit after the probe ran.
  await t.waitFor(
    () => {
      const output = web.terminals
        .filter((item) => item.terminal === start.terminalId)
        .map(({ event }) => ("data" in event ? event.data : ""))
        .join("");
      assert.match(output, /ran-test/);
    },
    { timeout: 15000 },
  );
  const result = await outcome(t, web, start.terminalId);
  assert.equal(result.code, 7);
  assert.match(result.text, /ran-test/);
  assert.deepEqual(viewer.terminals, []);
  shared(action.command);
  await assert.rejects(actions(run(reviewed.revision)), /changed|review/i);
  assert.equal(existsSync(proof), false);
  const changed = await actions(inspect);
  assert.deepEqual(changed.trusted, []);
  const ready = await actions(trust(changed.revision));
  git("switch", "-q", "-c", "same-config");
  await assert.rejects(actions(run(ready.revision)), /changed|review/i);
  assert.equal(existsSync(proof), false);
  assert.deepEqual((await actions(inspect)).trusted, []);
});

test("a shared ID collision allows local deletion without trusting either command", async (t) => {
  const { root } = project(t);
  const { scope, actions } = await open(root);
  const peer = await connect(scope.threadId, true);
  const saved = await actions({
    type: "save",
    revision: (await actions(inspect)).revision,
    action,
  });
  const trusted = await actions(trust(saved.revision));
  const shared = { ...action, command: "echo shared > proof" };
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: [shared] }));
  const conflict = await actions(inspect, peer);
  assert.match(conflict.conflict ?? "", /test/);
  assert.deepEqual(conflict.trusted, []);
  assert.deepEqual(conflict.local, [action]);
  assert.deepEqual(conflict.shared, [shared]);
  await assert.rejects(actions(run(trusted.revision)), /changed/i);
  await assert.rejects(actions(run(conflict.revision)), /must be unique/i);
  await assert.rejects(actions(trust(conflict.revision)), /test/);
  const remove = { type: "delete" as const, revision: conflict.revision, id: action.id };
  const fixed = await actions(remove, peer);
  assert.equal(fixed.conflict, undefined);
  assert.deepEqual(fixed.local, []);
  assert.deepEqual(fixed.shared, [shared]);
  assert.deepEqual(fixed.trusted, []);
  await assert.rejects(actions(remove), /changed/i);
  await assert.rejects(actions(run(fixed.revision)), /review/i);
  assert.equal(existsSync(join(root, "proof")), false);
});

test("shared actions over the combined limit can be resolved one deletion at a time", async (t) => {
  const { root } = project(t);
  const { actions } = await open(root);
  let catalog = await actions(inspect);
  for (const id of ["first", "second"]) {
    catalog = await actions({
      type: "save",
      revision: catalog.revision,
      action: { ...action, id },
    });
  }
  const shared = Array.from({ length: 32 }, (_, i) => ({ ...action, id: "shared" + i }));
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: shared }));
  catalog = await actions(inspect);
  assert.match(catalog.conflict ?? "", /32/);
  catalog = await actions({ type: "delete", revision: catalog.revision, id: "first" });
  assert.match(catalog.conflict ?? "", /32/);
  await assert.rejects(actions(trust(catalog.revision, "shared0")), /32/);
  catalog = await actions({ type: "delete", revision: catalog.revision, id: "second" });
  assert.equal(catalog.conflict, undefined);
  assert.deepEqual(catalog.local, []);
  assert.deepEqual(catalog.shared, shared);
});

test("a branch switch above a nested project invalidates its review", async (t) => {
  const { root, git } = project(t);
  const nested = join(root, "packages", "api");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(nested, "tuki.json"), JSON.stringify({ actions: [action] }));
  const { actions } = await open(nested);
  const reviewed = await actions(trust((await actions(inspect)).revision));
  git("switch", "-q", "-c", "next");
  await assert.rejects(actions(run(reviewed.revision)), /changed|review/i);
  assert.equal(existsSync(join(nested, "proof")), false);
  assert.deepEqual((await actions(inspect)).trusted, []);
});

test("local actions survive restart without grants, reject stale edits and never accept extra executable input", async (t) => {
  const { root } = project(t);
  const { scope, actions, viewer } = await open(root);
  const initial = await actions(inspect);
  const save = { type: "save" as const, revision: initial.revision, action };
  const peer = await connect(scope.threadId);
  const wrong = await open(project(t).root);
  await assert.rejects(actions(save, wrong.viewer), /select|changed/i);
  const saved = await actions(save);
  await assert.rejects(
    actions({ ...save, action: { ...action, command: "exit 2" } }, peer),
    /changed/i,
  );
  assert.deepEqual(saved.local, [action]);
  assert.deepEqual(saved.trusted, []);
  await assert.rejects(actions(run(saved.revision)), /review/i);
  const allowed = await actions(trust(saved.revision));
  await assert.rejects(
    viewer.requestRaw({
      type: "projectActions",
      ...scope,
      operation: { ...run(allowed.revision), command: "exit 2" },
    }),
    /invalid/i,
  );
  await assert.rejects(actions(run(allowed.revision, "different")), /changed/i);
  const revoked = await actions(trust(allowed.revision, action.id, false), peer);
  await assert.rejects(actions(run(allowed.revision)), /changed/i);
  const trusted = await actions(trust(revoked.revision));
  const start = run(trusted.revision);
  await actions(start);
  assert.equal((await outcome(t, viewer, start.terminalId)).code, 0);
  assert.match(readFileSync(join(root, "proof")).toString().replaceAll("\0", ""), /reviewed/);
  rmSync(join(root, "proof"));
  await restartAfter(0);
  const reopened = await connect(scope.threadId);
  const restored = await actions(inspect, reopened);
  assert.deepEqual(restored.local, [action]);
  assert.deepEqual(restored.trusted, []);
  assert.ok(!JSON.stringify(reopened.views[0]).includes(action.command));
  await assert.rejects(actions(run(trusted.revision), reopened), /changed/i);
  await assert.rejects(actions(run(restored.revision), reopened), /review/i);
  assert.equal(existsSync(join(root, "proof")), false);
  const deleted = await actions(
    { type: "delete", id: action.id, revision: restored.revision },
    reopened,
  );
  assert.deepEqual(deleted.local, []);
  await assert.rejects(
    actions({ type: "delete", id: action.id, revision: restored.revision }, reopened),
    /changed/i,
  );
});
test("bad config, misleading labels, unsafe previews and missing folders fail closed", async (t) => {
  const { root } = project(t);
  const file = join(root, "tuki.json");
  const { actions } = await open(root);
  for (const invalid of [
    { actions: [action, action] },
    { actions: [{ ...action, id: "../test" }] },
    { actions: [{ ...action, command: " \t" }] },
    { actions: [{ ...action, command: "echo fine\nexit" }] },
    { actions: [{ ...action, command: "echo \u202eunsafe" }] },
    { actions: [{ ...action, command: "a".repeat(4097) }] },
    { actions: [{ ...action, resource: "urgent" }] },
    { actions: [{ ...action, hook: "onOpen" }] },
    { actions: [{ ...action, trust: true }] },
    ...[
      "https://example.com:8080",
      "file:///etc/passwd",
      "http://me:pwd@localhost:3000",
      "http://127.0.0.1:80/?key=abc",
    ].map((preview) => ({ actions: [{ ...action, preview }] })),
  ]) {
    writeFileSync(file, JSON.stringify(invalid));
    const broken = await actions(inspect);
    assert.match(broken.problem ?? "", /^tuki\.json/);
    assert.deepEqual(broken.shared, []);
    await assert.rejects(actions(trust(broken.revision)), /tuki\.json/);
    await assert.rejects(actions(run(broken.revision)), /tuki\.json/);
  }
  writeFileSync(file, " ".repeat(65537));
  assert.match((await actions(inspect)).problem ?? "", /64 KiB/);
  rmSync(file);
  mkdirSync(file);
  assert.match((await actions(inspect)).problem ?? "", /regular/);
  rmSync(file, { recursive: true });
  writeFileSync(file, JSON.stringify({ actions: [action] }));
  const catalog = await actions(inspect);
  assert.equal(catalog.problem, undefined);
  await assert.rejects(actions({ type: "save", revision: catalog.revision, action }), /unique/i);
  const approved = await actions(trust(catalog.revision));
  rmSync(root, { recursive: true, force: true });
  await assert.rejects(actions(run(approved.revision)), /missing/i);
});

test("a broken tuki.json names its location and keeps local actions available", async (t) => {
  const { root } = project(t);
  const file = join(root, "tuki.json");
  const { actions, viewer } = await open(root);
  const local = { ...action, id: "local", command: "echo local > proof" };
  const shared = { ...action, id: "shared", command: "echo shared > proof" };
  let catalog = await actions({
    type: "save",
    revision: (await actions(inspect)).revision,
    action: local,
  });
  catalog = await actions(trust(catalog.revision, "local"));
  const before = catalog.revision;
  writeFileSync(file, '{\n  "actions": [\n    { "id": "shared", }\n  ]\n}');
  await assert.rejects(actions(run(before, "local")), /changed/i);
  catalog = await actions(inspect);
  assert.match(catalog.problem ?? "", /line 3, column \d+/);
  assert.deepEqual(catalog.local, [local]);
  assert.deepEqual(catalog.trusted, []);
  // Repairing the list must not depend on the broken file.
  const other = { ...action, id: "other" };
  catalog = await actions({ type: "save", revision: catalog.revision, action: other });
  catalog = await actions({ type: "delete", revision: catalog.revision, id: "other" });
  catalog = await actions(trust(catalog.revision, "local"));
  const start = run(catalog.revision, "local");
  await actions(start);
  assert.equal((await outcome(t, viewer, start.terminalId)).code, 0);
  assert.match(readFileSync(join(root, "proof")).toString().replaceAll("\0", ""), /local/);
  // A readable file with one unsafe command blocks its neighbours too, and a
  // shared ID that matches a local one stays ambiguous.
  writeFileSync(file, JSON.stringify({ actions: [shared, { ...local, command: "echo \u202e" }] }));
  catalog = await actions(inspect);
  assert.match(catalog.problem ?? "", /action 2/i);
  assert.deepEqual(catalog.shared, []);
  assert.match(catalog.conflict ?? "", /local/);
  await assert.rejects(actions(trust(catalog.revision, "local")), /unique/i);
  writeFileSync(file, JSON.stringify({ actions: [shared] }));
  catalog = await actions(inspect);
  assert.equal(catalog.problem, undefined);
  assert.deepEqual(catalog.shared, [shared]);
  assert.deepEqual(catalog.trusted, []);
});

test("tracked Git changes, commits, local push, GitHub and isolated checkout all use the selected repository", async (t) => {
  const main = project(t),
    other = project(t),
    foreign = project(t);
  const { scope, viewer } = await open(main.root);
  const peer = await connect(scope.threadId, true);
  const track = { type: "trackRepository" as const, ...scope, path: other.root };
  await assert.rejects(viewer.request(track), /open/i);
  await open(other.root);
  const unrelated = await open(foreign.root);
  await assert.rejects(unrelated.viewer.request(track));
  await assert.rejects(viewer.request({ ...track, path: main.root }), /already/);
  const [repo] = await viewer.request(track);
  assert.ok(repo);
  await assert.rejects(viewer.request(track), /different/);
  const target = { threadId: scope.threadId, id: repo.id };
  const targetRepo = { root: repo.path, target };
  await t.waitFor(() =>
    assert.deepEqual(
      peer.views.findLast((v) => v.preferences)?.preferences?.trackedRepositories[main.root],
      [repo],
    ),
  );
  const query = {
    type: "query" as const,
    ...targetRepo,
    query: { type: "changes", staging: true },
  } as const;
  await assert.rejects(peer.request({ ...query, root: foreign.root }), /changed/i);
  await assert.rejects(unrelated.viewer.request(query), /changed/i);
  writeFileSync(join(other.root, "one"), "content");
  const changes: WorkspacePage = await peer.request(query);
  assert.equal(changes.type, "changes");
  assert.equal(changes.changes[0]?.path, "one");
  const version = changes.changes[0].version;
  assert.ok(version);
  await peer.request({
    type: "git",
    ...targetRepo,
    action: { type: "stage", path: "one", version },
  });
  const document: WorkspacePage = await peer.request({
    type: "query",
    ...targetRepo,
    query: { type: "document", path: "one", revision: "staged" },
  });
  assert.equal(document.type, "document");
  assert.match(document.text, /\+content/);
  const staged: WorkspacePage = await peer.request(query);
  assert.equal(staged.type, "changes");
  const { snapshot } = staged;
  assert.ok(snapshot);
  await peer.request({
    type: "git",
    ...targetRepo,
    action: { type: "commit", message: "tracked folder", snapshot },
  });
  assert.equal(other.git("log", "-1", "--format=%s"), "tracked folder");
  assert.equal(main.git("log", "-1", "--format=%s"), "base");
  assert.equal(main.git("status", "--porcelain"), "");
  const remote = join(other.root, "..", "remote.git");
  other.git("init", "-q", "--bare", remote);
  other.git("remote", "add", "local", remote);
  const info: RepositoryInfo = await peer.request({
    type: "repository",
    ...targetRepo,
    action: inspect,
  });
  await peer.request({
    type: "repository",
    ...targetRepo,
    action: {
      type: "update",
      snapshot: info.snapshot,
      operation: { type: "push", remote: "local" },
    },
  });
  assert.equal(
    other.git("--git-dir=" + remote, "rev-parse", "refs/heads/main"),
    other.git("rev-parse", "HEAD"),
  );
  other.git("remote", "add", "origin", "git@github.com:example/project.git");
  other.git("switch", "-q", "-c", "topic");
  const github = {
    type: "github" as const,
    trackedId: repo.id,
    threadId: scope.threadId,
    repo: "example/project",
    action: { type: "project" as const },
  };
  const { head, branch }: { head: string; branch: string } = await peer.request(github);
  assert.equal(head, other.git("rev-parse", "HEAD"));
  assert.equal(branch, "topic");
  const profile = (await peer.request({ type: "projects" })).root;
  writeFileSync(join(profile, "head"), head);
  t.after(() => rmSync(join(profile, "head"), { force: true }));
  const change = {
    type: "createPull" as const,
    title: "Service change",
    body: "Scripted test",
    branch,
    base: "main",
    head,
    draft: true,
  };
  const create = { ...github, action: { type: "write" as const, change } };
  const created: { number: number | null } = await peer.request(create);
  assert.equal(created.number, 12);
  const detail: GithubDetail = await peer.request({
    ...github,
    action: { type: "read", id: "12", kind: "pull" },
  });
  assert.equal(detail.item.title, "Fix search");
  await assert.rejects(
    peer.request({
      ...github,
      repo: "example/else",
      action: { type: "read", id: "12", kind: "pull" },
    }),
    /origin/i,
  );
  const link: GithubAction = {
    type: "link",
    mode: "linked",
    kind: "pull",
    id: "12",
    revision: null,
  };
  const { links }: { links: GithubLink[] } = await viewer.request(github);
  assert.equal(links.length, 1);
  const [saved] = links;
  assert.ok(saved);
  assert.equal(saved.trackedId, repo.id);
  assert.equal(saved.id, String(created.number));
  assert.equal(saved.kind, "pull");
  assert.equal(saved.watching, false);
  await assert.rejects(peer.request({ ...github, action: link }), /changed/i);
  const trackedPull: GithubDetail = await peer.request({
    ...github,
    action: { type: "read", id: "12", kind: "pull" },
  });
  assert.equal(trackedPull.localChecks, undefined);
  main.git("remote", "add", "origin", "git@github.com:example/project.git");
  const original = { ...github, trackedId: undefined };
  const origin: { links: GithubLink[] } = await peer.request(original);
  assert.deepEqual(origin.links, []);
  const [originalLink]: GithubLink[] = await peer.request({ ...original, action: link });
  assert.ok(originalLink);
  assert.equal(originalLink.trackedId, undefined);
  const unlink = { ...link, mode: "remove" as const, revision: saved.revision };
  await assert.rejects(peer.request({ ...original, action: unlink }), /changed/i);
  const trackedProject: { links: GithubLink[] } = await peer.request(github);
  assert.deepEqual(trackedProject.links, [saved]);
  const source = { threadId: scope.threadId, root: repo.path, trackedId: repo.id };
  const bases = await peer.request({ type: "worktrees", ...source });
  assert.ok(bases.bases[0]);
  const child = await peer.request({
    type: "createWorktree",
    ...source,
    branch: "feature/isolated",
    mode: "child",
    base: bases.bases[0],
  });
  const childView = (await connect(child)).views[0];
  const checkout = childView.threads[child]!.workspace;
  const owner = childView.projectFolders.find((f) => f.root === main.root);
  const tracked = childView.projectFolders.find((f) => f.root === repo.path);
  assert.ok(owner && tracked);
  assert.notEqual(owner.id, tracked.id);
  assert.deepEqual(
    childView.projectFolders.find((f) => f.root === checkout),
    {
      ...owner,
      root: checkout,
      primary: false,
      kind: "worktree",
    },
  );
  assert.equal(readFileSync(join(checkout, "one"), "utf8"), "content");
  assert.equal(main.git("worktree", "list", "--porcelain").match(/worktree /g)?.length, 1);
  const untrack = { type: "untrackRepository" as const, ...scope, id: repo.id };
  await viewer.request(untrack);
  assert.deepEqual(await viewer.request({ ...original, action: unlink }), [originalLink]);
  const [again] = await viewer.request(track);
  assert.ok(again);
  assert.notEqual(again.id, repo.id);
  const before = (await connect(scope.threadId)).views[0].threads[scope.threadId]!.draft;
  const help = (trackedId: string) =>
    thread(viewer, scope.threadId).actRaw({
      type: "appendDiffComments",
      trackedId,
      draft: before,
      feedback: "Review the tracked checkout.",
    });
  await assert.rejects(help(repo.id), /changed/i);
  await help(again.id);
  assert.equal(
    (await connect(scope.threadId)).views[0].threads[scope.threadId]!.draft,
    [before, "Review the tracked checkout."].filter(Boolean).join("\n\n"),
  );
  await assert.rejects(viewer.request(untrack), /changed/i);
  await assert.rejects(viewer.request(query), /changed/i);
  await assert.rejects(viewer.request(github), /changed/i);
  await assert.rejects(viewer.request(create), /changed/i);
  assert.deepEqual(JSON.parse(readFileSync(join(profile, "writes"), "utf8")), {
    method: "POST",
    endpoint: "pulls",
    body: { title: change.title, body: change.body, base: "main", head: "topic", draft: true },
  });
  await assert.rejects(viewer.request({ type: "worktrees", ...source }), /changed/i);
  await restartAfter(0);
  const restored = await connect(scope.threadId);
  assert.deepEqual(restored.views[0].preferences.trackedRepositories[main.root], [again]);
  assert.deepEqual(restored.views[0].projectFolders, childView.projectFolders);
  rmSync(other.root, { recursive: true, force: true });
  await assert.rejects(
    restored.request({ ...query, target: { ...target, id: again.id } }),
    /changed/i,
  );
});

test("tracked Git help refuses a relative path from an aliased conversation folder", async (t) => {
  const main = project(t);
  const other = project(t);
  const alias = join(other.root, "Atlas");
  symlinkSync(main.root, alias, "junction");
  const { scope, viewer } = await open(alias);
  await open(other.root);
  const [repo] = await viewer.request({ type: "trackRepository", ...scope, path: other.root });
  assert.ok(repo);
  const owner = thread(viewer, scope.threadId);
  await owner.act({ type: "setDraft", draft: "Keep this" });
  await assert.rejects(
    owner.act({
      type: "appendDiffComments",
      draft: "Keep this",
      trackedId: repo.id,
      feedback: 'Review the checkout "..".',
    }),
    /alias/i,
  );
  assert.equal(
    (await connect(scope.threadId)).views[0].threads[scope.threadId]!.draft,
    "Keep this",
  );
});

test("untracking during Git status prevents a stale viewer from staging a file", async (t) => {
  const main = project(t);
  const { root, git } = project(t);
  const { scope, viewer } = await open(main.root);
  await open(root);
  const peer = await connect(scope.threadId, true);
  const track = { type: "trackRepository" as const, ...scope, path: root };
  const [repo] = await viewer.request(track);
  assert.ok(repo);

  const file = join(root, "file");
  writeFileSync(file, "original");
  writeFileSync(join(root, ".gitattributes"), "file filter=gate\n");
  git("add", "file", ".gitattributes");
  git("commit", "-qm", "base files");
  // Same size but a distinct mtime forces status to read the file through the filter.
  writeFileSync(file, "modified");
  utimesSync(file, 1, 1);
  const target = { threadId: scope.threadId, id: repo.id };
  const list = await peer.request({
    type: "query",
    root,
    target,
    query: { type: "changes", staging: true },
  });
  const version = list.changes.find((row) => row.path === "file")?.version;
  assert.ok(version);
  const waiting = join(root, "..", "waiting");
  const release = join(root, "..", "release");
  writeFileSync(
    join(root, "..", "gate.cjs"),
    [
      'const fs = require("node:fs");',
      'fs.writeFileSync("../waiting", "");',
      "const deadline = Date.now() + 10000;",
      'while (!fs.existsSync("../release") && Date.now() < deadline) {',
      "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);",
      "}",
      "process.stdin.pipe(process.stdout);",
    ].join("\n"),
  );
  git("config", "filter.gate.clean", "node ../gate.cjs");
  git("config", "filter.gate.required", "true");
  const stage = peer.request({
    type: "git",
    root,
    target,
    action: { type: "stage", path: "file", version },
  });
  try {
    await t.waitFor(() => assert.ok(existsSync(waiting)), { timeout: 8000 });
    await viewer.request({ type: "untrackRepository", ...scope, id: repo.id });
    const [again] = await viewer.request(track);
    assert.ok(again);
    assert.notEqual(again.id, repo.id);
  } finally {
    writeFileSync(release, "");
  }
  await assert.rejects(stage, /tracked repository changed/i);
  assert.equal(git("show", ":file"), "original");
  assert.equal(readFileSync(file, "utf8"), "modified");
});

test("worktrees offer setup and cleanup in the exact checkout with independent trust", async (t) => {
  const { root, git } = project(t);
  const release = join(root, "release");
  const gate = release.replaceAll("'", process.platform === "win32" ? "''" : "'\\''");
  const setup = { ...action, id: "setup", hook: "setup", command: "echo ready > proof" };
  const cleanup = {
    ...action,
    id: "clean",
    hook: "cleanup" as const,
    command:
      process.platform === "win32"
        ? `Remove-Item -LiteralPath proof; while (!(Test-Path -LiteralPath '${gate}')) { Start-Sleep -Milliseconds 50 }`
        : `rm proof && while ! test -f '${gate}'; do sleep 0.1; done`,
  };
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: [setup] }));
  git("add", "tuki.json");
  git("commit", "-qm", "setup fixture");
  const { scope, viewer, actions } = await open(root);
  const parent = await connect(scope.threadId);
  const saved = await actions({
    type: "save",
    revision: (await actions(inspect)).revision,
    action: cleanup,
  });
  const trusted = await actions(trust(saved.revision, "setup"));
  const list = (): Promise<WorktreeList> => parent.request({ type: "worktrees", ...scope });
  const id = await viewer.request({
    type: "createWorktree",
    ...scope,
    branch: "isolated",
    base: (await list()).bases[0]!,
    mode: "child",
  });
  const target = (await list()).checkouts.find((c) => c.branch === "isolated");
  assert.ok(target);
  const call = <T extends ProjectActionCommand>(operation: T) =>
    viewer.request({ type: "projectActions", root: target.path, threadId: id, operation });
  const clean = <T extends ProjectActionCommand>(operation: T, checkout: WorktreeTarget = target) =>
    parent.request({ type: "projectActions", ...scope, checkout, operation });
  const fresh = await call(inspect);
  assert.deepEqual(fresh.trusted, []);
  assert.deepEqual(fresh.local, [cleanup]);
  assert.equal(existsSync(join(target.path, "proof")), false);
  await assert.rejects(call(run(trusted.revision, "setup")), /changed/i);
  await assert.rejects(clean(inspect), /changed/i);
  const start = run((await call(trust(fresh.revision, "setup"))).revision, "setup");
  await call(start);
  assert.equal((await outcome(t, viewer, start.terminalId)).code, 0);
  assert.equal(existsSync(join(target.path, "proof")), true);
  assert.equal(existsSync(join(root, "proof")), false);
  await thread(viewer, id).act({ type: "deleteThread" });
  const remove = { type: "removeWorktree" as const, ...scope, target };
  await assert.rejects(parent.request(remove), /untracked|ignored/i);
  await assert.rejects(clean(inspect, { ...target, branch: "other" }), /changed/i);
  const before = await clean(inspect);
  await assert.rejects(clean(run(before.revision, "setup")), /cleanup/i);
  await assert.rejects(clean(run(before.revision, "clean")), /review/i);
  const stop = run((await clean(trust(before.revision, "clean"))).revision, "clean");
  const other = await connect(scope.threadId, true);
  const editor = thread(other, scope.threadId);
  const proof = join(target.path, "proof");
  const original = readFileSync(proof);
  try {
    // A second viewer can start using this folder after cleanup was reviewed.
    await editor.act({
      type: "setSetup",
      target: await setupTarget(scope.threadId),
      setup: { instructions: "", replace: false, directories: [target.path] },
    });
    await assert.rejects(clean(stop), /Session setup/);
    await assert.rejects(clean(inspect), /Session setup/);
    await assert.rejects(clean(trust(stop.revision, "clean")), /Session setup/);
    assert.deepEqual(readFileSync(proof), original);
    await editor.act({ type: "clearSetup", target: await setupTarget(scope.threadId) });
    await clean(stop);
    await t.waitFor(() => assert.equal(existsSync(proof), false), {
      timeout: 15000,
    });
    assert.equal((await list()).checkouts.find((c) => c.path === target.path)?.inUse, true);
    await assert.rejects(other.request(remove), /in use/i);
    await assert.rejects(clean(run(stop.revision, "clean")), /changed|in use/i);
    assert.ok(existsSync(target.path));
  } finally {
    writeFileSync(release, "");
  }
  assert.equal((await outcome(t, parent, stop.terminalId)).code, 0);
  assert.equal(existsSync(proof), false);
  await parent.request(remove);
  assert.equal(existsSync(target.path), false);
  await assert.rejects(clean(stop));
});

test("linked pull results use the trusted action, actual checkout and exit, separately from GitHub", async (t) => {
  const { root, git } = project(t);
  const repo = "example/project";
  git("remote", "add", "origin", "https://github.com/" + repo + ".git");
  const definitions = [
    { ...action, command: "echo private-output" },
    { ...action, id: "fail", command: "exit 7" },
    { ...action, id: "edit", command: "echo changed > untracked" },
    {
      ...action,
      id: "restore",
      command:
        "node -e \"const fs=require('fs');fs.writeFileSync('tracked','changed');fs.writeFileSync('tracked','original')\"",
    },
    {
      ...action,
      id: "hold",
      command:
        "node -e \"console.log('hold-ready');process.stdin.resume();setTimeout(()=>process.exit(1),60000).unref()\"",
      resource: "heavy",
    },
  ];
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: definitions }));
  writeFileSync(join(root, "tracked"), "original");
  git("add", "tuki.json", "tracked");
  git("commit", "-qm", "actions");
  const commit = git("rev-parse", "HEAD");
  const { scope, viewer, actions } = await open(root);
  const peer = await connect(scope.threadId);
  const target = { type: "github", threadId: scope.threadId, repo } as const;
  const pull = { kind: "pull", id: "12" } as const;
  const link = async (
    mode: "linked" | "remove" | "watching",
    revision: string | null = null,
  ): Promise<GithubLink[]> =>
    viewer.request({ ...target, action: { type: "link", ...pull, mode, revision } });
  const read = (client = peer): Promise<GithubDetail> =>
    client.request({ ...target, action: { type: "read", ...pull } });
  await assert.rejects(
    peer.request({ ...target, action: { type: "read", kind: "pull", id: "45" } }),
    /changed/i,
  );
  const [saved] = await link("linked");
  const verification = { linkRevision: saved!.revision, scope: "focused" } as const;
  let { revision } = await actions(inspect);
  const check = (id = "test") => ({ ...run(revision, id), verification });
  await assert.rejects(actions(check()), /review/i);
  for (const { id } of definitions) ({ revision } = await actions(trust(revision, id)));
  const execute = async (id = "test") => {
    const op = check(id);
    await actions(op);
    await outcome(t, viewer, op.terminalId);
    return read();
  };
  const first = await execute();
  assert.deepEqual(first.checks, [
    {
      name: "desktop",
      status: "failure",
      url: "https://github.com/example/project/actions/runs/100/job/1",
    },
  ]);
  const record = first.localChecks?.[0];
  assert.equal(record?.commit, commit, "record the actual checkout commit");
  assert.ok(record && record.startedAt > 0);
  assert.deepEqual(record, {
    ...verification,
    id: record.id,
    startedAt: record.startedAt,
    actionId: "test",
    commit,
    repo,
    checkout: "clean",
    exit: "passed",
  });
  assert.ok(!JSON.stringify(first).includes("private-output"));
  assert.ok(!JSON.stringify(peer.views).includes(record.id));
  await assert.rejects(
    viewer.requestRaw({
      ...scope,
      type: "projectActions",
      operation: { ...check(), verification: { ...verification, exit: "passed" } },
    }),
    /invalid/i,
  );
  git("remote", "set-url", "origin", "https://github.com/example/other.git");
  await assert.rejects(actions(check()), /origin|changed/i);
  git("remote", "set-url", "origin", "https://github.com/" + repo + ".git");
  assert.equal((await execute("fail")).localChecks?.[0]?.exit, "failed");
  assert.equal(
    (await execute("edit")).localChecks?.[0]?.checkout,
    "changed",
    "a successful process cannot hide a checkout edit",
  );
  assert.equal((await execute()).localChecks?.[0]?.checkout, "modified");
  rmSync(join(root, "untracked"));
  assert.equal((await execute("restore")).localChecks?.[0]?.checkout, "changed");
  assert.equal(git("status", "--porcelain"), "");
  git("update-index", "--assume-unchanged", "tracked");
  writeFileSync(join(root, "tracked"), "hidden edit");
  assert.equal((await execute()).localChecks?.[0]?.checkout, "unknown");
  git("update-index", "--no-assume-unchanged", "tracked");
  git("restore", "tracked");
  const hold = { ...check("hold"), verification: { ...verification, scope: "full" as const } };
  // Wait for this terminal, then read the durable pending entry once. A slow
  // GitHub read must not race the end of a fixed-duration action.
  const waitForStart = (id: string) =>
    t.waitFor(
      () => {
        const output = viewer.terminals
          .filter((frame) => frame.terminal === id)
          .map(({ event }) => ("data" in event ? event.data : ""))
          .join("");
        assert.match(output, /hold-ready/);
      },
      { timeout: 15000 },
    );
  await actions(hold);
  await waitForStart(hold.terminalId);
  assert.equal((await read()).localChecks?.[0]?.exit, "unconfirmed");
  await viewer.request({ type: "terminal", command: { type: "close", id: hold.terminalId } });
  await t.waitFor(async () => assert.equal((await read()).localChecks?.[0]?.exit, "interrupted"), {
    timeout: 15000,
  });
  const [watch] = await link("watching", saved!.revision);
  await assert.rejects(actions(check()), /changed/i);
  const history = (await read()).localChecks!;
  assert.equal(history.length, 7);
  assert.equal(history[0]?.scope, "full");
  const pending = {
    ...check("hold"),
    verification: { ...verification, linkRevision: watch!.revision },
  };
  await actions(pending);
  await waitForStart(pending.terminalId);
  const entry = (await read()).localChecks?.[0];
  assert.equal(entry?.actionId, "hold");
  assert.equal(entry?.exit, "unconfirmed");
  await restartAfter(0);
  const reopened = await connect(scope.threadId);
  const restored = (await read(reopened)).localChecks!;
  assert.deepEqual(restored.slice(1), history);
  assert.ok(["unconfirmed", "interrupted"].includes(restored[0]!.exit));
  await reopened.request({
    ...target,
    action: { type: "link", ...pull, mode: "remove", revision: watch!.revision },
  });
  await reopened.request({
    ...target,
    action: { type: "link", ...pull, mode: "linked", revision: null },
  });
  assert.deepEqual((await read(reopened)).localChecks, []);
});

test("new worktrees run only an explicitly allowed setup hook in the new checkout", async (t) => {
  const { root, git } = project(t);
  const setup = {
    ...action,
    id: "setup",
    hook: "setup",
    command: "echo ready > proof",
  };
  writeFileSync(join(root, "tuki.json"), JSON.stringify({ actions: [setup] }));
  git("add", "tuki.json");
  git("commit", "-qm", "define setup");
  const { actions } = await open(root);
  const viewer = await connect();
  const trusted = await actions(trust((await actions(inspect)).revision, "setup"));
  const workflows = await actions({
    type: "unattended",
    id: "setup",
    revision: trusted.revision,
    allowed: true,
  });
  const create = async (draft: string) => {
    const threadId = await viewer.request({
      type: "newThread",
      root,
      provider: null,
      draft,
      parentId: null,
    });
    const original = (await connect(threadId)).views[0].threads[threadId]!;
    const result = await viewer.request({
      type: "prepareDraftWorktree",
      threadId,
      root,
      draftRevision: original.draftRevision!,
    });
    assert.equal(result.state, "ready");
    const target = (await connect(threadId)).views[0].threads[threadId]!;
    assert.equal(target.draft, draft);
    assert.notEqual(target.workspace, root);
    return target.workspace;
  };
  const previous = await create("Existing workflow grant");
  assert.equal(existsSync(join(previous, "proof")), false);
  await actions({
    type: "unattended",
    id: "setup",
    revision: workflows.revision,
    allowed: true,
    setup: true,
  });
  const first = await create("Set up a map");
  assert.equal(existsSync(join(first, "proof")), true);
  assert.equal(existsSync(join(root, "proof")), false);
});
