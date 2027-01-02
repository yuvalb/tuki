import type { ProjectActions } from "@tuki/protocol";
import { test, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peersDir } from "@tuki/testing/paths";
import assert from "node:assert/strict";
import {
  useServer,
  createRpcProfile,
  connect,
  latestChat,
  requiredChat,
  waitForWorkspaceTools,
  openThread,
  thread,
  restartAfter,
} from "@tuki/testing/workspace-rpc";

useServer();

test("archive preserves unfinished work and deletion checks the current tasks", async (t) => {
  const p = await savedParent(t);
  const sibling = await savedParent(t);
  const { root } = await sibling.client.request({ type: "projects" });
  const scope = { root, threadId: sibling.threadId };
  const graph = () => sibling.client.request({ type: "taskGraph", ...scope });
  const work = async () => (await graph()).tasks.filter((item) => item.parentId === p.threadId);
  const edit = async (edit: import("@tuki/protocol").WorkEdit) =>
    sibling.client.request({
      type: "editWork",
      ...scope,
      ownerId: p.threadId,
      revision: (await graph()).revision,
      edit,
    });
  await edit({ action: "create", title: "Keep the draft" });
  const item = (await work())[0]!;
  const before = await graph();
  await p.act({ type: "setArchived", archived: true });
  assert.deepEqual(await work(), [item], "Archive keeps pending tasks on the board");
  assert.notEqual((await graph()).revision, before.revision);
  await assert.rejects(
    edit({ action: "rename", taskId: item.taskId, title: "Changed while archived" }),
    /active, saved thread/,
  );
  await assert.rejects(edit({ action: "delete", taskId: item.taskId }), /active, saved thread/);
  assert.deepEqual(await work(), [item]);
  await sibling.client.request({
    ...scope,
    type: "editWork",
    ownerId: sibling.threadId,
    revision: (await graph()).revision,
    edit: { action: "create", title: "Neighbor" },
  });
  const current = await graph();
  const neighbor = current.tasks.find((t) => t.title === "Neighbor")!;
  await assert.rejects(
    sibling.client.request({
      ...scope,
      type: "setTaskBlocker",
      taskId: neighbor.taskId,
      blockerId: item.taskId,
      blocked: true,
      revision: current.revision,
    }),
    /changed/,
  );
  await assert.rejects(
    sibling.client.request({
      ...scope,
      type: "setTaskBlocker",
      taskId: item.taskId,
      blockerId: neighbor.taskId,
      blocked: true,
      revision: current.revision,
    }),
    /changed/,
  );
  await assert.rejects(
    p.act({ type: "deleteThread" }),
    /unfinished/i,
    "Refuse to delete unfinished tasks",
  );
  await p.act({ type: "setArchived", archived: false });
  await edit({ action: "update", taskId: item.taskId, status: "running" });
  await assert.rejects(p.act({ type: "deleteThread" }), /unfinished/i);
  await edit({ action: "update", taskId: item.taskId, status: "completed" });
  await p.act({ type: "setArchived", archived: true });
  assert.deepEqual(await work(), []);
  await p.act({ type: "setArchived", archived: false });
  assert.equal((await work())[0]?.stage, "completed");
  await p.act({ type: "deleteThread" });
  assert.equal((await snapshot(sibling.threadId)).threads[p.threadId], undefined);
});

test("archive keeps only linked prerequisite details on the viewer board", async (t) => {
  const owner = await savedParent(t);
  const other = await savedParent(t);
  const { root } = await other.client.request({ type: "projects" });
  const scope = { threadId: other.threadId, root };
  const graph = () => other.client.request({ type: "taskGraph", ...scope });
  const run = await launch(t, owner, "Check links");
  await owner.call(t, "task_wait", { taskId: run.taskId });
  const edit = async (ownerId: string, edit: import("@tuki/protocol").WorkEdit) =>
    other.client.request({
      type: "editWork",
      ...scope,
      ownerId,
      revision: (await graph()).revision,
      edit,
    });
  const create = async (ownerId: string, title: string) => {
    await edit(ownerId, { action: "create", title });
    return (await graph()).tasks.find((t) => t.parentId === ownerId && t.title === title)!.taskId;
  };
  const taskId = await create(other.threadId, "Publish");
  const cancelled = await create(owner.threadId, "Check paths");
  const unrelated = await create(owner.threadId, "Check spelling");
  await edit(owner.threadId, { action: "update", taskId: cancelled, status: "cancelled" });
  await edit(owner.threadId, { action: "update", taskId: unrelated, status: "completed" });
  for (const blockerId of [cancelled, run.taskId]) {
    await other.client.request({
      type: "setTaskBlocker",
      ...scope,
      revision: (await graph()).revision,
      taskId,
      blockerId,
      blocked: true,
    });
  }
  const title = (await graph()).tasks.find((t) => t.taskId === run.taskId)!.title;
  await owner.act({ type: "setArchived", archived: true });
  const archived = await graph();
  assert.deepEqual(archived.archivedBlockers, {
    [run.taskId]: { title, status: "completed" },
    [cancelled]: { title: "Check paths", status: "cancelled" },
  });
  assert.ok(!archived.tasks.some((t) => t.parentId === owner.threadId));
  const list = await other.call(t, "tuki_tasks", { action: "list" });
  assert.deepEqual(list.tasks.find((t: { taskId: string }) => t.taskId === taskId).blockers, []);
  await owner.act({ type: "setArchived", archived: false });
  assert.equal((await graph()).archivedBlockers, undefined);
});

test("archive keeps a waiting delegation visible without granting tools", async (t) => {
  const p = await savedParent(t);
  const sibling = await savedParent(t);
  const { root } = await sibling.client.request({ type: "projects" });
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  await p.act({ type: "setArchived", archived: true });
  const graph = await sibling.client.request({
    type: "taskGraph",
    threadId: sibling.threadId,
    root,
  });
  assert.equal(
    graph.tasks.find((task) => task.taskId === child.taskId)?.status,
    "waiting",
    "Show a waiting delegation after archiving its parent",
  );
  await assert.rejects(p.act({ type: "deleteThread" }), /unfinished/i);
  await worker.accept();
  await worker.ready();
});

test("archiving an ancestor leaves a subthread waiting on its delegation active", async (t) => {
  const ancestor = await savedParent(t);
  const owner = await parent(t, undefined, ancestor.threadId);
  const child = await launch(t, owner);
  const worker = await pending(t, child.threadId);
  await ancestor.act({ type: "setArchived", archived: true });
  const { threads } = await snapshot(owner.threadId);
  assert.ok(threads[ancestor.threadId]?.archived);
  const summary = threads[owner.threadId];
  assert.ok(summary && !summary.archived);
  await worker.accept();
  await worker.ready();
  await waitForResult(t, owner, child.taskId);
});

async function parent(t: TestContext, project?: string, parentId: string | null = null) {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  const id = await openThread(t, client, project ?? root, { provider: "claude", parentId });
  const tools = await waitForWorkspaceTools(t, client, id);
  const agent = thread(client, id);
  await agent.access(true, tools.revision);
  return agent;
}

const snapshot = async (id: string) => (await connect(id)).views[0];
const entries = async (id: string) => (await snapshot(id)).entries.changed.map(([, e]) => e);
const wakes = async (id: string) =>
  (await entries(id))
    .filter((e) => "wakeId" in e && !!e.wakeId)
    .map((entry) => {
      assert.equal(entry.type, "user");
      return entry;
    });

async function waitForResult(t: TestContext, p: ReturnType<typeof thread>, taskId: string) {
  await t.waitFor(
    () =>
      assert.ok(
        p.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.threadId === p.threadId &&
              e.type === "agent" &&
              e.text.includes("Received: Tuki delegation") &&
              e.text.includes(taskId),
          ),
        ),
      ),
    { timeout: 5000 },
  );
  const deliveries = await wakes(p.threadId);
  assert.equal(deliveries.length, 1);
  assert.ok(deliveries[0]?.text.includes(taskId));
  return deliveries;
}

test("a completed child wakes its idle parent once without using the viewer's draft", async (t) => {
  const p = await parent(t);
  const child = await p.call(t, "delegate_task", {
    start: true,
    title: "Worker",
    task: "approval",
  });
  const worker = await pending(t, child.threadId);
  await p.act({ type: "setDraft", draft: "unfinished" });
  await worker.accept();
  const deliveries = await waitForResult(t, p, child.taskId);
  assert.equal((await snapshot(p.threadId)).threads[p.threadId]?.draft, "unfinished");
  await restartAfter(0);
  assert.deepEqual(await wakes(p.threadId), deliveries);
  assert.deepEqual((await snapshot(p.threadId)).outbox.queue, []);
});

async function pending(t: TestContext, id: string) {
  const viewer = await connect(id);
  const chat = () => requiredChat(viewer, id);
  await t.waitFor(() => assert.ok(chat()?.permissions.length), {
    timeout: 15000,
  });
  const request = chat().permissions[0];
  assert.ok(request);
  const { act } = thread(viewer, id);
  const accept = () => act({ type: "respond", requestId: request.requestId, optionId: "once" });
  const ready = () => t.waitFor(() => assert.equal(chat().status, "ready"), { timeout: 15000 });
  return { request, act, accept, ready, chat };
}

const launch = (t: TestContext, p: ReturnType<typeof thread>, task = "approval", options = {}) =>
  p.call(t, "delegate_task", { start: true, title: "Work", task, ...options });

// An empty composer belongs to one viewer. Complete a turn before opening it elsewhere.
async function savedParent(t: TestContext) {
  const p = await parent(t);
  assert.ok((await p.call(t)).includes("tuki_tasks"));
  return p;
}

test("resource reports count only terminals bound to the requested project and viewer", async (t) => {
  const p = await savedParent(t);
  const { root } = await p.client.request({ type: "projects" });
  const id = randomUUID();
  const scope = { type: "hostResources", threadId: p.threadId, root } as const;
  const other = await connect(p.threadId, true);
  assert.equal(other.views[0].selected, p.threadId);
  const host = await other.request(scope);
  assert.ok(host.totalMemory > 0);
  assert.equal(host.threads[p.threadId], undefined);
  await assert.rejects(p.client.request({ ...scope, threadId: "other" }), /changed/i);
  await assert.rejects(p.client.request({ ...scope, root: "unknown" }), /unknown|changed/i);
  await p.client.request({
    type: "terminal",
    command: { type: "open", root, id, cols: 80, rows: 24 },
  });
  try {
    await t.waitFor(
      async () => {
        const result = await p.client.request(scope);
        const reading = result.threads[p.threadId];
        assert.ok(reading && reading.memory > 0);
        // The first CPU reading has no elapsed interval. Both samples must warm up.
        for (const cpu of [result.host.cpu, reading.cpu]) {
          assert.ok(typeof cpu === "number" && Number.isFinite(cpu) && cpu >= 0);
        }
        if (result.gpu != null) assert.ok(result.gpu >= 0 && result.gpu <= 100);
        assert.ok(!JSON.stringify(result).includes(id));
      },
      { timeout: 10000, interval: 500 },
    );
    assert.equal((await other.request(scope)).threads[p.threadId], undefined);
  } finally {
    await p.client.request({ type: "terminal", command: { type: "close", id } });
  }
  assert.equal((await p.client.request(scope)).threads[p.threadId], undefined);
});

test("only approved ACP tests queue behind a project benchmark and Stop withdraws them", async (t) => {
  const p = await savedParent(t);
  const { root } = await p.client.request({ type: "projects" });
  const viewer = await connect(p.threadId, true);
  const jobs = () => viewer.views.findLast((v) => v.jobs)?.jobs;
  const scope = { type: "projectActions", root, threadId: p.threadId } as const;
  const initial: ProjectActions = await viewer.request({
    ...scope,
    operation: { type: "inspect" },
  });
  const saved: ProjectActions = await viewer.request({
    ...scope,
    operation: {
      type: "save",
      revision: initial.revision,
      action: {
        id: "hold",
        label: "Benchmark",
        command: "node wait.cjs",
        resource: "performance",
        hook: null,
        preview: null,
      },
    },
  });
  const trusted: ProjectActions = await viewer.request({
    ...scope,
    operation: {
      type: "trust",
      id: "hold",
      revision: saved.revision,
      trusted: true,
    },
  });
  writeFileSync(
    join(root, "wait.cjs"),
    "setTimeout(()=>process.exit(1),45000);setInterval(()=>{if(require('node:fs').existsSync('release'))process.exit(0)},50)",
  );
  writeFileSync(join(root, "managed.cjs"), "require('node:fs').appendFileSync('ran','once')");
  await viewer.request({
    ...scope,
    operation: {
      type: "run",
      id: "hold",
      revision: trusted.revision,
      terminalId: randomUUID(),
    },
  });
  await t.waitFor(() => assert.equal(jobs()?.[0]?.running, true), {
    timeout: 15000,
  });
  const other = await savedParent(t);
  await other.act({ type: "submit", text: "missing benchmark" });
  const missing = await pending(t, other.threadId);
  await missing.accept();
  await t.waitFor(() => assert.equal(jobs()?.[1]?.threadId, other.threadId));
  for (const cancel of [true, false]) {
    await p.act({ type: "submit", text: "managed test" });
    const command = await pending(t, p.threadId);
    assert.equal(jobs()?.length, 2);
    await command.accept();
    await t.waitFor(() =>
      assert.deepEqual(
        jobs()?.map((j) => [j.resource, j.running]),
        [
          ["performance", true],
          ["performance", false],
          ["heavy", false],
        ],
      ),
    );
    assert.ok(!JSON.stringify(jobs()).includes("managed.cjs"));
    if (cancel) {
      await p.act({ type: "stop" });
      await command.ready();
      await t.waitFor(() => assert.equal(jobs()?.length, 2));
    } else {
      writeFileSync(join(root, "release"), "");
      await missing.ready();
      await t.waitFor(() =>
        assert.ok(
          other.client.views.some((v) =>
            v.entries?.changed.some(
              ([, e]) =>
                e.type === "agent" && e.threadId === other.threadId && e.text === "Launch failed",
            ),
          ),
        ),
      );
      await command.ready();
    }
  }
  await t.waitFor(() => assert.deepEqual(jobs(), []));
  assert.equal(readFileSync(join(root, "ran"), "utf8"), "once");
});

test("an approved agent command appears across viewers and is removed at process exit", async (t) => {
  const p = await savedParent(t);
  const { root } = await p.client.request({ type: "projects" });
  const watcher = await connect(p.threadId, true);
  assert.equal(watcher.views[0].selected, p.threadId);
  const read = async () =>
    (await watcher.request({ type: "hostResources", root, threadId: p.threadId })).threads[
      p.threadId
    ];
  const hold = join(root, ".hold-command");
  writeFileSync(hold, "");
  try {
    await p.act({ type: "submit", text: "measure command" });
    const command = await pending(t, p.threadId);
    assert.equal(await read(), undefined);
    await command.accept();
    await t.waitFor(async () => assert.ok(((await read())?.memory ?? 0) > 0), {
      timeout: 12000,
      interval: 500,
    });
  } finally {
    unlinkSync(hold);
  }
  await t.waitFor(
    () =>
      assert.ok(
        p.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.type === "agent" && e.threadId === p.threadId && e.text === "Command released",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  assert.equal(await read(), undefined);
});

test("a follow-up cannot reuse a previous delegated run's empty task revision", async (t) => {
  const p = await parent(t);
  const task = (args: object) => "tuki:" + JSON.stringify({ name: "tuki_tasks", arguments: args });
  const child = await launch(t, p, task({ action: "list" }));
  const read = async (taskId: string) =>
    JSON.parse((await p.call(t, "task_wait", { taskId })).result);
  const first = await read(child.taskId);
  assert.deepEqual(first.tasks, []);
  assert.ok(first.revision);
  await p.client.request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const follow = await p.call(t, "tuki_thread_send", {
    threadId: child.threadId,
    message: task({ action: "create", title: "Stale report", revision: first.revision }),
  });
  assert.equal(follow.threadId, child.threadId);
  assert.notEqual(follow.taskId, child.taskId);
  const response = await read(follow.taskId);
  assert.match(response.error ?? "", /tasks changed/i, "reject the previous run's task revision");
  const { root } = await p.client.request({ type: "projects" });
  const board = await p.client.request({ type: "taskGraph", root, threadId: p.threadId });
  assert.ok(
    !board.tasks.some((item) => item.childId === child.threadId && item.source === "agent"),
  );
});

test("manual and reported work share the board but only their owners can report changes", async (t) => {
  const p = await savedParent(t);
  const other = await savedParent(t);
  const { root } = await p.client.request({ type: "projects" });
  const read = { type: "taskGraph", threadId: p.threadId, root } as const;
  const observer = await connect(p.threadId, true);
  assert.equal(observer.views[0].selected, p.threadId);
  const graph = () => observer.request(read);
  const create = {
    ...read,
    type: "editWork",
    ownerId: other.threadId,
    revision: (await graph()).revision,
    edit: { action: "create", title: "Review notes" },
  } as const;
  await assert.rejects(
    p.client.requestRaw({
      ...create,
      edit: { ...create.edit, status: "running" },
    }),
    /Invalid workspace/,
  );
  await p.client.request(create);
  await assert.rejects(observer.request(create), /changed/);
  const manual = (await graph()).tasks.find(
    (item) => item.title === "Review notes" && item.parentId === other.threadId,
  );
  assert.ok(manual);
  assert.equal(manual.source, "manual");
  await observer.request({
    ...create,
    revision: (await graph()).revision,
    edit: { action: "update", taskId: manual.taskId, status: "running" },
  });
  const running = (await graph()).tasks.find((item) => item.taskId === manual.taskId);
  assert.equal(running?.created, manual.time);
  const rename = {
    ...create,
    revision: (await graph()).revision,
    edit: { action: "rename", taskId: manual.taskId, title: "Review updated notes" },
  } as const;
  await observer.request(rename);
  await assert.rejects(p.client.request(rename), /changed/);
  assert.equal(
    (await p.client.request(read)).tasks.find((item) => item.taskId === manual.taskId)?.title,
    "Review updated notes",
  );
  const list = () => p.call(t, "tuki_tasks", { action: "list" });
  const start = await list();
  const created = await p.call(t, "tuki_tasks", {
    action: "create",
    revision: start.revision,
    title: "Validate guide",
  });
  assert.ok(created.taskId, JSON.stringify(created));
  const after = await graph();
  const reported = after.tasks.find((item) => item.taskId === created.taskId);
  assert.equal(reported?.source, "agent");
  assert.equal(reported?.stage, "review", "finishing a turn cannot complete an unfinished task");
  assert.equal(reported.parentId, p.threadId);
  const update = {
    action: "update",
    taskId: created.taskId,
    status: "completed",
    revision: after.revision,
  };
  assert.match((await other.call(t, "tuki_tasks", update)).error, /unknown|cannot/i);
  assert.match(
    (await p.call(t, "tuki_tasks", { ...update, taskId: manual.taskId })).error,
    /unknown|cannot/i,
  );
  const linked = await p.call(t, "tuki_tasks", {
    action: "link",
    revision: after.revision,
    taskId: created.taskId,
    blockerId: manual.taskId,
    blocked: true,
  });
  assert.ok(linked.revision);
  assert.match((await p.call(t, "tuki_tasks", update)).error, /changed/);
  const finish = await p.call(t, "tuki_tasks", {
    ...update,
    revision: linked.revision,
  });
  assert.equal(finish.taskId, created.taskId);
  await assert.rejects(
    observer.request({
      ...read,
      type: "setTaskBlocker",
      taskId: manual.taskId,
      blockerId: created.taskId,
      blocked: true,
      revision: finish.revision,
    }),
    /cycle/,
  );
  const child = await launch(t, p, "report delegated progress");
  await t.waitFor(
    async () =>
      assert.ok(
        (await graph()).tasks.some(
          (item) =>
            item.parentId === child.threadId &&
            item.stage === "completed" &&
            item.title === "Check package",
        ),
      ),
    { timeout: 15000 },
  );
  await t.waitFor(
    async () =>
      assert.ok(
        (await entries(child.threadId)).some(
          (item) =>
            item.type === "agent" && item.text === '{"before":0,"titles":["Check package"]}',
        ),
      ),
    { timeout: 15000 },
  );
  await p.call(t, "task_wait", { taskId: child.taskId });
  const closed = await graph();
  const step = closed.tasks.find(
    (item) => item.childId === child.threadId && item.source === "agent",
  );
  assert.equal(step?.stage, "completed");
  for (const status of ["pending", "running", "waiting"] as const) {
    await assert.rejects(
      observer.request({
        ...create,
        ownerId: child.threadId,
        revision: closed.revision,
        edit: { action: "update", taskId: step.taskId, status },
      }),
      /cannot update/i,
      "a viewer cannot restart an agent's task",
    );
  }
  assert.deepEqual(
    (await graph()).tasks.find((item) => item.taskId === step.taskId),
    step,
  );
  await restartAfter(0);
  const fresh = await connect(p.threadId);
  const restored = await fresh.request(read);
  const saved = restored.tasks.find((item) => item.taskId === created.taskId);
  assert.equal(saved?.stage, "completed");
  assert.deepEqual(saved.blockers, [manual.taskId]);
  const remove = {
    ...create,
    revision: (await fresh.request(read)).revision,
    edit: { action: "delete", taskId: manual.taskId },
  } as const;
  await assert.rejects(fresh.request(remove), /blocker/);
  await assert.rejects(
    fresh.request({
      ...remove,
      ownerId: p.threadId,
      edit: { action: "delete", taskId: created.taskId },
    }),
    /manual/,
  );
  await fresh.request({
    ...read,
    type: "setTaskBlocker",
    revision: remove.revision,
    taskId: created.taskId,
    blockerId: manual.taskId,
    blocked: false,
  });
  await assert.rejects(fresh.request(remove), /changed/);
  await fresh.request({ ...remove, revision: (await fresh.request(read)).revision });
  assert.ok(!(await fresh.request(read)).tasks.some((t) => t.taskId === manual.taskId));

  assert.equal(restored.tasks.find((item) => item.taskId === manual.taskId)?.stage, "running");
  assert.doesNotMatch(JSON.stringify(fresh.views[0].threads), /projectWork|Validate guide/);
});

test("unclassified turns, approval waits and replacement checklists reflect actual agent events", async (t) => {
  const p = await parent(t);
  const { root } = await p.client.request({ type: "projects" });
  const read = { type: "taskGraph", threadId: p.threadId, root } as const;
  const graph = async () =>
    (await p.client.request(read)).tasks.filter((task) => task.parentId === p.threadId);
  await p.act({ type: "submit", text: "approval" });
  const held = await pending(t, p.threadId);
  const turn = (await graph()).find((item) => item.source === "turn");
  assert.equal(turn?.status, "waiting");
  assert.match(turn.title, /Waiting for approval/);
  await held.accept();
  await held.ready();
  assert.equal((await graph()).length, 0);
  const publish = async (text: string) => {
    const before = p.client.views.length;
    await p.act({ type: "submit", text });
    await t.waitFor(
      () => {
        assert.ok(
          p.client.views
            .slice(before)
            .some((v) =>
              v.entries?.changed.some(
                ([, e]) => e.type === "agent" && e.text === "Checklist saved",
              ),
            ),
        );
        assert.equal(requiredChat(p.client, p.threadId).status, "ready");
      },
      { timeout: 15000 },
    );
    return (await graph()).find((item) => item.title === "Review build");
  };
  const reported = await publish("publish checklist");
  assert.equal(reported?.source, "plan");
  assert.equal(reported.stage, "review");
  await p.act({ type: "submit", text: "hold checklist" });
  const approval = await pending(t, p.threadId);
  await t.waitFor(async () => {
    const active = (await graph()).find((task) => task.taskId === reported.taskId);
    assert.equal(active?.stage, "running");
    assert.equal(active.status, "waiting");
    assert.ok((active.waitedMs ?? 0) > 0);
  });
  await approval.accept();
  await approval.ready();
  const done = await publish("finish checklist");
  assert.equal(done?.taskId, reported.taskId);
  assert.equal(done.stage, "completed");
  assert.ok(done.finished);
  assert.ok((done.waitedMs ?? 0) > 0);
  assert.equal((await graph()).length, 2);
  await restartAfter(0);
  const saved = await (await connect(p.threadId)).request(read);
  assert.deepEqual(
    saved.tasks.find((task) => task.taskId === reported.taskId),
    done,
  );
});

test("project blockers belong to runs and survive restart without launching work", async (t) => {
  const p = await parent(t);
  const work = await launch(t, p);
  await pending(t, work.threadId);
  const other = await parent(t);
  const first = await launch(t, other);
  const worker = await pending(t, first.threadId);
  const second = await launch(t, other);
  await pending(t, second.threadId);
  const { root } = await p.client.request({ type: "projects" });
  const scope = { threadId: p.threadId, root };
  const read = { type: "taskGraph", ...scope } as const;
  const observer = await connect(p.threadId, true);
  const watching = await connect(work.threadId);
  const graph = await observer.request(read);
  const find = (data: typeof graph, id: string) => {
    const task = data.tasks.find((item) => item.taskId === id);
    assert.ok(task);
    return task;
  };
  assert.equal(find(graph, first.taskId).parentId, other.threadId);
  assert.equal(find(graph, work.taskId).status, "waiting");
  const link = {
    ...scope,
    type: "setTaskBlocker",
    taskId: work.taskId,
    blockerId: first.taskId,
    revision: graph.revision,
    blocked: true,
  } as const;
  await assert.rejects(p.client.request({ ...link, blockerId: work.taskId }), /cycle/);
  await assert.rejects(p.client.request({ ...link, threadId: other.threadId }), /changed/);
  await assert.rejects(p.client.request({ ...link, root: "missing" }), /folder/i);
  await assert.rejects(p.client.requestRaw({ ...link, blocked: "yes" }), /Invalid workspace/);
  await p.client.request(link);
  await t.waitFor(() => assert.ok(observer.views.slice(1).some((view) => view.taskGraphRevision)));
  await assert.rejects(observer.request({ ...link, blockerId: second.taskId }), /changed/);
  await p.client.request({
    ...link,
    blockerId: second.taskId,
    revision: (await p.client.request(read)).revision,
  });
  const both = await observer.request(read);
  assert.deepEqual(
    find(both, work.taskId).blockers,
    [first.taskId, second.taskId],
    "the second viewer must see both saved blockers",
  );
  assert.deepEqual(find(both, second.taskId).blockers, []);
  await assert.rejects(
    observer.request({
      ...link,
      revision: both.revision,
      taskId: first.taskId,
      blockerId: work.taskId,
    }),
    /cycle/,
  );
  await t.waitFor(() => assert.ok(watching.views.slice(1).some((view) => view.taskGraphRevision)));
  assert.ok(!watching.views.slice(1).some((view) => view.entries), "No transcript retransmission");
  assert.doesNotMatch(JSON.stringify(await entries(work.threadId)), /"blockers"/);
  const before = observer.views.length;
  await worker.accept();
  await worker.ready();
  await t.waitFor(() =>
    assert.ok(observer.views.slice(before).some((view) => view.taskGraphRevision)),
  );
  await assert.rejects(
    observer.request({ ...link, revision: both.revision, blocked: false }),
    /changed/,
  );
  await restartAfter(0);
  const fresh = await connect(p.threadId);
  const restored = await fresh.request(read);
  assert.deepEqual(find(restored, work.taskId).blockers, [first.taskId, second.taskId]);
  assert.equal(find(restored, first.taskId).status, "completed");
  assert.equal(find(restored, second.taskId).status, "interrupted");
  const beforeRemove = await entries(work.threadId);
  using db = new DatabaseSync(join(root, "tuki.sqlite3"), { timeout: 5000 });
  db.exec(`CREATE TRIGGER reject_blockers BEFORE UPDATE ON entries
    WHEN json_extract(NEW.data, '$.delegatedRun.blockers') IS NOT NULL
    BEGIN SELECT RAISE(FAIL, 'simulated blocker failure'); END`);
  try {
    await assert.rejects(
      fresh.request({ ...link, revision: restored.revision, blocked: false }),
      /simulated blocker failure/,
    );
    assert.deepEqual(await fresh.request(read), restored);
  } finally {
    db.exec("DROP TRIGGER reject_blockers");
  }
  await fresh.request({ ...link, revision: restored.revision, blocked: false });
  const after = await fresh.request(read);
  assert.deepEqual(find(after, work.taskId).blockers, [second.taskId]);
  assert.equal(find(after, work.taskId).status, "interrupted");
  assert.deepEqual(await entries(work.threadId), beforeRemove);
  assert.deepEqual((await snapshot(work.threadId)).outbox.queue, []);
});

test("a real delegated receipt from a different project cannot block a local task", async (t) => {
  const local = await parent(t);
  const task = await launch(t, local);
  await pending(t, task.threadId);
  const { root } = await local.client.request({ type: "projects" });
  const folder = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    folder.remove();
  });
  await (await connect()).request({ type: "addRoot", root: folder.path });
  const remote = await parent(t, folder.path);
  const foreign = await launch(t, remote);
  await pending(t, foreign.threadId);
  const read = { type: "taskGraph", root, threadId: local.threadId } as const;
  const graph = await local.client.request(read);
  assert.ok(graph.tasks.some((run) => run.taskId === task.taskId));
  assert.ok(!graph.tasks.some((run) => run.taskId === foreign.taskId));
  await assert.rejects(local.client.request({ ...read, root: folder.path }), /folder changed/i);
  await assert.rejects(
    local.client.request({
      ...read,
      type: "setTaskBlocker",
      taskId: task.taskId,
      blockerId: foreign.taskId,
      blocked: true,
      revision: graph.revision,
    }),
    /changed/i,
  );
  await assert.rejects(
    local.client.request({
      ...read,
      type: "editWork",
      ownerId: remote.threadId,
      revision: graph.revision,
      edit: { action: "create", title: "Forbidden" },
    }),
    /changed/i,
  );
  const after = await local.client.request(read);
  assert.equal(after.revision, graph.revision);
  assert.deepEqual(after.tasks.find((item) => item.taskId === task.taskId)?.blockers, []);
});

for (const version of ["v1", "v2"]) {
  test(
    version + " child confirms its requested model before the first prompt or fails unsent",
    async (t) => {
      const p = await parent(t);
      const { root } = await p.client.request({ type: "projects" });
      const log = join(root, "requests.jsonl");
      const run = async (scenario: string, model?: string) => {
        const provider = "registry-" + randomUUID();
        await p.client.request({
          type: "saveAgent",
          revision: null,
          id: provider,
          agent: {
            name: "Model reviewer",
            enabled: true,
            version: "1",
            command: [
              process.execPath,
              join(peersDir, "session-options.ts"),
              version + "-" + scenario,
            ],
            env: {},
          },
        });
        writeFileSync(log, "");
        if (scenario === "private" || scenario === "retired") {
          const refused = await launch(t, p, "Check preview", { provider, model: "old" });
          assert.match(String(refused.error), scenario === "private" ? /preview/i : /basic.*plus/);
          assert.doesNotMatch(String(refused.error), /sensitive/);
          assert.equal(refused.threadId, undefined);
          assert.equal(JSON.parse(readFileSync(log, "utf8")).method, "session/options");
          return refused;
        }
        if (scenario === "rejected") {
          const refused = await launch(t, p, "Verify task model", {
            provider,
            model: "provider-large-unknown",
          });
          assert.match(String(refused.error), /basic.*plus/);
          assert.equal(refused.threadId, undefined);
          assert.deepEqual(
            readFileSync(log, "utf8")
              .trim()
              .split("\n")
              .map((line) => JSON.parse(line).method),
            ["session/options"],
          );
          writeFileSync(log, "");
        }
        const child = await launch(t, p, "Verify task model", {
          provider,
          model,
        });
        assert.ok(child.taskId, JSON.stringify(child));
        const result = await p.call(t, "task_wait", { taskId: child.taskId });
        const trace = readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        if (scenario !== "queued") assert.equal(trace.shift()?.method, "session/options");
        assert.equal(trace[0].method, "session/new");
        const success = scenario === "queued" && model !== "removed";
        assert.deepEqual(
          trace
            .slice(1)
            .map(({ method, params }) => [
              method,
              params.sessionId,
              params.configId ?? params.prompt[0].text,
              params.value,
            ]),
          [
            ...(model === "plus"
              ? [["session/set_config_option", "fixture", "model", "plus"]]
              : []),
            ...(success ? [["session/prompt", "fixture", "Verify task model", undefined]] : []),
          ],
          version + " confirm the delegated model before dispatch",
        );
        if (success) {
          assert.equal(result.status, "completed", JSON.stringify(result));
          assert.equal(result.model, model);
          assert.equal(result.result, "Running " + (model ?? "basic"));
          const board = await p.client.request({ type: "taskGraph", root, threadId: p.threadId });
          const steps = board.tasks.filter(
            (item) => item.parentId === child.threadId && item.source === "plan",
          );
          assert.equal(steps.length, 2);
          assert.equal(steps.find((item) => item.title === "Check model")?.stage, "completed");
          assert.equal(steps.find((item) => item.title === "Review report")?.stage, "review");
          assert.equal(
            board.tasks.find((item) => item.taskId === child.taskId)?.status,
            "completed",
          );
        } else {
          assert.equal(result.status, "failed");
          assert.match(result.error, /model/i);
          assert.doesNotMatch(result.error, /private/);
          assert.equal(result.model, undefined);
          const saved = await snapshot(child.threadId);
          assert.deepEqual(saved.outbox.queue, []);
          assert.equal(
            saved.entries.changed.some(([, e]) => e.type === "user"),
            false,
          );
        }
        return child;
      };
      const target = await run("queued", "plus");
      await run("queued");
      await run("rejected", "plus");
      await run("unconfirmed", "plus");
      await run("queued", "removed");
      await run("private");
      await run("retired");
      const view = await snapshot(p.threadId);
      assert.equal(view.chat.options.find((option) => option.id === "model")?.value, "demo");
      assert.equal(
        view.chat.delegatedTasks?.find((task) => task.taskId === target.taskId)?.model,
        "plus",
      );
      assert.ok(
        (
          await p.call(t, "delegate_task", {
            title: "Draft",
            task: "Unsent",
            model: "other",
          })
        ).error,
      );
      await restartAfter(0);
      const reopened = (await snapshot(p.threadId)).chat.delegatedTasks;
      assert.deepEqual(
        reopened?.map(({ status }) => status),
        ["completed", "completed", "failed", "failed", "failed"],
      );
      assert.equal(reopened?.[0]?.model, "plus");
    },
  );
}

test("a child wake waits through model rejection for an explicit confirmed selection", async (t) => {
  // Removing the default project must not change the workspace for later tests.
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  await restartAfter(0, { dataDir: profile.path });
  const ancestor = await savedParent(t);
  const p = await parent(t, undefined, ancestor.threadId);
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  const { root } = await p.client.request({ type: "projects" });
  const gate = join(root, ".hold-rejected-model");
  const trace = () =>
    readFileSync(join(root, "model-wake.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const chat = () => requiredChat(p.client, p.threadId);
  const choose = () => p.act({ type: "setOption", configId: "model", value: "other" });
  const change = {
    method: "session/set_config_option",
    params: { sessionId: "test-session", configId: "model", value: "other" },
  };
  await t.waitFor(() => assert.equal(chat().status, "ready"));
  writeFileSync(gate, "");
  try {
    await choose();
    await t.waitFor(() => assert.deepEqual(trace(), [change]));
    await worker.accept();
    await worker.ready();
    const held = await snapshot(p.threadId);
    assert.equal(held.chat.pendingModel, "other");
    assert.deepEqual(await wakes(p.threadId), [], "child completion must wait for the model");
    assert.equal(held.chat.canHandoff, false);
  } finally {
    unlinkSync(gate);
  }
  await t.waitFor(() => assert.match(chat().modelError ?? "", /Choose another model/));
  const other = await connect(p.threadId);
  const { projectFolders, resourceRevision } = other.views[0];
  const projectId = projectFolders.find((f) => f.root === root)?.id;
  assert.ok(projectId);
  const remove = { type: "removeProject", projectId, revision: resourceRevision } as const;
  await assert.rejects(
    other.request(remove),
    /delegated result/i,
    "Keep the project open for a pending delegated result",
  );
  await ancestor.act({ type: "setArchived", archived: true });
  const { threads } = await snapshot(p.threadId);
  assert.ok(threads[ancestor.threadId]?.archived);
  const owner = threads[p.threadId];
  assert.ok(owner && !owner.archived, "Keep the pending completion active");
  await p.act({ type: "setDraft", draft: "Keep this draft" });
  assert.deepEqual(await wakes(p.threadId), [], "a refusal must not wake the previous model");
  assert.deepEqual(trace(), [change]);
  await choose();
  await t.waitFor(() => {
    assert.equal(chat().modelError, undefined);
    assert.equal(chat().options.find((o) => o.id === "model")?.value, "other");
    assert.ok(
      p.client.views.some((view) =>
        view.entries?.changed.some(
          ([, e]) =>
            e.threadId === p.threadId &&
            e.type === "agent" &&
            e.text.includes("Received: Tuki delegation") &&
            e.text.includes(child.taskId),
        ),
      ),
    );
  });
  const deliveries = await wakes(p.threadId);
  assert.equal(deliveries.length, 1);
  const delivery = deliveries[0];
  assert.ok(delivery && "wakeId" in delivery);
  assert.equal(delivery.wakeId, "completion:" + child.taskId);
  const calls = trace();
  assert.deepEqual(calls.slice(0, 2), [change, change]);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].method, "session/prompt");
  assert.equal(calls[2].params.sessionId, "test-session");
  assert.equal(calls[2].params.prompt[0].text, delivery.text);
  assert.equal((await snapshot(p.threadId)).threads[p.threadId]?.draft, "Keep this draft");
  await t.waitFor(() => assert.equal(chat().status, "ready"));
  await p.act({ type: "setDraft", draft: "" });
  await ancestor.act({ type: "setArchived", archived: false });
  await ancestor.act({ type: "setArchived", archived: true });
  assert.ok((await snapshot(p.threadId)).threads[p.threadId]?.archived);
  await other.request({ ...remove, revision: (await snapshot(p.threadId)).resourceRevision });
  assert.ok(!(await connect()).views[0].projects.includes(root));
});

test("a busy parent runs queued user work before the notification and keeps unsent files", async (t) => {
  const p = await parent(t);
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  await p.act({ type: "submit", text: "approval" });
  const owner = await pending(t, p.threadId);
  await p.act({ type: "submit", text: "user first" });
  await p.act({
    type: "attachImages",
    images: [{ mimeType: "text/plain", data: "QQ==" }],
  });
  await worker.accept();
  await worker.ready();
  const during = await snapshot(p.threadId);
  assert.deepEqual(
    during.outbox.queue.map((q) => q.text),
    ["user first"],
  );
  assert.equal(during.chat.permissions[0]?.requestId, owner.request.requestId);
  assert.equal((await wakes(p.threadId)).length, 0);
  await owner.accept();
  await t.waitFor(
    () =>
      assert.ok(
        p.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.threadId === p.threadId &&
              e.type === "agent" &&
              e.text.includes("Received: Tuki delegation") &&
              e.text.includes(child.taskId),
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const after = await snapshot(p.threadId);
  const turns = after.entries.changed.map(([, e]) => e).filter((e) => e.type === "user");
  assert.equal(turns.at(-2)?.text, "user first");
  const last = turns.at(-1);
  assert.ok(last && "wakeId" in last && last.wakeId);
  assert.equal(after.outbox.images[0]?.data, "QQ==");
  assert.deepEqual(after.outbox.queue, []);
});

const outputSchema = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    files: { type: "array", items: { type: "string" } },
  },
  required: ["passed", "files"],
};

test("groups suppress the wake only after the parent receives every final result", async (t) => {
  const p = await parent(t);
  // The tools can work before the agent reports its models.
  const { capabilities, claude } = await t.waitFor(
    async () => {
      const capabilities = await p.call(t, "orchestrator_capabilities");
      const claude = capabilities.providers.find(
        (item: { provider: string }) => item.provider === "claude",
      );
      assert.deepEqual(
        claude.models?.map((m: { id: string }) => m.id),
        ["demo", "other"],
      );
      return { capabilities, claude };
    },
    { timeout: 15000 },
  );
  assert.equal(claude.capabilities.workspaceTools, true);
  assert.equal(capabilities.maxConcurrent, 8);
  const tasks = [
    {
      title: "First",
      task: 'contract:{"passed":true,"files":["a.rs"]}',
      outputSchema,
    },
    { title: "Blocked", task: "approval" },
    {
      title: "Mismatch",
      task: 'contract:{"passed":"no","files":[]}',
      outputSchema,
    },
  ];
  const count = (await entries(p.threadId)).filter((e) => e.type === "delegation").length;
  for (const invalid of [
    { model: "other" },
    { provider: "registry-disabled" },
    { outputSchema: { ...outputSchema, required: ["absent"] } },
    { outputSchema: { ...outputSchema, $ref: "https://example.invalid/" } },
    { isolation: "shared", base: "HEAD" },
    { isolation: "worktree", branch: "-invalid" },
    { isolation: "worktree", branch: "HEAD" },
    { isolation: "worktree", base: "bad\nbase" },
    { isolation: "worktree", base: "HEAD~1" },
    { isolation: "worktree", branch: "é".repeat(121) },
    { isolation: "worktree", branch: "invalid..name" },
    {
      outputSchema: {
        ...outputSchema,
        properties: { passed: { type: "boolean", items: null } },
        required: ["passed"],
      },
    },
  ]) {
    assert.ok(
      (
        await p.call(t, "delegate_tasks", {
          tasks: [tasks[0], { ...tasks[1], ...invalid }],
        })
      ).error,
    );
  }
  assert.equal((await entries(p.threadId)).filter((e) => e.type === "delegation").length, count);
  const batch = await p.call(t, "delegate_tasks", { tasks });
  assert.ok(batch.groupId, JSON.stringify(batch));
  const [first, blocked, invalid] = batch.tasks;
  assert.equal(new Set(batch.tasks.map((r: { taskId: string }) => r.taskId)).size, 3);
  const worker = await pending(t, blocked.threadId);
  assert.equal(worker.chat().workspaceTools?.enabled, false);
  assert.equal(worker.chat().browserAccess, false);
  const wait = (args = {}) => p.call(t, "task_group_wait", { groupId: batch.groupId, ...args });
  const some = await wait({ mode: "any" });
  assert.ok(some.done);
  assert.ok(some.tasks.some((r: { status: string }) => ["failed", "completed"].includes(r.status)));
  const selected = await wait({ agentIds: [invalid.threadId, first.threadId] });
  assert.deepEqual(
    selected.tasks.map((r: { taskId: string }) => r.taskId),
    [first.taskId, invalid.taskId],
  );
  assert.deepEqual(selected.tasks[0].output, { passed: true, files: ["a.rs"] });
  assert.equal(selected.tasks[1].status, "failed");
  const overview = (await snapshot(p.threadId)).chat.delegatedTasks;
  assert.deepEqual(
    overview?.map(({ taskId, groupId, status }) => [taskId, groupId, status]),
    [
      [first.taskId, batch.groupId, "completed"],
      [blocked.taskId, batch.groupId, "waiting"],
      [invalid.taskId, batch.groupId, "failed"],
    ],
  );
  assert.match(overview?.[2]?.preview ?? "", /outputSchema/);
  assert.match(selected.tasks[1].error, /outputSchema/);
  assert.equal(selected.tasks[1].output, undefined);
  assert.equal((await wait({ timeoutMs: 1 })).timedOut, true);
  assert.ok((await wait({ agentIds: [p.threadId] })).error);
  assert.ok((await wait({ agentIds: [blocked.threadId, blocked.threadId] })).error);
  assert.ok((await p.call(t, "delegate_tasks", { tasks: Array(8).fill(tasks[1]) })).error);
  assert.equal((await wakes(p.threadId)).length, 0);
  const stranger = await parent(t);
  assert.ok((await stranger.call(t, "task_group_wait", { groupId: batch.groupId })).error);
  const waiting = wait();
  await t.waitFor(() => assert.equal(requiredChat(p.client, p.threadId).status, "working"));
  await worker.accept();
  const all = await waiting;
  assert.equal(all.done, true);
  assert.deepEqual(
    all.tasks.map((r: { status: string }) => r.status),
    ["completed", "completed", "failed"],
  );
  assert.equal(all.tasks[1].result, "Permission: once");
  await p.call(t, "task_status", { taskId: first.taskId });
  assert.deepEqual(await wakes(p.threadId), []);
  await restartAfter(0);
  const client = await connect(p.threadId);
  const resumed = thread(client, p.threadId);
  assert.equal(requiredChat(client, p.threadId).delegatedTasks?.[1]?.preview, "Permission: once");
  await resumed.act({ type: "connect" });
  const grant = () => latestChat(client, p.threadId)?.workspaceTools;
  await t.waitFor(() => assert.ok(grant()), { timeout: 15000 });
  assert.equal(grant()?.enabled, false);
  await resumed.access(true, grant()!.revision);
  assert.deepEqual(
    (await resumed.call(t, "task_group_wait", { groupId: batch.groupId })).tasks,
    all.tasks,
  );
  assert.deepEqual(await wakes(p.threadId), []);
});

test("final cancellation replies during startup leave no extra completion turn", async (t) => {
  const p = await parent(t);
  const { root } = await p.client.request({ type: "projects" });
  const gate = join(root, ".hold-session");
  writeFileSync(gate, "");
  try {
    const { tasks } = await p.call(t, "delegate_tasks", {
      tasks: [
        { title: "First", task: "Check the map" },
        { title: "Second", task: "Check the route" },
      ],
    });
    const [first, second] = tasks;
    const cancel = await p.call(t, "task_cancel", { taskId: first.taskId });
    assert.equal(cancel.status, "cancelled");
    const interrupt = await p.call(t, "tuki_thread_interrupt", {
      threadId: second.threadId,
      taskId: second.taskId,
    });
    assert.equal(interrupt.status, "cancelled");
    await p.call(t, "orchestrator_capabilities");
    assert.deepEqual(await wakes(p.threadId), []);
  } finally {
    unlinkSync(gate);
  }
});

test("a partial group wait or timeout leaves one wake for unread results", async (t) => {
  for (const read of ["any", "timeout", "task_status", "tuki_thread_read"]) {
    const p = await parent(t);
    const batch = await p.call(t, "delegate_tasks", {
      tasks: [
        { title: "Read guide", task: "read" },
        { title: "Check files", task: "approval" },
      ],
    });
    const [first, last] = batch.tasks;
    // The two agents start independently. A permission request from one
    // doesn't mean the other has finished starting, let alone answered.
    const [worker] = await Promise.all([
      pending(t, last.threadId),
      t.waitFor(
        () => {
          const tasks = requiredChat(p.client, p.threadId).delegatedTasks;
          assert.equal(tasks?.find((task) => task.taskId === first.taskId)?.status, "completed");
        },
        { timeout: 15000 },
      ),
    ]);
    if (read === "task_status") {
      assert.equal((await p.call(t, read, { taskId: first.taskId })).result, "Received: read");
    } else if (read === "tuki_thread_read") {
      assert.equal(
        (await p.call(t, read, { threadId: first.threadId, limit: 1 })).messages[0].text,
        "Received: read",
      );
    } else {
      const partial = await p.call(t, "task_group_wait", {
        groupId: batch.groupId,
        ...(read === "any" ? { mode: "any" } : { timeoutMs: 1 }),
      });
      assert.equal(partial.tasks[0].result, "Received: read");
      assert.equal(partial.tasks[1].status, "running");
      assert.equal(partial.timedOut, read === "timeout");
    }
    if (read === "any") {
      const child = thread(await connect(first.threadId), first.threadId);
      await child.act({ type: "setArchived", archived: true });
      assert.ok((await p.call(t, "task_status", { taskId: first.taskId })).error);
    }
    await worker.accept();
    await t.waitFor(async () => assert.equal((await wakes(p.threadId)).length, 1));
    const [wake] = await wakes(p.threadId);
    assert.ok(wake);
    assert.deepEqual("wakeChildren" in wake && wake.wakeChildren, [last.threadId]);
    assert.ok(wake.text.includes(last.taskId));
    assert.ok(!wake.text.includes(first.taskId));
    assert.deepEqual((await snapshot(p.threadId)).threads[first.threadId]?.unread ?? false, false);
  }
});

test("launched children stay quiet while approvals and failures stand out", async (t) => {
  const p = await parent(t);
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  const view = await snapshot(p.threadId);
  assert.equal(view.threads[child.threadId]?.waiting, true);
  assert.ok(!view.threads[child.threadId]?.unread);
  const [marker] = await entries(child.threadId);
  assert.ok(marker && "taskParent" in marker && marker.taskParent === p.threadId);
  const waiting = p.call(t, "task_wait", { taskId: child.taskId });
  await t.waitFor(() => assert.equal(requiredChat(p.client, p.threadId).status, "working"));
  await worker.accept();
  assert.equal((await waiting).result, "Permission: once");
  const failed = await launch(t, p, "workflow failure");
  await t.waitFor(
    () =>
      assert.ok(
        requiredChat(p.client, p.threadId).delegatedTasks?.some(
          (task) => task.taskId === failed.taskId && task.status === "failed",
        ),
      ),
    { timeout: 15000 },
  );
  assert.equal((await snapshot(p.threadId)).threads[failed.threadId]?.unread, true);
  await t.waitFor(async () => assert.equal((await wakes(p.threadId)).length, 1));
  assert.ok((await wakes(p.threadId))[0]?.text.includes(failed.taskId));
});

test("form questions wake the owner, validate before consuming and cannot authorize an approval", async (t) => {
  const p = await parent(t);
  const stranger = await parent(t);
  const child = await launch(t, p, "questions");
  const worker = await pending(t, child.threadId);
  const { taskId } = child;
  await t.waitFor(
    () =>
      assert.ok(
        p.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              "wakeId" in e && typeof e.wakeId === "string" && e.wakeId.startsWith("question:"),
          ),
        ),
      ),
    { timeout: 15000 },
  );
  const [notice] = await wakes(p.threadId);
  assert.ok(notice && "wakeChildren" in notice);
  assert.deepEqual(notice.wakeChildren, [child.threadId]);
  const { question } = await p.call(t, "task_wait", { taskId });
  assert.equal(question.requestId, worker.request.requestId);
  assert.equal(question.message, "Choose settings");
  assert.equal((await snapshot(p.threadId)).chat.delegatedTasks?.[0]?.preview, question.message);
  assert.equal(question.schema.properties.amount.minimum, 1);
  const request = {
    taskId,
    requestId: question.requestId,
    content: { amount: 3, enabled: false },
  };
  assert.ok((await stranger.call(t, "task_answer", request)).error);
  assert.ok(
    (
      await p.call(t, "task_answer", {
        ...request,
        content: { amount: 0, enabled: false },
      })
    ).error,
  );
  for (const content of [
    JSON.stringify({ amount: 0, enabled: false }),
    '{"amount":9223372036854775808,"enabled":false}',
  ]) {
    await assert.rejects(
      worker.act({
        type: "answer",
        requestId: question.requestId,
        action: "accept",
        content,
      }),
      /schema/,
      "Reject out-of-range form integers before consuming the question",
    );
    assert.equal(worker.chat().permissions[0]?.requestId, question.requestId);
  }
  assert.deepEqual(await p.call(t, "task_answer", request), {
    answered: question.requestId,
  });
  assert.equal((await p.call(t, "task_wait", { taskId })).result, "Answered accept 3 false");
  assert.ok((await p.call(t, "task_answer", request)).error);
  await assert.rejects(
    worker.act({
      type: "answer",
      requestId: question.requestId,
      action: "accept",
      content: JSON.stringify(request.content),
    }),
    /resolved/,
  );
  const blocked = await launch(t, p);
  const approval = await pending(t, blocked.threadId);
  assert.equal((await p.call(t, "task_status", { taskId: blocked.taskId })).question, undefined);
  assert.ok(
    (
      await p.call(t, "task_answer", {
        ...request,
        taskId: blocked.taskId,
        requestId: approval.request.requestId,
      })
    ).error,
  );
  assert.equal(approval.chat().permissions[0]?.type, "permission");
  await approval.accept();
  await approval.ready();
});

test("revocation invalidates a pending group wait and its wake even after a new grant", async (t) => {
  const p = await parent(t);
  const batch = await p.call(t, "delegate_tasks", {
    tasks: [{ title: "Waiting", task: "approval" }],
  });
  const worker = await pending(t, batch.tasks[0].threadId);
  const before = p.client.views.length;
  const result = p.call(t, "task_group_wait", {
    groupId: batch.groupId,
    timeoutMs: 10000,
  });
  await t.waitFor(() =>
    assert.ok(p.client.views.slice(before).some((v) => v.chat?.status === "working")),
  );
  const grant = () => {
    const tools = requiredChat(p.client, p.threadId).workspaceTools;
    assert.ok(tools);
    return tools;
  };
  await p.access(false, grant().revision);
  assert.match((await result).error, /workspace tools/i);
  await p.access(true, grant().revision);
  await worker.accept();
  await worker.ready();
  assert.equal((await p.call(t, "task_group_wait", { groupId: batch.groupId })).done, true);
  assert.deepEqual(await wakes(p.threadId), []);
});

test("a cold interrupted task cannot be continued with a different agent by a stale viewer", async (t) => {
  const p = await parent(t);
  const { root } = await p.client.request({ type: "projects" });
  const gate = join(root, ".hold-session");
  writeFileSync(gate, "");
  let child;
  try {
    child = await launch(t, p, "private instructions");
    await restartAfter(0);
  } finally {
    unlinkSync(gate);
  }
  const a = await connect(child.threadId);
  const b = await connect(child.threadId, true);
  const offer = a.views[0].chat.interruptedTask;
  assert.ok(offer);
  assert.equal(offer.message, "private instructions");
  const provider = a.views[0].threads[child.threadId]!.provider;
  await thread(b, child.threadId).act({
    type: "changeProvider",
    provider: "codex",
  });
  await assert.rejects(
    thread(a, child.threadId).act({ type: "continueTask", provider, ...offer }),
    /agent changed/i,
  );
  const state = await snapshot(child.threadId);
  assert.equal(state.chat.status, "idle", "Provider changes must leave interrupted tasks idle");
  assert.equal(state.chat.interruptedTask?.taskId, child.taskId);
  assert.ok(!state.entries.changed.some(([, e]) => e.type === "user"));
});

test("a follow-up keeps its receipt and wakes its owner if saving after dispatch fails", async (t) => {
  const p = await parent(t);
  const { root } = await p.client.request({ type: "projects" });
  const child = await launch(t, p, "first");
  await p.call(t, "task_wait", { taskId: child.taskId });
  await p.client.request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const gate = join(root, ".hold-follow-up");
  // The server may still be committing the first task's completion. Wait for
  // that writer before installing the trigger that rejects the follow-up.
  using db = new DatabaseSync(join(root, "tuki.sqlite3"), { timeout: 5000 });
  db.exec(`CREATE TRIGGER reject_dispatch BEFORE INSERT ON entries
    WHEN json_extract(NEW.data, '$.type') = 'user' AND json_extract(NEW.data, '$.text') = 'delayed follow-up'
    BEGIN SELECT RAISE(FAIL, 'simulated save failure'); END`);
  writeFileSync(gate, "");
  let reply;
  try {
    reply = await p.call(t, "tuki_thread_send", {
      threadId: child.threadId,
      message: "delayed follow-up",
    });
  } finally {
    db.exec("DROP TRIGGER reject_dispatch");
    unlinkSync(gate);
  }
  assert.equal(reply.status, "unknown", JSON.stringify(reply));
  assert.equal(reply.threadId, child.threadId);
  assert.ok(reply.taskId && reply.taskId !== child.taskId);
  await t.waitFor(
    () =>
      assert.ok(
        p.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => "wakeId" in e && e.wakeId === "completion:" + reply.taskId,
          ),
        ),
      ),
    { timeout: 15000 },
  );
  assert.equal(
    (await p.call(t, "task_wait", { taskId: reply.taskId })).result,
    "Received: delayed follow-up",
  );
  assert.equal(
    (await entries(child.threadId)).filter(
      (e) => e.type === "user" && "taskId" in e && e.taskId === reply.taskId,
    ).length,
    1,
  );
});

test("normalized structured results stay within the advertised byte limit", async (t) => {
  const p = await parent(t);
  const task = 'contract:{"passed":true,"samples":[' + Array(5000).fill("1e8").join(",") + "]}";
  const { taskId } = await launch(t, p, task, {
    outputSchema: {
      type: "object",
      properties: {
        passed: { type: "boolean" },
        samples: { type: "array", items: { type: "number" } },
      },
      required: ["passed", "samples"],
    },
  });
  const result = await p.call(t, "task_wait", { taskId });
  assert.equal(result.status, "failed");
  assert.match(result.error, /32000 bytes/);
  assert.equal(result.output, undefined);
});

test("a restart offers an edited continuation only to the selected child and rejects a racing viewer", async (t) => {
  const p = await parent(t);
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  await worker.act({ type: "setDraft", draft: "personal" });
  await restartAfter(0);
  const a = await connect(child.threadId);
  const b = await connect(child.threadId, true);
  const state = a.views[0];
  assert.deepEqual(state.chat.interruptedTask, {
    taskId: child.taskId,
    message: "approval",
  });
  assert.equal(state.chat.status, "idle");
  assert.equal(state.chat.workspaceTools, undefined);
  assert.deepEqual(state.chat.permissions, []);
  assert.deepEqual(state.outbox.queue, []);
  const action = {
    type: "continueTask" as const,
    provider: "claude",
    taskId: child.taskId,
    message: "check what ran",
  };
  await assert.rejects(thread(await connect(p.threadId), child.threadId).act(action), /Select/);
  await assert.rejects(thread(b, child.threadId).act({ ...action, taskId: "stale" }), /Review/);
  await thread(a, child.threadId).act(action);
  await assert.rejects(thread(b, child.threadId).act(action), /no longer/);
  await t.waitFor(
    () =>
      assert.ok(
        a.views.some((v) =>
          v.entries?.changed.some(([, e]) => "text" in e && e.text === "Received: check what ran"),
        ),
      ),
    { timeout: 15000 },
  );
  const saved = await snapshot(child.threadId);
  assert.equal(saved.threads[child.threadId]?.draft, "personal");
  assert.equal(saved.chat.interruptedTask, undefined);
  const messages = saved.entries.changed.map(([, e]) => e).filter((e) => e.type === "user");
  assert.equal(messages.at(-1)?.text, action.message);
  const last = messages.at(-1);
  assert.ok(last);
  assert.notEqual("taskId" in last ? last.taskId : undefined, child.taskId);
  assert.equal(saved.chat.workspaceTools?.enabled, false);
  assert.deepEqual(await wakes(p.threadId), []);
});

test("request-scoped forms, credentials and recursive launches stay outside parent coordination", async (t) => {
  const p = await parent(t);
  const child = await launch(t, p, "request form");
  const form = await pending(t, child.threadId);
  const deny = async (taskId: string, requestId: string) => {
    const status = await p.call(t, "task_status", { taskId });
    assert.equal(status.question, undefined);
    assert.equal(JSON.stringify(status).includes(requestId), false);
    assert.ok(
      (
        await p.call(t, "task_answer", {
          taskId,
          requestId,
          content: { amount: 1, enabled: true },
        })
      ).error,
    );
  };
  assert.equal(form.request.type, "question");
  await deny(child.taskId, form.request.requestId);
  await form.act({
    type: "answer",
    requestId: form.request.requestId,
    action: "decline",
    content: null,
  });
  await form.ready();
  for (const task of ["child credential", "child delegation"]) {
    const run = await launch(t, p, task);
    const worker = await pending(t, run.threadId);
    const selected = await connect(run.threadId);
    const tool = thread(selected, run.threadId);
    await tool.access(true, worker.chat().workspaceTools!.revision);
    await worker.accept();
    if (task === "child credential") {
      await t.waitFor(() => assert.ok(worker.chat().secretRequest), {
        timeout: 15000,
      });
      const { requestId } = worker.chat().secretRequest!;
      await deny(run.taskId, requestId);
      assert.equal(worker.chat().secretRequest?.requestId, requestId);
      await selected.request({
        type: "declineSecret",
        threadId: run.threadId,
        requestId,
      });
    }
    const done = await p.call(t, "task_wait", { taskId: run.taskId });
    assert.match(
      done.result,
      task === "child credential" ? /declined/i : /delegated run cannot start/i,
    );
  }
});

test("stopping the parent discards its wake and preserves a paused user queue", async (t) => {
  const p = await parent(t);
  const child = await launch(t, p);
  const worker = await pending(t, child.threadId);
  await p.act({ type: "submit", text: "approval" });
  const owner = await pending(t, p.threadId);
  await p.act({ type: "submit", text: "hold this" });
  await p.act({ type: "stop" });
  await owner.ready();
  await worker.accept();
  await worker.ready();
  const before = await snapshot(p.threadId);
  assert.equal(before.chat.paused, true);
  assert.deepEqual(
    before.outbox.queue.map((q) => q.text),
    ["hold this"],
  );
  await p.act({ type: "resumeQueue", revision: before.outbox.queueRevision! });
  await t.waitFor(() =>
    assert.ok(
      p.client.views.some((v) =>
        v.entries?.changed.some(([, e]) => "text" in e && e.text === "Received: hold this"),
      ),
    ),
  );
  assert.equal((await p.call(t, "task_status", { taskId: child.taskId })).status, "completed");
  assert.deepEqual(await wakes(p.threadId), []);
});

test("a v2 parent losing its automatic prompt acknowledgement grants no retry authority", async (t) => {
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-wake-"));
  t.after(() => dir.remove());
  const log = join(dir.path, "wake.log");
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  const provider = "registry-" + randomUUID();
  await client.request({
    type: "saveAgent",
    revision: null,
    id: provider,
    agent: {
      name: "Lost receipt",
      enabled: true,
      version: "1",
      command: [process.execPath, join(peersDir, "capabilities.ts"), "--workspace", "v2"],
      env: { TUKI_TEST_WAKE_LOG: log },
    },
  });
  const p = thread(client, await openThread(t, client, root, { provider }));
  await p.act({ type: "connect" });
  const chat = () => requiredChat(client, p.threadId);
  await t.waitFor(() => assert.ok(chat()?.workspaceTools), { timeout: 15000 });
  await p.access(true, chat().workspaceTools!.revision);
  // This agent has no settings to wait for. A finished turn proves the session is ready for writes.
  await p.call(t, "tuki_thread_list");
  const child = await launch(t, p, "approval", { provider: "claude" });
  const worker = await pending(t, child.threadId);
  await worker.accept();
  await t.waitFor(() => assert.ok(readFileSync(log, "utf8").includes(child.taskId)), {
    timeout: 15000,
  });
  await t.waitFor(() => assert.equal(chat().status, "idle"), {
    timeout: 15000,
  });
  for (const fresh of [false, true]) {
    if (fresh) await restartAfter(0);
    const view = await snapshot(p.threadId);
    assert.equal(view.chat.uncertainPrompt, undefined);
    assert.deepEqual(view.outbox.queue, []);
    assert.equal(view.threads[p.threadId]?.draft, "");
    assert.equal(view.entries.changed.filter(([, e]) => "wakeId" in e && e.wakeId).length, 1);
    await assert.rejects(
      thread(await connect(p.threadId), p.threadId).act({
        type: "retryPrompt",
        ticket: "old",
      }),
      /no longer/,
    );
  }
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
});

test("a deleted owner cannot leave a permanent blocker on a different manual task", async (t) => {
  const owner = await savedParent(t),
    other = await savedParent(t);
  const run = await launch(t, owner, "Check links");
  await owner.call(t, "task_wait", { taskId: run.taskId });
  const { root } = await other.client.request({ type: "projects" });
  const scope = { threadId: other.threadId, root };
  const graph = () => other.client.request({ type: "taskGraph", ...scope });
  const edit = { type: "editWork", ...scope, ownerId: other.threadId } as const;
  await other.client.request({
    ...edit,
    revision: (await graph()).revision,
    edit: { action: "create", title: "Write release notes" },
  });
  const board = await graph();
  const manual = board.tasks.find(
    (item) => item.parentId === other.threadId && item.source === "manual",
  )!;
  await other.client.request({
    ...scope,
    type: "setTaskBlocker",
    taskId: run.taskId,
    blockerId: manual.taskId,
    blocked: true,
    revision: board.revision,
  });
  const remove = async () =>
    other.client.request({
      ...edit,
      revision: (await graph()).revision,
      edit: { action: "delete", taskId: manual.taskId },
    });
  await assert.rejects(remove(), /blocker/);
  await owner.act({ type: "deleteThread" });
  assert.ok(!(await graph()).tasks.some((item) => item.taskId === run.taskId));
  await remove();
  assert.ok(!(await graph()).tasks.some((item) => item.taskId === manual.taskId));
});

test("delegation counts Unicode characters before trimming drafts and bounds results in bytes", async (t) => {
  const p = await savedParent(t);
  const title = "🌱".repeat(120);
  const task = "🌱".repeat(32_000);
  const links = async () => (await entries(p.threadId)).filter((e) => e.type === "delegation");
  const access = (enabled: boolean) =>
    p.access(enabled, requiredChat(p.client, p.threadId).workspaceTools!.revision);
  await access(false);
  for (const [name, text] of [
    [title, "א".repeat(16_001)],
    [title, task],
    ["  Check  ", "  Review  "],
  ] as const) {
    const draft = await p.call(t, "delegate_task", { title: name, task: text });
    assert.equal(draft.status, "awaiting_user", draft.error);
    assert.equal(draft.title, name.trim());
    const link = (await links()).at(-1)!;
    const child = (await snapshot(link.childId)).threads[link.childId]!;
    assert.equal(child.title, name.trim());
    assert.equal(child.draft, text.trim());
  }
  assert.match((await launch(t, p, task, { title })).error, /workspace tools/i);
  await access(true);
  for (const start of [false, true]) {
    const tooLong = start ? /input schema/ : /delegation limits/;
    for (const [invalid, expected] of [
      [{ task: task + "א" }, tooLong],
      [{ task: " " + "a".repeat(32_000) }, tooLong],
      [{ title: title + " " }, tooLong],
      [{ title: "\u2003" }, /delegation limits/],
      [{ task: " \n" }, /delegation limits/],
    ] as const) {
      const rejected = await p.call(t, "delegate_task", {
        start,
        title: "Review",
        task: "Check",
        ...invalid,
      });
      assert.match(rejected.error, expected);
    }
  }
  assert.equal((await links()).length, 3);
  const run = await launch(t, p, task, { title });
  const result = await p.call(t, "task_wait", { taskId: run.taskId });
  assert.equal(result.status, "completed");
  assert.equal(result.truncated, true);
  const reply = "Received: " + task;
  assert.ok((await entries(run.threadId)).some((e) => e.type === "agent" && e.text === reply));
  assert.ok(reply.startsWith(result.result));
  assert.equal(Buffer.byteLength(result.result), 31_998);
});

test("delegation rejects unknown explicit model IDs before creating a child", async (t) => {
  const p = await savedParent(t);
  const count = async () => (await snapshot(p.threadId)).chat.delegatedTasks?.length ?? 0;
  const before = await count();
  for (const name of ["delegate_task", "tuki_thread_launch"]) {
    const choose = (model: string) =>
      p.call(t, name, {
        ...(name === "delegate_task" ? { start: true, task: "Check" } : { message: "Check" }),
        title: "Review",
        model,
      });
    assert.match((await choose("🌱".repeat(129))).error, /input schema/);
    assert.match((await choose("\u2003")).error, /1 to 128 characters/);
    const result = await choose("🌱".repeat(128));
    assert.match(String(result.error), /demo.*other/);
    assert.equal(result.threadId, undefined);
    assert.equal(await count(), before);
  }
});
