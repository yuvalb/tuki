import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { link, mkdir, readFile, rename, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import type { WorkspaceCommand } from "@tuki/protocol";
import {
  useServer,
  connect,
  connectViewer,
  createRpcProfile,
  primary,
  profileDir,
  requiredChat,
  thread,
  restartAfter,
} from "@tuki/testing/workspace-rpc";
import { createThread, exchange, freePort, nativeSocket } from "@tuki/testing/phone-host";

useServer();

test("a paired viewer sees live output but cannot stop a single execution", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, codexFlag: "--live", dataDir: profile.path });
  const { root } = await primary.request({ type: "projects" });
  const text = "Run live checks";
  const id = await primary.request({
    type: "newThread",
    provider: "codex",
    root,
    parentId: null,
    draft: text,
  });
  const { viewer } = await browser(port, false, id);
  const { act } = thread(primary, id);
  await act({ type: "submit", text });
  const active = () =>
    viewer.views.findLast((v) => v.selected === id && v.activity)?.activity ?? [];
  await t.waitFor(() => assert.ok(active().some((j) => j.output.includes("passed"))), {
    timeout: 15000,
  });
  const jobs = active();
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((j) => !j.cancellable));
  for (const { run } of jobs) {
    await assert.rejects(
      viewer.request({ type: "thread", threadId: id, action: { type: "stopWork", run } }),
      /unavailable/,
    );
  }
  await t.waitFor(() => assert.notDeepEqual(active(), jobs));
  assert.deepEqual(
    active().map((j) => j.run),
    jobs.map((j) => j.run),
  );
});

test("a paired workspace sees the draft preserved by stale Delete and Archive", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true, dataDir: profile.path });
  const { viewer } = await browser(port, false);
  const threadId = viewer.views[0].selected;
  const web = await connect(threadId, true);
  const deletion = await web.request({ type: "threadImpact", threadId });
  const archive = await viewer.request({
    type: "threadImpact",
    threadId,
    archive: true,
  });
  const draft = "Keep the new route";
  await thread(primary, threadId).act({ type: "setDraft", draft });
  await t.waitFor(() =>
    assert.ok(viewer.views.some((v) => v.threads?.[threadId]?.draft === draft)),
  );
  await assert.rejects(
    web.request({
      type: "thread",
      threadId,
      action: { type: "deleteThread", review: deletion.review },
    }),
    /review/i,
  );
  await assert.rejects(
    viewer.request({
      type: "thread",
      threadId,
      action: { type: "setArchived", archived: true, review: archive.review },
    }),
    /review/i,
  );
  const current = (await connect(threadId)).views[0].threads[threadId]!;
  assert.equal(current.draft, draft);
  assert.ok(!current.archived);
  await thread(viewer, threadId).act({ type: "setArchived", archived: true });
  assert.equal((await connect()).views[0].threads[threadId]?.archived, true);
  await thread(viewer, threadId).act({ type: "setArchived", archived: false });
  assert.equal((await connect(threadId)).views[0].threads[threadId]?.draft, draft);
  await viewer.close();
});

test("file approvals show removed lines only to viewers with project access", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, dataDir: profile.path });
  const desktop = primary;
  const id = await createThread(t, desktop, "Review");
  const { root } = await desktop.request({ type: "projects" });
  const file = join(root, "routes.txt");
  const original = "Home\r\nPrivate route\r\n";
  await writeFile(file, original);
  const { viewer: workspace } = await browser(port, false, id);
  const url = "ws://127.0.0.1:" + port + "/client";
  const { pair } = await desktop.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const phone = await connectViewer(nativeSocket(url), { version: 1, device, selected: id });
  const owner = thread(desktop, id);
  await owner.act({ type: "submit", text: "edit tracked file" });
  await t.waitFor(
    () => {
      for (const viewer of [desktop, workspace, phone]) {
        const approval = requiredChat(viewer, id).permissions[0];
        assert.ok(approval && "detail" in approval);
        assert.equal(approval.hasInput, viewer !== phone);
        assert.match(approval.detail, /\+Garden/);
        assert.equal(approval.detail.includes("-Private route"), viewer !== phone);
        if (viewer === phone) {
          assert.equal(
            approval.detail,
            "Replace routes.txt\nOnly additions shown. Review the full change on the host.\n+Home\n+Garden",
          );
        } else assert.match(approval.detail, /Line endings · CRLF → LF/);
      }
    },
    { timeout: 15000 },
  );
  assert.doesNotMatch(JSON.stringify(phone.views), /Private route|Line endings|CRLF/);
  await owner.act({
    type: "respond",
    requestId: requiredChat(desktop, id).permissions[0]!.requestId,
    optionId: null,
  });
  await t.waitFor(() => assert.equal(requiredChat(desktop, id).status, "ready"));
  assert.equal(await readFile(file, "utf8"), original);
});

test("a paired viewer of the sending thread cannot see or release a live agent message", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, dataDir: profile.path });
  const desktop = primary;
  const id = await createThread(t, desktop, "Review");
  const parent = thread(desktop, id);
  await parent.act({ type: "setDraft", draft: "" });
  await t.waitFor(
    () =>
      assert.ok(
        requiredChat(desktop, id).workspaceTools?.enabled &&
          requiredChat(desktop, id).options.length,
      ),
    { timeout: 15000 },
  );
  const { viewer: phone } = await browser(port, false, id);
  const grant = requiredChat(desktop, id).workspaceTools!;
  assert.equal(requiredChat(phone, id).workspaceTools, undefined);
  await assert.rejects(
    phone.request({
      type: "setWorkspaceTools",
      threadId: id,
      enabled: false,
      revision: grant.revision,
    }),
    /unavailable/,
  );
  assert.deepEqual(requiredChat(desktop, id).workspaceTools, grant);
  const { threadId, taskId } = await parent.call(t, "tuki_thread_launch", {
    title: "Worker",
    message: "first",
  });
  assert.equal((await parent.call(t, "task_wait", { taskId })).status, "completed");
  const pending = parent.call(t, "tuki_thread_send", { threadId, message: "review" });
  await t.waitFor(() => assert.ok(requiredChat(desktop, id).agentMessageRequest));
  const requestId = requiredChat(desktop, id).agentMessageRequest!.requestId;
  const response = { type: "answerAgentMessage" as const, threadId: id, requestId, approve: true };
  await assert.rejects(phone.request(response), /unavailable/);
  assert.equal(phone.views.at(-1)?.selected, id);
  assert.ok(phone.views.every((v) => !v.chat?.agentMessageRequest));
  assert.ok(!JSON.stringify(phone.views).includes(requestId));
  await desktop.request({ ...response, approve: false });
  assert.match((await pending).error, /declined/i);
});

const origin = "https://phone.example";
const invite = (terminal: boolean) =>
  ({ type: "phones", action: "pairWorkspace", terminal }) as const;
test("two local windows share an alert while the paired phone answers independently", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, dataDir: profile.path });
  const desktop = primary;
  const { viewer: phone } = await browser(port, false);
  t.after(() => phone.close());
  const id = desktop.views[0].selected;
  const local = await connect(id, true);
  t.after(() => local.close());
  await phone.request({ type: "thread", threadId: id, action: { type: "selectThread" } });
  await thread(desktop, id).act({ type: "submit", text: "approval" });
  const events = (viewer: typeof desktop) => viewer.views.flatMap((view) => view.alerts ?? []);
  await t.waitFor(
    () => {
      assert.equal(events(desktop).length, 1);
      assert.deepEqual(events(local), events(desktop));
      assert.equal(requiredChat(phone, id).permissions.length, 1);
    },
    { timeout: 15000 },
  );
  const approval = events(desktop)[0]!;
  assert.equal(approval.kind, "approval");
  const claim = { type: "claimAlert", id: approval.id } as const;
  await assert.rejects(phone.request(claim), /unavailable/);
  assert.deepEqual((await Promise.all([desktop.request(claim), local.request(claim)])).sort(), [
    false,
    true,
  ]);
  const { requestId } = requiredChat(phone, id).permissions[0]!;
  await thread(phone, id).act({ type: "respond", requestId, optionId: "once" });
  await t.waitFor(
    () => {
      for (const viewer of [desktop, local, phone]) {
        assert.deepEqual(
          events(viewer).map((e) => e.kind),
          ["approval", "completed"],
        );
        assert.equal(
          viewer.views.findLast((view) => view.threads?.[id])?.threads?.[id]?.waiting,
          false,
        );
      }
    },
    { timeout: 15000 },
  );
  assert.equal(await desktop.request(claim), false);
  const fresh = await connect(id);
  assert.equal(fresh.views[0].alerts, undefined);
  await fresh.close();
});

test("only a paired browser can register Web Push and change its own current settings", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  const options = { remotePort: port, dataDir: profile.path, noAdapters: true };
  await restartAfter(0, options);
  const { viewer, login } = await browser(port, false);
  const status = { type: "webPush", action: "status" } as const;
  await assert.rejects(primary.request(status), /Pair a browser/);
  const before = await viewer.request(status);
  const subscription = {
    endpoint: "https://web.push.apple.com/example-only",
    p256dh: before.publicKey,
    auth: Buffer.alloc(16, 1).toString("base64url"),
  };
  const choices = {
    approvals: true,
    questions: true,
    failures: false,
    finished: true,
    sideChats: false,
    sound: false,
    preview: "private",
  } as const;
  const subscribe = {
    type: "webPush",
    action: "subscribe",
    revision: null,
    choices,
    subscription,
  } as const;
  await assert.rejects(
    viewer.request({
      ...subscribe,
      subscription: { ...subscription, endpoint: "https://example.org/test" },
    }),
    /Invalid browser subscription/,
  );
  const active = await viewer.request(subscribe);
  assert.ok(active.revision);
  assert.deepEqual(active.choices, choices);
  assert.ok(!JSON.stringify(active).includes("example-only"));
  await assert.rejects(
    viewer.request(subscribe),
    /Notifications changed/,
    "Reject a stale notification update",
  );
  await viewer.close();
  await restartAfter(0, options);
  const again = await login();
  assert.deepEqual(await again.request(status), active);
  assert.ok(!JSON.stringify(again.views).includes("example-only"));
  const off = await again.request({
    type: "webPush",
    action: "disable",
    revision: active.revision,
  });
  assert.equal(off.choices, null);
  await again.close();
});

async function browser(port: number, terminal: boolean, selected?: string) {
  const { pair } = await primary.request(invite(terminal));
  assert.ok(pair);
  const url = "ws://127.0.0.1:" + port + "/client";
  await assert.rejects(exchange(url, pair), /4401/);
  const redeem = () =>
    fetch("http://127.0.0.1:" + port + "/pair", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ version: 1, pair, name: "Laptop" }),
    });
  const response = await redeem();
  assert.equal(response.status, 204);
  assert.equal((await redeem()).status, 401);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const open = () => new WebSocket(url, { origin, headers: { cookie } });
  const login = async () => {
    const socket = open();
    const client = await connectViewer(socket, { version: 1, cookie: true, selected });
    return { ...client, socket };
  };
  const forged = { version: 1, cookie: true, terminal: true } as const;
  await assert.rejects(connectViewer(open(), forged), /4401/);
  return { login, viewer: await login() };
}

test("a local-only host can revoke saved devices without enabling pairing", async () => {
  const list = { type: "phones", action: "list" } as const;
  const revoke = (id: string) => ({ type: "phones", action: "revoke", id }) as const;
  const empty = { origin: null, devices: [] };
  assert.deepEqual(await primary.request(list), empty);
  assert.deepEqual(await primary.request(revoke("missing")), { ...empty, revoked: false });
  await assert.rejects(stat(join(profileDir(), "phones.sqlite3")), { code: "ENOENT" });

  const port = await freePort();
  const remote = () => restartAfter(0, { remotePort: port, noAdapters: true });
  await remote();
  const removed = await browser(port, true);
  const kept = await browser(port, false);
  const { devices: connected } = await primary.request(list);
  const devices = connected.map(({ online, ...device }) => {
    assert.equal(online, true);
    return device;
  });
  const id = removed.viewer.views[0].remoteAccess.id;
  const neighbor = kept.viewer.views[0].remoteAccess.id;
  assert.deepEqual(
    devices.map((device) => device.id),
    [id, neighbor],
  );
  await restartAfter(0, { noAdapters: true });
  const web = await connect(undefined, true);
  await assert.rejects(web.request(list), /profile owner/);
  await assert.rejects(web.request(revoke(id)), /profile owner/);
  assert.deepEqual(await primary.request(list), { origin: null, devices });
  await assert.rejects(primary.request(invite(true)), /Enable phone access/);
  await assert.rejects(primary.request({ type: "phones", action: "pair" }), /Enable phone access/);
  await assert.rejects(fetch("http://127.0.0.1:" + port + "/pair"));
  const remaining = { origin: null, devices: [devices[1]] };
  assert.deepEqual(await primary.request(revoke(id)), { ...remaining, revoked: true });
  assert.deepEqual(await primary.request(revoke(id)), { ...remaining, revoked: false });
  assert.deepEqual(await primary.request(list), remaining);
  await remote();
  await assert.rejects(removed.login(), /4401/);
  const restored = await kept.login();
  assert.equal(restored.views[0].remoteAccess.id, neighbor);
  await restored.request({ type: "phones", action: "forget" });
});

async function shellPid(t: TestContext, viewer: Awaited<ReturnType<typeof connect>>, id: string) {
  const write = (data: string) =>
    viewer.request({ type: "terminal", command: { type: "write", id, data } });
  if (process.platform === "win32") await write("\x1b[1;1R");
  await write(`node -p "'shell-'+process.ppid+'-ready'"\r`);
  const processId = () => {
    const output = viewer.terminals
      .map(({ event }) => ("data" in event ? event.data : ""))
      .join("");
    return Number(/shell-(\d+)-ready/.exec(output)?.[1]);
  };
  await t.waitFor(() => assert.ok(processId() > 0), { timeout: 15000 });
  return processId();
}

test("a detached shell exits after 30 seconds and refuses late reattachment", async (t) => {
  const viewer = await connect();
  const id = crypto.randomUUID();
  const root = (await viewer.request({ type: "projects" })).root;
  assert.ok(root);
  const size = { cols: 80, rows: 24 };
  const key = await viewer.request({
    type: "terminal",
    command: { type: "open", id, root, ...size },
  });
  assert.ok(typeof key === "string");
  const pid = await shellPid(t, viewer, id);
  await viewer.close();
  // A real PTY must outlive a short drop, then die even without another command.
  await delay(25000);
  assert.equal(process.kill(pid, 0), true);
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }), {
    timeout: 10000,
  });
  await assert.rejects(
    primary.request({ type: "terminal", command: { type: "resume", id, key, ...size } }),
    /expired/,
  );
});

test("a detached shell requires the same grant and private receipt", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  const owner = await browser(port, true);
  const other = await browser(port, true);
  const id = crypto.randomUUID();
  const root = (await primary.request({ type: "projects" })).root;
  assert.ok(root);
  const size = { cols: 80, rows: 24 };
  const key = await owner.viewer.request({
    type: "terminal",
    command: { type: "open", id, root, ...size },
  });
  assert.ok(typeof key === "string" && key !== id);
  assert.ok(!JSON.stringify(owner.viewer.views).includes(key));
  const resume = { type: "resume", id, key, ...size } as const;
  const resumeShell = (viewer: typeof owner.viewer) =>
    viewer.request({ type: "terminal", command: resume });
  await assert.rejects(resumeShell(await owner.login()), /expired/);
  await owner.viewer.close();
  await assert.rejects(resumeShell(other.viewer), /expired/);
  const next = await owner.login();
  await assert.rejects(
    next.request({
      type: "terminal",
      command: { ...resume, key: crypto.randomUUID() },
    }),
    /expired/,
  );
  await resumeShell(next);
  await assert.rejects(resumeShell(await owner.login()), /expired/);
  const pid = await shellPid(t, next, id);
  assert.deepEqual(other.viewer.terminals, []);
  await next.close();
  // Signal zero checks liveness without sending a signal.
  assert.equal(process.kill(pid, 0), true);
  await primary.request({
    type: "phones",
    action: "revoke",
    id: next.views[0].remoteAccess.id,
  });
  await assert.rejects(owner.login(), /4401/);
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }));
  await other.viewer.request({ type: "phones", action: "forget" });
});

test("only the owner can issue a workspace grant and the terminal is a separate opt-in", async (t) => {
  const port = await freePort();
  const restart = () => restartAfter(0, { remotePort: port, noAdapters: true });
  await restart();
  const local = await connect(undefined, true);
  await assert.rejects(local.request(invite(true)), /profile owner/);
  const limited = await browser(port, false);
  const { viewer } = limited;
  const point = { cursorId: "earlier", messageId: "prompt", position: 0, revision: "old" };
  for (const action of [
    { type: "editFromHere", point, draftRevision: 0 },
    { type: "forkFromHere", point },
  ] as const) {
    await assert.rejects(
      viewer.request({ type: "thread", threadId: viewer.views[0].selected, action }),
      /unavailable in a paired workspace/,
    );
  }
  const id = viewer.views[0].remoteAccess.id;
  const expires = viewer.views[0].remoteAccess.expires;
  assert.ok(expires && Math.abs(expires - Date.now() - 30 * 86400000) < 60000);
  assert.deepEqual(viewer.views[0].remoteAccess, {
    id,
    expires,
    workspace: true,
    terminal: false,
  });
  await assert.rejects(
    viewer.request({
      type: "generateWorkflowKey",
      target: { root: "example", id: "flow", revision: "one" },
      rotate: true,
    }),
    /unavailable/,
  );
  assert.equal(primary.views[0].remoteAccess, undefined);
  const root = (await primary.request({ type: "projects" })).root;
  assert.ok(root);
  await assert.rejects(
    viewer.request({ type: "query", root, query: { type: "files", path: "" } }),
    /outside the Tuki profile/,
  );
  const terminalId = crypto.randomUUID();
  const command = { type: "open", id: terminalId, root, cols: 80, rows: 24 } as const;
  await assert.rejects(
    viewer.request({ type: "terminal", command }),
    /unavailable/,
    "Terminal access requires a separate grant",
  );
  const project = viewer.views[0].projectFolders.find((folder) => folder.primary);
  assert.ok(project?.id);
  assert.equal(viewer.views[0].taskGraphRevision, undefined);
  const threadId = viewer.views[0].selected;
  await thread(primary, threadId).act({ type: "setDraft", draft: "Check the map" });
  const scope = { threadId, root };
  await primary.request({
    type: "editWork",
    ...scope,
    ownerId: threadId,
    revision: (await primary.request({ type: "taskGraph", ...scope })).revision,
    edit: { action: "create", title: "Private work item" },
  });
  const graph = await primary.request({ type: "taskGraph", ...scope });
  const draft = {
    type: "draftTask",
    ...scope,
    ownerId: threadId,
    taskId: graph.tasks.find((task) => task.title === "Private work item")!.taskId,
    revision: graph.revision,
  } as const;
  await assert.rejects(viewer.request(draft), /unavailable/);
  const child = await primary.request(draft);
  await t.waitFor(() => assert.ok(viewer.views.some((view) => view.threads?.[child])));
  assert.ok(viewer.views.every((view) => view.threads?.[child]?.manualTaskId === undefined));
  const review = await viewer.request({ type: "threadImpact", threadId, settle: true });
  assert.ok(review.settlement?.unknown && review.settlement.needsReview);
  assert.deepEqual(review.settlement.tasks, []);
  assert.deepEqual(review.settlement.pulls, []);
  assert.deepEqual(review.settlement.repositories, []);
  assert.equal(review.tasks, 0);
  assert.equal(review.unfinished, 0);
  const archive = await viewer.request({
    type: "threadImpact",
    threadId,
    archive: true,
  });
  assert.ok(archive.review);
  assert.equal(archive.tasks, 0);
  assert.equal(archive.unfinished, 0);
  assert.equal(archive.remoteTasks, 0);
  assert.equal(archive.checkout, null);
  assert.equal(archive.boardReaders, undefined);
  await assert.rejects(viewer.request({ type: "threadImpact", threadId }), /unavailable/);
  assert.equal(viewer.views[0].threads[viewer.views[0].selected]?.lastShare, undefined);
  for (const forbidden of [
    {
      type: "thread",
      threadId: viewer.views[0].selected,
      action: {
        type: "sendAttachments",
        share: { id: crypto.randomUUID(), revision: 1 },
        targetId: child,
        targetProvider: "claude",
        attachmentIds: ["file"],
        text: "Review",
      },
    },
    {
      type: "answerAgentMessage",
      threadId: viewer.views[0].selected,
      requestId: "pending",
      approve: true,
    },
    { type: "preferences", changes: { agentMessages: "automatic" } },
    { type: "hostResources", threadId: viewer.views[0].selected, root: root },
    {
      type: "editWork",
      threadId: viewer.views[0].selected,
      root: root,
      ownerId: viewer.views[0].selected,
      revision: "old",
      edit: { action: "create", title: "Denied" },
    },
    { type: "taskGraph", threadId: viewer.views[0].selected, root },
    {
      type: "setTaskBlocker",
      threadId: viewer.views[0].selected,
      root,
      taskId: "task",
      blockerId: "blocker",
      blocked: true,
      revision: "old",
    },
    invite(true),
    { type: "phones", action: "list" },
    { type: "removeProject", projectId: project.id, revision: "old" },
    { type: "addRoot", root },
    {
      type: "codeCheckpoints",
      threadId: viewer.views[0].selected,
      root,
      action: { type: "list" },
    },
    {
      type: "codeCheckpoints",
      threadId: viewer.views[0].selected,
      root,
      action: { type: "preview", id: "edit" },
    },
    {
      type: "codeCheckpoints",
      threadId: viewer.views[0].selected,
      root,
      action: { type: "restore", id: "edit", preview: "review" },
    },
    { type: "reviewAgentSetting", id: "notice", undo: true },
    { type: "acknowledgeSchedule", id: "task", revision: "first" },
    { type: "preferences", changes: { labWorkflows: true } },
    { type: "preferences", changes: { promptSuggestions: { mode: "off" } } },
    { type: "projectResources", projectId: project.id },
    { type: "dismissResource", projectId: project.id, revision: "old" },
    { type: "setProjectDisplay", projectId: project.id, title: "Denied" },
    {
      type: "setProjectDisplay",
      projectId: project.id,
      appearance: { color: "green", icon: "rocket" },
    },
    {
      type: "pinPhrase",
      content: { slot: 1, text: "Review this", icon: "bug", color: "default" },
    },
    { type: "browser" },
    { type: "reviewContexts" },
    { type: "agentAccounts" },
    { type: "addAgentAccount", agent: "claude", name: "Phone", folder: null },
    { type: "addAgentAccount", agent: "registry-kiro", name: "Phone", folder: null, preview: true },
    { type: "renameAgentAccount", id: "claude", revision: null, name: "Phone" },
    { type: "removeAgentAccount", id: "claude~00000000", revision: "missing", deleteFolder: true },
    {
      type: "projectActions",
      threadId: viewer.views[0].selected,
      root,
      operation: { type: "inspect" },
    },
    {
      type: "projectActions",
      threadId: viewer.views[0].selected,
      root,
      operation: { type: "unattended", revision: "old", id: "check", allowed: true },
    },
    { type: "thread", threadId: viewer.views[0].selected, action: { type: "deleteThread" } },
  ] satisfies WorkspaceCommand[])
    await assert.rejects(viewer.request(forbidden), /unavailable/);
  await assert.rejects(
    viewer.requestRaw({ type: "git", root, action: { type: "push" } }),
    /Invalid phone command/,
  );
  const host = (await connect()).views[0].preferences;
  assert.equal(
    host.projectTitles?.[project.root],
    primary.views[0].preferences.projectTitles?.[project.root],
  );
  assert.equal(viewer.views[0].preferences.promptSuggestions, undefined);
  assert.equal(viewer.views[0].preferences.agentChanges, undefined);
  assert.equal(viewer.views[0].workflows, undefined);
  assert.equal(viewer.views[0].schedules, undefined);
  const enabled = await browser(port, true);
  const other = enabled.viewer.views[0].remoteAccess.id;
  assert.notEqual(other, id);
  await restart();
  const persisted = await limited.login();
  const shell = await enabled.login();
  assert.deepEqual(persisted.views[0].remoteAccess, {
    id,
    expires,
    workspace: true,
    terminal: false,
  });
  assert.deepEqual(shell.views[0].remoteAccess, {
    id: other,
    expires: enabled.viewer.views[0].remoteAccess.expires,
    workspace: true,
    terminal: true,
  });
  await assert.rejects(persisted.request({ type: "terminal", command }), /unavailable/);
  await assert.rejects(
    shell.request({ type: "terminal", command: { ...command, login: "sign-in" } }),
    /unavailable/,
  );
  await shell.request({ type: "terminal", command });
  await t.waitFor(() => assert.ok(shell.terminals.some((item) => item.terminal === terminalId)), {
    timeout: 15000,
  });
  assert.equal(persisted.terminals.length, 0);
  const closed = once(shell.socket, "close");
  const { devices } = await primary.request({ type: "phones", action: "revoke", id: other });
  assert.deepEqual(devices, [
    { id, expires, name: "Laptop", workspace: true, terminal: false, online: true },
  ]);
  assert.equal((await closed)[0], 4401);
  await assert.rejects(enabled.login(), /4401/);
  assert.ok((await persisted.request({ type: "projects" })).root);
});

test("a paired viewer can distinguish hidden threads from deletions across reconnect", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  using folder = createRpcProfile();
  await primary.request({ type: "addRoot", root: folder.path });
  const desktop = await connect();
  const view = desktop.views[0];
  const id = view.selected;
  const root = view.threads[id]!.workspace;
  const projectId = view.projectFolders.find((f) => f.root === root)?.id;
  assert.ok(projectId);
  const { viewer, login } = await browser(port, false, id);
  await desktop.request({ type: "removeProject", projectId, revision: view.resourceRevision });
  await t.waitFor(() => assert.ok(viewer.views.some((v) => v.threads?.[id] === null)));
  assert.ok(viewer.views.find((v) => v.threads?.[id] === null)?.hiddenThreadIds?.includes(id));
  const reconnected = await login();
  const hidden = reconnected.views[0];
  assert.ok(hidden.hiddenThreadIds.includes(id));
  assert.equal(hidden.threads[id], undefined);
  assert.ok(!hidden.projectFolders.some((f) => f.root === root));
  await desktop.request({ type: "addRoot", root });
  await t.waitFor(() => assert.ok(reconnected.views.some((v) => v.threads?.[id])));
  const shown = reconnected.views.find((v) => v.threads?.[id]);
  assert.ok(shown?.hiddenThreadIds && !shown.hiddenThreadIds.includes(id));
});

test("a draft typed during a thread switch stays in the saved thread it was typed in", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  using folder = createRpcProfile();
  await primary.request({ type: "addRoot", root: folder.path });
  const other = await connect();
  const saved = other.views[0].selected;
  const { viewer } = await browser(port, false, saved);
  const open = { type: "newThread", root: folder.path, provider: null, draft: "", parentId: null };
  await viewer.request(open as WorkspaceCommand);
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)?.selected, saved));
  const late = (threadId: string, action: object) =>
    viewer.request({ type: "thread", threadId, action } as WorkspaceCommand);
  await late(saved, { type: "setDraft", draft: "River trail" });
  await t.waitFor(() =>
    assert.ok(other.views.some((view) => view.threads?.[saved]?.draft === "River trail")),
  );
  await assert.rejects(late(saved, { type: "submit", text: "River trail" }), /unavailable/);
  await other.request(open as WorkspaceCommand);
  await t.waitFor(() => assert.notEqual(other.views.at(-1)?.selected, saved));
  await assert.rejects(
    late(other.views.at(-1)!.selected, { type: "setDraft", draft: "Overwrite" }),
    /another viewer/,
  );
});

function initRepository(root: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  git("init", "-q", "-b", "main", "--template=");
  git("config", "core.hooksPath", join(root, ".git", "disabled-test-hooks"));
  git("config", "commit.gpgSign", "false");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  return git;
}

test("paired project choices retain checkouts used only by hidden automation", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const port = await freePort();
  await restartAfter(0, { remotePort: port, dataDir: profile.path });
  const root = join(profile.path, "trail");
  await mkdir(root);
  const git = initRepository(root);
  git("commit", "--allow-empty", "-qm", "First revision");
  await primary.request({ type: "addRoot", root });
  const threadId = (await connect()).views[0].selected;
  const { bases } = await primary.request({
    type: "worktrees",
    root,
    threadId,
  });
  const base = bases.find((b) => b.name === "refs/heads/main");
  assert.ok(base);
  const id = await primary.request({
    type: "createWorktree",
    root,
    threadId,
    base,
    branch: "review",
    mode: "child",
  });
  const checkout = (await connect(id)).views[0].threads[id]!.workspace;
  await thread(primary, id).act({ type: "deleteThread" });
  const { viewer } = await browser(port, false, threadId);
  const choices = (roots: string[]) =>
    t.waitFor(() =>
      assert.deepEqual(
        viewer.views.findLast((v) => v.automatedWorktrees)?.automatedWorktrees,
        roots,
      ),
    );
  const lab = (enabled: boolean) =>
    primary.request({
      type: "preferences",
      changes: { labScheduledTasks: enabled, labWorkflows: enabled },
    });
  await lab(true);
  const task = await primary.request({
    type: "createSchedule",
    spec: {
      root: checkout,
      provider: "claude",
      name: "Survey",
      prompt: "Inspect trails",
      timing: { type: "interval", minutes: 60 },
    },
  });
  await choices([checkout]);
  await primary.request({
    type: "deleteSchedule",
    id: task.id,
    revision: task.revision,
  });
  await choices([]);
  const flow = await primary.request({
    type: "createWorkflow",
    root: checkout,
    definition: {
      name: "Survey",
      trigger: { type: "manual" },
      steps: [{ id: "gate", run: { type: "approval", question: "Publish trails?" } }],
    },
  });
  await choices([checkout]);
  await lab(false);
  const local = (await connect()).views[0];
  assert.deepEqual(local.workflows, []);
  assert.deepEqual(local.automatedWorktrees, [checkout]);
  assert.ok(viewer.views.every((v) => !v.workflows && !v.schedules));
  assert.doesNotMatch(JSON.stringify(viewer.views), /Inspect trails|Publish trails/);
  await lab(true);
  await primary.request({
    type: "deleteWorkflow",
    target: { id: flow.id, revision: flow.revision, root: checkout },
  });
  await choices([]);
});

test("workspace edits require the reviewed text and Git acts on the selected project", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  using folder = createRpcProfile();
  const root = folder.path;
  const file = join(root, "notes.txt");
  const git = initRepository(root);
  await writeFile(file, "draft");
  await writeFile(join(root, "neighbor.txt"), "keep");
  await primary.request({ type: "addRoot", root });
  const selected = (await connect()).views[0].selected;
  const { viewer, login } = await browser(port, false, selected);
  const second = await login();
  const read = { type: "query", root, query: { type: "document", path: "notes.txt" } } as const;
  assert.deepEqual(await viewer.request(read), { ...read.query, text: "draft" });
  const save = {
    type: "saveDocument",
    root,
    path: "notes.txt",
    expected: "draft",
    text: "reviewed",
  } as const;
  await viewer.request(save);
  assert.equal(
    await readFile(file, "utf8"),
    "reviewed",
    "Publish the reviewed document to the selected project",
  );
  await assert.rejects(second.request({ ...save, text: "outdated" }), /changed/);
  assert.deepEqual(await primary.request(read), { ...read.query, text: "reviewed" });
  for (const forbidden of [
    {
      type: "git",
      root,
      action: { type: "stageAll", paths: [save.path], versions: ["stale"] },
    },
    { type: "git", root, action: { type: "reviewDiscard", path: save.path } },
    { type: "file", root, action: { type: "delete", path: save.path, version: "stale" } },
    { type: "repository", root, action: { type: "initialize" } },
    { type: "repository", root, action: { type: "conflictPreview", path: save.path } },
    {
      type: "repository",
      root,
      action: { type: "clone", url: root, folder: "copy", job: crypto.randomUUID() },
    },
    {
      type: "repository",
      root,
      action: {
        type: "update",
        snapshot: "stale",
        operation: { type: "pull", remote: "origin", job: crypto.randomUUID() },
      },
    },
  ] satisfies WorkspaceCommand[])
    await assert.rejects(viewer.request(forbidden), /unavailable/, "Keep bulk staging local");
  assert.equal(git("ls-files"), "");
  const untracked = {
    type: "query",
    root,
    query: { type: "diffVersion", path: save.path, revision: "untracked" },
  } as const;
  const original = await viewer.request(untracked);
  assert.match(original.version, /^[0-9a-f]{64}$/);
  assert.deepEqual(await second.request(untracked), original);
  assert.notDeepEqual(await primary.request(untracked), original);
  await assert.rejects(viewer.request({ ...untracked, root: dirname(root) }));
  const list = await viewer.request({
    type: "query",
    root,
    query: { type: "changes", staging: true },
  });
  const version = list.changes.find((row) => row.path === save.path)?.version;
  assert.ok(version);
  const stage = {
    type: "git",
    root,
    action: { type: "stage", path: save.path, version },
  } as const;
  await second.request({ ...save, expected: "reviewed", text: "new edit" });
  await assert.rejects(viewer.request(stage), /review/i);
  assert.equal(git("ls-files"), "");
  assert.equal(await readFile(file, "utf8"), "new edit");
  await second.request({ ...save, expected: "new edit" });
  await viewer.request(stage);
  const revisions = () =>
    second.views.flatMap((view) => (view.gitRevisions?.[root] ? [view.gitRevisions[root]] : []));
  await t.waitFor(() => assert.equal(revisions().length, 1));
  assert.equal(git("show", ":notes.txt"), "reviewed");
  assert.equal(git("ls-files").trim(), save.path);
  const check = {
    type: "query",
    root,
    query: { type: "diffVersion", path: save.path, revision: "staged" },
  } as const;
  const mark = await viewer.request(check);
  assert.match(mark.version, /^[0-9a-f]{64}$/);
  assert.deepEqual(await second.request(check), mark);
  assert.notDeepEqual(await primary.request(check), mark);
  await assert.rejects(
    viewer.request({ ...check, query: { ...check.query, revision: "untracked" } }),
  );
  await assert.rejects(viewer.request({ ...check, root: dirname(root) }));
  const { snapshot } = await viewer.request({
    type: "query",
    root,
    query: { type: "changes" },
  });
  assert.ok(snapshot);
  const commit = {
    type: "git",
    root,
    action: { type: "commit", snapshot, message: "Notes" },
  } as const;
  await viewer.request({ ...stage, action: { type: "unstage", path: save.path } });
  assert.equal(git("ls-files"), "");
  await t.waitFor(() => assert.equal(revisions().length, 2));
  assert.notEqual(revisions()[0], revisions()[1]);
  await assert.rejects(second.request(commit), /changed/);
  await viewer.request(stage);
  const hooks = join(root, ".git", "disabled-test-hooks");
  await mkdir(hooks);
  const hook = join(hooks, "pre-commit");
  await writeFile(hook, "#!/bin/sh\necho 'Local checks only' >&2\nexit 1\n", { mode: 0o755 });
  await assert.rejects(
    viewer.request({ ...commit, action: { ...commit.action, job: crypto.randomUUID() } }),
    (error: Error) =>
      /Commit failed/.test(error.message) && !error.message.includes("Local checks only"),
  );
  await rename(hook, hook + ".disabled");
  await viewer.request(commit);
  assert.equal(git("show", "HEAD:notes.txt"), "reviewed");
  assert.equal(git("ls-tree", "--name-only", "HEAD").trim(), save.path);
  await link(join(root, "neighbor.txt"), join(root, "linked.txt"));
  for (const path of ["../notes.txt", ".git/config", "linked.txt", "absent.txt", file])
    await assert.rejects(viewer.request({ ...save, path, expected: "keep" }));
  await assert.rejects(viewer.request({ ...save, expected: "reviewed", text: "\0binary" }));
  assert.equal(await readFile(join(root, "neighbor.txt"), "utf8"), "keep");
  assert.equal(await readFile(file, "utf8"), "reviewed");
  const writes = await Promise.allSettled(
    [viewer, second].map((client, index) =>
      client.request({ ...save, expected: "reviewed", text: "writer " + index }),
    ),
  );
  assert.equal(writes.filter((write) => write.status === "fulfilled").length, 1);
  const stale = writes.find((write) => write.status === "rejected");
  assert.match(String(stale?.reason), /changed/);
  const saved = "writer " + writes.findIndex((write) => write.status === "fulfilled");
  assert.equal(await readFile(file, "utf8"), saved);
  await assert.rejects(
    viewer.request({ ...save, expected: saved, text: "x".repeat(2 * 1024 * 1024 + 1) }),
    /2 MiB/,
  );
  await viewer.request({
    type: "thread",
    threadId: selected,
    action: {
      type: "renameThread",
      expectedTitle: viewer.views[0].threads[selected]!.title,
      newTitle: "Reviewed",
    },
  });
  await t.waitFor(() =>
    assert.ok(primary.views.some((v) => v.threads?.[selected]?.title === "Reviewed")),
  );
  assert.ok(viewer.views.slice(1).every((v) => !v.remoteAccess));
  const side = await viewer.request({
    type: "newSideChat",
    parentId: selected,
    draft: "",
    command: null,
  });
  const next = {
    type: "setNextModel",
    provider: "claude",
    sessionId: "old",
    selection: { model: "other" },
  } as const;
  await assert.rejects(
    viewer.request({ type: "thread", threadId: selected, action: next }),
    /session changed/,
  );
  await assert.rejects(
    viewer.request({
      type: "thread",
      threadId: selected,
      action: { ...next, selection: { model: "other", effort: "high" } },
    }),
    /unavailable/,
  );
  await viewer.request({ type: "watchThread", threadId: side });
  await assert.rejects(
    viewer.request({ type: "thread", threadId: side, action: next }),
    /unavailable/,
  );
  await t.waitFor(() => assert.ok(viewer.views.some((view) => view.side?.selected === side)));
  // A viewer only receives removals for thread summaries it has already seen.
  await t.waitFor(() => assert.ok(primary.views.some((view) => view.threads?.[side]?.sideChat)));
  await viewer.request({ type: "discardUnusedSideChat", threadId: side });
  await t.waitFor(() => assert.ok(primary.views.some((view) => view.threads?.[side] === null)));
});

test("workspace file access stays in the selected project and excludes private profile folders", async () => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  using folder = createRpcProfile();
  const project = folder.path;
  const nested = join(profileDir(), "private");
  await mkdir(nested);
  await writeFile(join(nested, "note"), "original");
  await writeFile(join(project, "note"), "original");
  const directoryLink = process.platform === "win32" ? "junction" : "dir";
  await symlink(nested, join(project, "alias"), directoryLink);
  await mkdir(join(project, "docs"));
  await writeFile(join(project, "docs/note"), "original");
  await symlink(join(project, "docs"), join(project, "linked-docs"), directoryLink);
  await primary.request({ type: "addRoot", root: nested });
  const privateThread = (await connect()).views[0].selected;
  const nestedGit = initRepository(nested);
  await assert.rejects(
    primary.request({ type: "git", root: nested, action: { type: "reviewDiscard", path: "note" } }),
    /outside the Tuki profile/,
  );
  await assert.rejects(
    primary.request({
      type: "git",
      root: nested,
      action: { type: "stageAll", paths: ["note"], versions: ["stale"] },
    }),
    /outside the Tuki profile/,
  );
  assert.equal(nestedGit("ls-files"), "");
  await primary.request({ type: "addRoot", root: project });
  const selected = (await connect()).views[0].selected;
  const { viewer } = await browser(port, false, selected);
  const save = (root: string, path: string) =>
    viewer.request({ type: "saveDocument", root, path, expected: "original", text: "edited" });
  const part = { type: "part", path: "note", offset: 0 } as const;
  const readPart = (root: string, path: string) =>
    viewer.request({ type: "query", root, query: { ...part, path } });
  const first = await readPart(project, "note");
  assert.equal(first.type, "part");
  if (first.type !== "part") throw Error("Expected file contents.");
  assert.equal(Buffer.from(first.data, "base64").toString(), "original");
  await assert.rejects(readPart(nested, "note"), /Select this project/);
  await assert.rejects(readPart(project, "alias/note"));
  await assert.rejects(readPart(project, "linked-docs/note"));
  await assert.rejects(readPart(project, join(project, "linked-docs", "note")));
  await assert.rejects(readPart(project, join(project, "alias", "note")));
  const location = await viewer.request({
    type: "query",
    root: project,
    query: { type: "locate", path: "note" },
  });
  assert.deepEqual(location, {
    type: "location",
    path: "note",
    absolute: "",
    directory: false,
  });
  await assert.rejects(
    viewer.request({
      type: "query",
      root: project,
      query: { ...part, version: "stale" },
    }),
    /changed/,
  );
  await assert.rejects(save(nested, "note"), /Select this project/);
  await assert.rejects(save(project, "alias/note"), /inside the project/);
  await assert.rejects(save(project, "linked-docs/note"), /unlinked/);
  assert.equal(await readFile(join(project, "docs/note"), "utf8"), "original");
  await viewer.request({
    type: "thread",
    threadId: privateThread,
    action: { type: "selectThread" },
  });
  await assert.rejects(save(nested, "note"), /outside the Tuki profile/);
  assert.equal(await readFile(join(nested, "note"), "utf8"), "original");
  assert.equal(await readFile(join(project, "note"), "utf8"), "original");
  await primary.request({ type: "createProject", name: "Maps", git: false });
  const fresh = (await connect()).views[0];
  const managed = fresh.threads[fresh.selected]!.workspace;
  await writeFile(join(managed, "note"), "original");
  await viewer.request({
    type: "thread",
    threadId: fresh.selected,
    action: { type: "selectThread" },
  });
  await save(managed, "note");
  assert.equal(await readFile(join(managed, "note"), "utf8"), "edited");
  await rename(managed, managed + "-original");
  await symlink(nested, managed, directoryLink);
  await assert.rejects(save(managed, "note"), /outside the Tuki profile/);
  assert.equal(await readFile(join(nested, "note"), "utf8"), "original");
});

test("continue creates a bounded draft without paging a paired workspace", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, noAdapters: true });
  const { root } = await primary.request({ type: "projects" });
  const parentId = crypto.randomUUID();
  await primary.request({
    type: "importThread",
    data: {
      thread: {
        id: parentId,
        workspace: root,
        provider: "claude",
        title: "Trail notes",
        draft: "keep",
      },
      entries: Array.from({ length: 10000 }, (_, position) => ({
        threadId: parentId,
        position,
        type: position === 9998 ? "thought" : position % 2 ? "agent" : "user",
        text: position === 9998 ? "hidden detail" : "Update " + position,
      })),
      usage: [],
    },
  });
  const { viewer } = await browser(port, false, parentId);
  const command = { type: "continueThread", parentId, provider: "claude" } as const;
  assert.equal(viewer.views[0].entries.length, 100);
  await assert.rejects(viewer.request({ ...command, handoffPosition: 3 }), /agent changed/);
  await viewer.request(command);
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)?.selected, parentId));
  await assert.rejects(viewer.request(command), /unavailable/);
  const child = viewer.views.at(-1)!.selected;
  const snapshot = (await connect(child)).views[0];
  const thread = snapshot.threads[child]!;
  assert.equal(thread.parentId, parentId);
  assert.equal(thread.workspace, root);
  assert.equal(thread.provider, "claude");
  assert.equal(snapshot.threads[parentId]?.draft, "keep");
  assert.match(thread.draft, /user: Update 9800/);
  assert.match(thread.draft, /agent: Update 9999\n\nNext task: $/);
  assert.doesNotMatch(thread.draft, /hidden detail|Update 0\b/);
  assert.ok(thread.draft.length < 24100);
  assert.deepEqual(
    viewer.views.filter((v) => v.selected === parentId && v.entries).map((v) => v.entries?.length),
    [100],
  );
});

test("a paired workspace sees a turn end without the marker behind finished alerts", async (t) => {
  const port = await freePort();
  await restartAfter(0, { remotePort: port });
  const threadId = await createThread(t, primary, "");
  const { viewer } = await browser(port, false, threadId);
  const text = "Water the beans";
  await primary.request({ type: "thread", threadId, action: { type: "submit", text } });
  const latest = (views: typeof primary.views) =>
    views.findLast((view) => view.threads?.[threadId])?.threads?.[threadId];
  await t.waitFor(() => assert.ok(latest(primary.views)?.completedTurn), { timeout: 15000 });
  await t.waitFor(() => {
    assert.ok(viewer.views.some((view) => view.threads?.[threadId]?.busy));
    assert.equal(latest(viewer.views)?.busy, false);
  });
  assert.ok(viewer.views.every((view) => !view.threads?.[threadId]?.completedTurn));
});
