import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { linkedHosts, linkHost, startHost } from "@tuki/testing/linked-hosts";
import { WebSocket } from "ws";
import { exchange } from "@tuki/testing/phone-host";
import {
  newThread,
  openThread,
  waitForWorkspaceTools,
  thread,
  connectViewer,
} from "@tuki/testing/workspace-rpc";
import type { BoardAccess, BoardAction, BoardView } from "@tuki/protocol";

const box = (x: number) => ({
  type: "rectangle",
  id: "north",
  x,
  y: 20,
  width: 120,
  height: 60,
  version: 1,
});
test("two viewers joining one thread leave exactly one request across both owners", async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-board-joins-"));
  t.after(() => dir.remove());
  const guest = await startHost(t, "laptop", dir.path);
  const dest = guest.owner.views[0].selected;
  const second = await guest.openOwner(dest);
  t.after(() => second.close());
  async function publish(name: string, x: number) {
    const host = await startHost(t, name, dir.path);
    const threadId = host.owner.views[0].selected;
    const board = (action: BoardAction) => host.owner.request({ type: "board", threadId, action });
    await board({ type: "publish", elements: [box(x)] });
    const link = await linkHost(guest, host, { action: "inviteControl" });
    await t.waitFor(() => assert.ok(linkedHosts(guest.owner.views)[link.id]?.threads[threadId]), {
      timeout: 10000,
    });
    const action = {
      type: "join",
      host: link.id,
      revision: link.revision,
      thread: threadId,
    } as const;
    return { board, action, x };
  }
  const studio = await publish("studio", 10);
  const cabin = await publish("cabin", 40);
  const read = { type: "read" } as const;
  for (const other of [cabin, studio]) {
    const results = await Promise.allSettled([
      guest.owner.request({ type: "board", threadId: dest, action: studio.action }),
      second.request({ type: "board", threadId: dest, action: other.action }),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    for (const result of results)
      if (result.status === "rejected")
        assert.match(String(result.reason), /changed|access ended/i);
    const accepted = results[0].status === "fulfilled" ? studio : other;
    const rejected = accepted === studio ? cabin : studio;
    assert.deepEqual(
      (await rejected.board(read)).requests,
      [],
      "The losing join must not reach the other owner",
    );
    const pending = await accepted.board(read);
    assert.equal(pending.requests.length, 1);
    await accepted.board({
      type: "grant",
      id: pending.requests[0]!.id,
      revision: pending.revision,
      access: "edit",
    });
    const active = await second.request({ type: "board", threadId: dest, action: read });
    assert.deepEqual(active.elements, [box(accepted.x)]);
    await guest.owner.request({
      type: "board",
      threadId: dest,
      action: { type: "leave", revision: active.revision },
    });
    for (const owner of [studio, cabin]) assert.deepEqual((await owner.board(read)).requests, []);
  }
});

test("one board across servers requires a control link, a specific thread and current edit access", async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-boards-"));
  t.after(() => dir.remove());
  const project = join(dir.path, "atlas");
  const studio = await startHost(t, "studio", project);
  const laptop = await startHost(t, "laptop", project);
  const source = studio.owner.views[0].selected;
  const client = laptop.owner;
  const { root } = await client.request({ type: "projects" });
  const dest = await openThread(t, client, root, { provider: "claude" });
  const tools = await waitForWorkspaceTools(t, client, dest);
  const agent = thread(client, dest);
  await agent.act({ type: "setDraft", draft: "Review the route" });
  await agent.act({ type: "setDraft", draft: "" });
  await agent.access(true, tools.revision);
  const tool = (args: object) => agent.call(t, "tuki_whiteboard", args);
  const call = (host: typeof studio, threadId: string) => (action: BoardAction) =>
    host.owner.request({
      type: "board",
      threadId,
      action,
    });
  const owner = call(studio, source),
    guest = call(laptop, dest);
  const read = { type: "read" } as const;
  assert.equal((await owner(read)).state, "private");
  await owner({ type: "publish", elements: [box(10)] });
  const list = (await laptop.manage({ action: "link", invitation: await studio.invite() }))
    .links[0]!;
  const request = (host: string, revision: string) =>
    guest({ type: "join", host, revision, thread: source });
  await assert.rejects(request(list.id, list.revision), /control/i);
  await laptop.manage({
    action: "unlink",
    id: list.id,
    revision: list.revision,
  });
  const link = await linkHost(laptop, studio, { action: "inviteControl" });
  await t.waitFor(() => assert.ok(linkedHosts(laptop.owner.views)[link.id]?.threads[source]), {
    timeout: 10000,
  });
  await assert.rejects(request(link.id, "old"), /control/i);
  const pending = await request(link.id, link.revision);
  assert.equal(pending.state, "pending");
  assert.equal(pending.elements, undefined);
  const review = await owner(read);
  assert.equal(review.requests[0]?.thread, dest);
  const id = review.requests[0]!.id;
  const openBoard = { type: "board", threadId: source, action: read } as const;
  const relay = await connectViewer(new WebSocket(laptop.local), {
    token: laptop.clientToken,
    target: { id: link.id, revision: link.revision },
    selected: source,
  });
  await assert.rejects(relay.request(openBoard), /unavailable/);
  await relay.close();
  const url = studio.remote.replace("http", "ws") + "/client";
  const pair = await studio.owner.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair.pair);
  const phone = await connectViewer(new WebSocket(url, { origin: "https://localhost" }), {
    version: 1,
    device,
    selected: source,
  });
  await assert.rejects(phone.request(openBoard), /unavailable/);
  await phone.close();
  const origin = "https://studio.example.org";
  const workspace = await studio.owner.request({
    type: "phones",
    action: "pairWorkspace",
    terminal: false,
  });
  const response = await fetch(studio.remote + "/pair", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ version: 1, pair: workspace.pair, name: "Browser" }),
  });
  assert.equal(response.status, 204);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const paired = await connectViewer(new WebSocket(url, { origin, headers: { cookie } }), {
    version: 1,
    cookie: true,
    selected: source,
  });
  const publicView = await paired.request(openBoard);
  assert.deepEqual(publicView.elements, [box(10)]);
  assert.deepEqual(publicView.requests, []);
  await assert.rejects(
    paired.request({
      ...openBoard,
      action: { type: "agent", revision: review.revision, access: "edit" },
    }),
    /unavailable/,
  );
  await assert.rejects(
    paired.request({
      ...openBoard,
      action: { type: "grant", id, revision: review.revision, access: "edit" },
    }),
    /unavailable/,
  );
  await paired.close();
  const view = await owner({
    type: "grant",
    id,
    revision: review.revision,
    access: "view",
  });
  const seen = await guest(read);
  assert.deepEqual(seen.elements, [box(10)]);
  assert.equal(seen.agent, "off");
  await assert.rejects(
    guest({ type: "save", revision: seen.revision, elements: [box(35)] }),
    /edit/i,
  );
  await owner({ type: "grant", id, revision: view.revision, access: "edit" });
  const before = await owner(read);
  const current = await guest(read);
  await guest({
    type: "save",
    revision: current.revision,
    elements: [box(35)],
  });
  await assert.rejects(
    owner({ type: "save", revision: before.revision, elements: [box(45)] }),
    /changed/i,
  );
  assert.match((await tool({ action: "read" })).error, /access/i);
  const granted = await guest({
    type: "agent",
    revision: (await guest(read)).revision,
    access: "edit",
  });
  assert.deepEqual((await tool({ action: "read" })).elements, [box(35)]);
  const created = await tool({
    action: "add",
    revision: granted.revision,
    shape: { type: "arrow", x: 25, y: 15, width: -20, height: 40 },
  });
  assert.ok(created.id, created.error);
  const edited = await owner(read);
  assert.equal(edited.agent, "off");
  assert.deepEqual(edited.elements?.[0], box(35));
  assert.partialDeepStrictEqual(edited.elements?.[1], {
    id: created.id,
    points: [
      [0, 0],
      [-20, 40],
    ],
  });
  const resized = await tool({
    action: "update",
    id: created.id,
    revision: created.revision,
    shape: { height: 60 },
  });
  assert.partialDeepStrictEqual((await owner(read)).elements?.[1], {
    points: [
      [0, 0],
      [-20, 60],
    ],
  });
  await tool({ action: "remove", id: created.id, revision: resized.revision });
  const latest = await owner(read);
  assert.deepEqual(latest.elements, [box(35)]);
  assert.doesNotMatch(JSON.stringify(laptop.owner.views.map((v) => v.hosts)), /north/);
  await assert.rejects(
    owner({
      type: "save",
      revision: latest.revision,
      elements: [{ ...box(10), type: "image" }],
    }),
    /The image at 10, 20 cannot be shared/,
  );
  await assert.rejects(
    owner({
      type: "save",
      revision: latest.revision,
      elements: [{ ...box(10), roundness: { type: 1, unexpected: {} } }],
    }),
    /invalid/i,
  );
  await owner({ type: "grant", id, revision: latest.revision, access: "off" });
  assert.match((await tool({ action: "read" })).error, /access/i);
  const revoked = await guest(read);
  assert.equal(revoked.state, "unavailable");
  assert.equal(revoked.elements, undefined);
  await assert.rejects(
    guest({ type: "save", revision: granted.revision, elements: [box(80)] }),
    /access/i,
  );
  await guest({ type: "leave", revision: revoked.revision });
  const again = await request(link.id, link.revision);
  assert.equal(again.state, "pending");
  await guest({ type: "leave", revision: again.revision });
  assert.deepEqual(
    (await owner(read)).requests,
    [],
    "Withdrawing a request removes it on the owner",
  );
  assert.equal((await request(link.id, link.revision)).state, "pending");
  const newRequest = await owner(read);
  assert.equal(newRequest.requests.length, 1);
  await owner({
    type: "grant",
    id: newRequest.requests[0]!.id,
    revision: newRequest.revision,
    access: "edit",
  });
  const rejoined = await guest(read);
  assert.equal(rejoined.agent, "off");
  await guest({ type: "leave", revision: rejoined.revision });
  assert.deepEqual(
    (await owner(read)).requests,
    [],
    "Leaving removes the active grant on the owner",
  );
  assert.equal((await request(link.id, link.revision)).state, "pending");
  await studio.stop();
  const offline = await guest(read);
  assert.equal(offline.state, "unavailable");
  await guest({ type: "leave", revision: offline.revision });
  assert.equal((await guest(read)).state, "private");
  await studio.start();
  assert.equal(studio.owner.views[0].selected, source);
  assert.deepEqual((await owner(read)).elements, [box(35)]);
});

const read = { type: "read" } as const;

/** One published board, and a second server with a control link to it. */
async function linkedBoard(t: TestContext, publish = true) {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-board-link-"));
  t.after(() => dir.remove());
  const studio = await startHost(t, "studio", join(dir.path, "atlas"));
  const laptop = await startHost(t, "laptop", join(dir.path, "atlas"));
  const source = studio.owner.views[0].selected;
  const dest = laptop.owner.views[0].selected;
  // Read the connection each time, since a restart replaces it.
  const owner = (action: BoardAction) =>
    studio.owner.request({ type: "board", threadId: source, action });
  const guest = (action: BoardAction, threadId = dest) =>
    laptop.owner.request({ type: "board", threadId, action });
  if (publish) await owner({ type: "publish", elements: [box(10)] });
  async function link(from = laptop) {
    const current = await linkHost(from, studio, { action: "inviteControl" });
    await t.waitFor(() => assert.ok(linkedHosts(from.owner.views)[current.id]?.threads[source]), {
      timeout: 10000,
    });
    return current;
  }
  const ask = (to: Awaited<ReturnType<typeof link>>, threadId = dest) =>
    guest({ type: "join", host: to.id, revision: to.revision, thread: source }, threadId);
  async function grant(access: BoardAccess, thread = dest) {
    const { requests, revision } = await owner(read);
    const { id } = requests.find((r) => r.thread === thread)!;
    return owner({ type: "grant", id, revision, access });
  }
  const pending = () => studio.owner.views.findLast((v) => v.pendingBoards)?.pendingBoards;
  return { studio, laptop, source, dest, owner, guest, link, ask, grant, pending };
}

test("permission changes never refuse a drawing that is still open", async (t) => {
  const { laptop, dest, owner, guest, link, ask, grant } = await linkedBoard(t);
  const opened = await owner(read);
  const to = await link();
  await ask(to);
  await owner({ type: "save", revision: opened.revision, elements: [box(20)] });
  await grant("edit");
  const seen = await guest(read);
  assert.deepEqual(seen.elements, [box(20)]);
  assert.equal(seen.drawing.split(":")[1], (await owner(read)).drawing);

  await owner({ type: "agent", revision: (await owner(read)).revision, access: "view" });
  await guest({ type: "agent", revision: (await guest(read)).revision, access: "view" });
  let saved!: BoardView;
  await assert.doesNotReject(async () => {
    saved = await guest({ type: "save", revision: seen.revision, elements: [box(30)] });
  }, "A permission change must not refuse an open drawing");
  assert.equal(saved.agent, "view", "Saving keeps the agent permission");
  assert.notEqual(saved.drawing, seen.drawing);
  await assert.rejects(
    owner({ type: "save", revision: opened.revision, elements: [box(1)] }),
    /changed/,
  );

  await assert.rejects(guest({ type: "save", revision: seen.revision, elements: [box(45)] }), {
    code: "whiteboardChanged",
    message: /changed/,
  });
  assert.deepEqual((await owner(read)).elements, [box(30)]);

  // A review names the permissions it was made against, even after another save.
  const reviewed = await owner(read);
  const { root } = await laptop.owner.request({ type: "projects" });
  const other = await laptop.owner.request(
    newThread(root, { provider: "claude", draft: "Second" }),
  );
  await ask(to, other);
  const id = reviewed.requests[0]!.id;
  const stale = { id, revision: reviewed.revision };
  await assert.rejects(owner({ type: "grant", ...stale, access: "view" }), {
    code: "whiteboardChanged",
    message: /changed/,
  });
  assert.equal((await owner(read)).requests.find((r) => r.thread === dest)?.access, "edit");
  await owner({ type: "grant", ...stale, access: "off" });
  assert.deepEqual(
    (await owner(read)).requests.map((r) => r.thread),
    [other],
    "Ending access works from a stale review",
  );
  await laptop.owner.request({
    type: "thread",
    threadId: dest,
    action: { type: "selectThread" },
  });
  await assert.rejects(
    guest({ type: "save", revision: saved.revision, elements: [box(2)] }),
    /access/i,
  );
  assert.deepEqual((await owner(read)).elements, [box(30)]);
});

test("a board saved by an earlier version opens, saves and keeps its access", async (t) => {
  const { studio, laptop, owner, guest, link, ask, grant } = await linkedBoard(t);
  await ask(await link());
  await grant("edit");
  await studio.stop();
  await laptop.stop();
  for (const [host, version] of [
    [studio, "0c0e0f7e-6f43-4d2d-9a54-0f6ed8f3a001"],
    [laptop, "0c0e0f7e-6f43-4d2d-9a54-0f6ed8f3a002"],
  ] as const) {
    using db = new DatabaseSync(join(host.profile, "tuki.sqlite3"));
    const { data } = db.prepare("SELECT data FROM whiteboards").get() as { data: string };
    const board = JSON.parse(data);
    board.version = version;
    for (const item of board.content.Local?.grants ?? []) delete item.request.requested;
    db.prepare("UPDATE whiteboards SET data = ?").run(JSON.stringify(board));
  }
  await studio.start();
  await laptop.start();
  let seen!: BoardView;
  await t.waitFor(
    async () => {
      seen = await guest(read);
      assert.equal(seen.state, "shared");
    },
    { timeout: 10000 },
  );
  await owner({ type: "agent", revision: (await owner(read)).revision, access: "view" });
  await guest({ type: "save", revision: seen.revision, elements: [box(60)] });
  assert.deepEqual((await owner(read)).elements, [box(60)]);
});

test("ending a link removes its board access and requests", async (t) => {
  const { studio, laptop, source, dest, owner, guest, link, ask, grant, pending } =
    await linkedBoard(t);
  const first = await link();
  await ask(first);
  await grant("edit");
  const tablet = await startHost(t, "tablet", join(studio.profile, "tablet"));
  const { id, revision } = await link(tablet);
  const joined = tablet.owner.views[0].selected;
  const asked = await tablet.owner.request({
    type: "board",
    threadId: joined,
    action: { type: "join", host: id, revision, thread: source },
  });
  await laptop.manage({ action: "unlink", id: first.id, revision: first.revision });
  assert.deepEqual(
    (await owner(read)).requests.map((r) => r.thread),
    [joined],
    "Ending a link must remove its access and keep another computer's request",
  );
  await tablet.owner.request({
    type: "board",
    threadId: joined,
    action: { type: "leave", revision: asked.revision },
  });
  assert.deepEqual((await owner(read)).requests, [], "Ending a link must remove its access");
  assert.equal((await guest(read)).lost, "unlinked");

  await guest({ type: "leave", revision: (await guest(read)).revision });
  await ask(await link());
  assert.deepEqual(
    (await owner(read)).requests.map((r) => [r.thread, r.access]),
    [[dest, "off"]],
  );
  await t.waitFor(() => assert.equal(pending()?.length, 1));
  const { grants } = await studio.manage({ action: "list" });
  const ended = grants.at(-1)!.id;
  await studio.manage({ action: "revoke", id: ended });
  assert.deepEqual((await owner(read)).requests, []);
  // Every answer names the same reason, or the guest waits for an owner who ended access.
  const reasons = [];
  for (let i = 0; i < 20; i++) reasons.push((await guest(read)).lost);
  assert.deepEqual(new Set(reasons), new Set(["ended"]), "A revoked link is not an outage");
  await t.waitFor(() => assert.deepEqual(pending(), []));

  // A server can stop between ending a link and reaching its boards.
  await studio.stop();
  {
    using db = new DatabaseSync(join(studio.profile, "tuki.sqlite3"), {
      enableForeignKeyConstraints: false,
    });
    const { data } = db.prepare("SELECT data FROM whiteboards").get() as { data: string };
    const board = JSON.parse(data);
    board.content.Local.grants = [
      {
        link: ended,
        request: { id: "old", host: "Laptop", thread: dest, title: "Old", access: "edit" },
      },
    ];
    db.prepare("UPDATE whiteboards SET data = ?").run(JSON.stringify(board));
    // Damaged boards come first. They must not stop the server or keep access on this one.
    board.content.Local.grants[0].request = null;
    const damaged = db.prepare("INSERT INTO whiteboards (rowid, thread, data) VALUES (?, ?, ?)");
    damaged.run(-2, "cut", data.slice(0, 40));
    damaged.run(-1, "changed", JSON.stringify(board));
  }
  await studio.start();
  assert.deepEqual((await owner(read)).requests, []);
  assert.deepEqual((await owner(read)).elements, [box(10)]);
});

test("a guest learns whether to wait, and the owner can stop sharing", async (t) => {
  const { studio, source, owner, guest, link, ask, grant, pending } = await linkedBoard(t);
  const to = await link();
  await ask(to);
  await t.waitFor(() => assert.equal(pending()?.length, 1));
  assert.partialDeepStrictEqual(pending()?.[0], { threadId: source });
  assert.ok(pending()![0]!.requested > 0);
  const impact = () => studio.owner.request({ type: "threadImpact", threadId: source });
  assert.equal((await impact()).boardReaders, 0);
  await grant("edit");
  await t.waitFor(() => assert.deepEqual(pending(), []));
  assert.equal((await impact()).boardReaders, 1);

  const seen = await guest(read);
  await studio.stop();
  const offline = await guest(read);
  assert.deepEqual([offline.state, offline.lost], ["unavailable", "offline"]);
  await assert.rejects(guest({ type: "save", revision: seen.revision, elements: [box(5)] }));
  await studio.start();
  await t.waitFor(async () => assert.equal((await guest(read)).state, "shared"), {
    timeout: 10000,
  });
  // The guest's revision from before the outage still saves.
  const saved = await guest({ type: "save", revision: seen.revision, elements: [box(5)] });

  await owner({ type: "agent", revision: (await owner(read)).revision, access: "view" });
  const stopped = await owner({ type: "stopSharing" });
  assert.deepEqual([stopped.state, stopped.requests, stopped.agent], ["owner", [], "off"]);
  assert.deepEqual((await owner(read)).elements, [box(5)]);
  const ended = await guest(read);
  assert.deepEqual([ended.state, ended.lost], ["unavailable", "ended"]);
  await assert.rejects(
    guest({ type: "save", revision: saved.revision, elements: [box(6)] }),
    /access/i,
  );

  // Archiving must look the same as ended access.
  await guest({ type: "leave", revision: ended.revision });
  await ask(to);
  await t.waitFor(() => assert.equal(pending()?.length, 1));
  await studio.owner.request({
    type: "thread",
    threadId: source,
    action: {
      type: "setArchived",
      archived: true,
      review: (
        await studio.owner.request({
          type: "threadImpact",
          threadId: source,
          archive: true,
        })
      ).review,
    },
  });
  await t.waitFor(() => assert.deepEqual(pending(), []));
  const archived = await guest(read);
  assert.deepEqual(
    { ...archived, revision: "", drawing: "" },
    { ...ended, revision: "", drawing: "" },
  );
});

test("an owner that never answers leaves the rest of the window working", async (t) => {
  const { studio, laptop, guest, link, ask, grant } = await linkedBoard(t);
  await ask(await link());
  await grant("edit");
  await studio.stop();
  // A sleeping computer can accept a connection and then say nothing.
  const sockets = new Set<Socket>();
  const silent = createServer((socket) => void sockets.add(socket.on("error", () => {})));
  silent.listen(Number(new URL(studio.remote).port), "127.0.0.1");
  await once(silent, "listening");
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    silent.close();
  });
  let answered = 0;
  const reads = Array.from({ length: 8 }, async () => {
    const view = await guest(read);
    answered++;
    return view.lost;
  });
  await assert.rejects(guest(read), /Wait for the whiteboard/);
  await laptop.owner.request({ type: "projects" });
  assert.equal(answered, 0, "Another command must not wait for the board");
  assert.deepEqual(new Set(await Promise.all(reads)), new Set(["offline"]));
});

test("a damaged board keeps its guest waiting and never blocks deletion", async (t) => {
  const { studio, source, guest, link, ask, grant } = await linkedBoard(t);
  await ask(await link());
  await grant("view");
  await studio.stop();
  {
    using db = new DatabaseSync(join(studio.profile, "tuki.sqlite3"));
    db.exec("UPDATE whiteboards SET data = substr(data, 1, 40)");
  }
  await studio.start();
  assert.equal((await guest(read)).lost, "offline", "A storage failure does not end access");
  const impact = await studio.owner.request({ type: "threadImpact", threadId: source });
  assert.equal(impact.boardReaders, 0);
  await studio.owner.request({
    type: "thread",
    threadId: source,
    action: { type: "deleteThread", review: impact.review },
  });
  assert.equal((await guest(read)).lost, "ended");
});

test("closing a window does not cancel a save on its way to the owner", async (t) => {
  const { laptop, dest, owner, guest, link, ask, grant } = await linkedBoard(t);
  await ask(await link());
  await grant("edit");
  const { revision } = await guest(read);
  const window = await laptop.openOwner(dest);
  const saving = window
    .request({
      type: "board",
      threadId: dest,
      action: { type: "save", revision, elements: [box(44)] },
    })
    .catch(() => {});
  await window.close();
  await saving;
  await t.waitFor(async () => assert.deepEqual((await owner(read)).elements, [box(44)]), {
    timeout: 10000,
  });
});

test("the delete warning counts the boards of side chats", async (t) => {
  const { studio, laptop, source, guest, link } = await linkedBoard(t);
  const to = await link();
  const impact = async () =>
    (await studio.owner.request({ type: "threadImpact", threadId: source })).boardReaders;
  assert.equal(await impact(), 0);
  const side = await studio.owner.request({
    type: "newSideChat",
    parentId: source,
    draft: "Compare the routes",
    command: null,
  });
  const window = await studio.openOwner(side);
  t.after(() => window.close());
  const board = (action: BoardAction) => window.request({ type: "board", threadId: side, action });
  await board({ type: "publish", elements: [box(1)] });
  await t.waitFor(() => assert.ok(linkedHosts(laptop.owner.views)[to.id]?.threads[side]), {
    timeout: 10000,
  });
  await guest({ type: "join", host: to.id, revision: to.revision, thread: side });
  const { requests, revision } = await board(read);
  await board({ type: "grant", id: requests[0]!.id, revision, access: "view" });
  assert.equal(await impact(), 1, "A side chat is deleted with its thread");
});

test("a refused save names the shape and the reason on both computers", async (t) => {
  const { owner, guest, link, ask, grant } = await linkedBoard(t);
  await ask(await link());
  await grant("edit");
  const label = { ...box(7), type: "text", text: "Harbor route" };
  for (const board of [owner, guest]) {
    const { revision } = await board(read);
    for (const [elements, reason] of [
      [[{ ...label, link: "https://example.org" }], /The text “Harbor route” has a link/],
      [[{ ...box(7), type: "frame" }], /The frame at 7, 20 cannot be shared/],
      [[{ ...label, text: "a".repeat(32769) }], /is too long/],
      [Array.from({ length: 2001 }, (_, i) => ({ ...box(7), id: "s" + i })), /2001 shapes/],
    ] as const)
      await assert.rejects(board({ type: "save", revision, elements: [...elements] }), reason);
  }
  assert.deepEqual((await owner(read)).elements, [box(10)]);
});

test("missing shared board explains how to publish without exposing other boards", async (t) => {
  const { link, ask, owner, guest, laptop, dest } = await linkedBoard(t, false);
  const control = await link();
  await assert.rejects(ask(control), /no shared board/i);
  assert.equal((await guest(read)).state, "private");
  await owner({ type: "publish", elements: [box(10)] });
  assert.equal((await ask(control)).state, "pending");
  // A thread joined to someone else's board cannot share it onwards.
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-guest-"));
  t.after(() => dir.remove());
  const cabin = await startHost(t, "cabin", dir.path);
  const to = await linkHost(cabin, laptop, { action: "inviteControl" });
  await t.waitFor(() => assert.ok(linkedHosts(cabin.owner.views)[to.id]?.threads[dest]), {
    timeout: 10000,
  });
  await assert.rejects(
    cabin.owner.request({
      type: "board",
      threadId: cabin.owner.views[0].selected,
      action: { type: "join", host: to.id, revision: to.revision, thread: dest },
    }),
    /no shared board/i,
  );
});

test("disabled linked hosts name the startup setting", async (t) => {
  const dir = await mkdtempDisposable(join(tmpdir(), "tuki-disabled-"));
  t.after(() => dir.remove());
  const host = await startHost(t, "studio", join(dir.path, "atlas"), { linked: false });
  await assert.rejects(host.manage({ action: "list" }), /TUKI_LINKED_HOSTS=1/);
});
