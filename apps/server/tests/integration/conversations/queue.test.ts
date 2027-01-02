import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { peer } from "@tuki/testing/paths";
import type { ThreadAction } from "@tuki/protocol";
import {
  useServer,
  connect,
  latestChat,
  profileDir,
  restartAfter,
  waitForWorkspaceTools,
  openThread,
  thread,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

async function conversation(t: TestContext, draft = "") {
  const c = await connect();
  t.after(() => c.close());
  const { root } = await c.request({ type: "projects" });
  const id = await openThread(t, c, root, { provider: "claude", draft });
  await waitForWorkspaceTools(t, c, id);
  const shared = thread(c, id);
  if (!draft) {
    await shared.act({ type: "setDraft", draft: "Shared conversation" });
    await shared.act({ type: "setDraft", draft: "" });
  }
  return { ...shared, root };
}

async function snapshot(id: string) {
  // A snapshot must not keep receiving every later test's workspace updates.
  const viewer = await connect(id);
  const view = viewer.views[0];
  await viewer.close();
  return view;
}

async function toolsRevision(threadId: string) {
  const { workspaceTools } = (await snapshot(threadId)).chat;
  assert.ok(workspaceTools);
  return workspaceTools.revision;
}

const image = { mimeType: "image/png", data: "QUJD" };
const waitForAnswer = (t: TestContext, client: RpcClient, answer: string) =>
  t.waitFor(
    () =>
      assert.ok(
        client.views.some((v) =>
          v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === answer),
        ),
      ),
    { timeout: 15000 },
  );

test("resume requires the reviewed queue in order", async (t) => {
  const { act, client, threadId } = await conversation(t);
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(latestChat(client, threadId)?.permissions.length));
  for (const text of ["Check route", "Check route"]) await act({ type: "submit", text });
  await act({ type: "stop" });
  await t.waitFor(() => {
    const chat = latestChat(client, threadId);
    assert.equal(chat?.status, "ready");
    assert.equal(chat.paused, true);
  });
  const viewer = thread(await connect(threadId), threadId);
  t.after(() => viewer.client.close());
  let reviewed = viewer.client.views[0].outbox;
  const [first, second] = reviewed.queue;
  assert.ok(first && second && first.id !== second.id);
  async function change(action: ThreadAction) {
    const revision = reviewed.queueRevision!;
    await act(action);
    const changed = (await snapshot(threadId)).outbox;
    await assert.rejects(
      viewer.act({ type: "resumeQueue", revision }),
      /The queue changed/,
      "Reject resume before releasing a changed queue",
    );
    const after = await snapshot(threadId);
    assert.equal(after.chat.paused, true);
    assert.deepEqual(after.outbox, changed);
    assert.ok(
      !after.entries.changed.some(([, e]) => e.type === "agent" && e.text.startsWith("Received:")),
    );
    reviewed = changed;
  }
  await change({
    type: "moveQueued",
    id: second.id,
    order: [first.id, second.id],
    beforeId: first.id,
  });
  await change({ type: "editQueued", id: first.id, text: "Report route", links: [] });
  await change({
    type: "editQueued",
    id: first.id,
    revision: reviewed.queue[1]!.revision,
    text: "Report route",
    links: ["file:///trail.md"],
  });
  await change({ type: "submit", text: "Check route" });
  await change({ type: "removeQueued", id: second.id });
  await assert.rejects(viewer.actRaw({ type: "resumeQueue" }), /Invalid workspace command/);
  await act({ type: "setDraft", draft: "Keep this draft" });
  const revision = reviewed.queueRevision!;
  await viewer.act({ type: "resumeQueue", revision });
  await waitForAnswer(t, client, "Received: Check route");
  const done = await snapshot(threadId);
  assert.deepEqual(done.outbox.queue, []);
  assert.equal(done.threads[threadId]?.draft, "Keep this draft");
  assert.deepEqual(
    done.entries.changed.flatMap(([, e]) =>
      e.type === "agent" && e.text.startsWith("Received:") ? [e.text] : [],
    ),
    ["Received: Report route", "Received: Check route"],
  );
});

test("two viewers edit and move queued prompts without losing files, approval or draft", async (t) => {
  const { act, client, threadId } = await conversation(t);
  const other = thread(await connect(threadId), threadId);
  t.after(() => other.client.close());
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(client.views.some((v) => v.chat?.permissions.length)));
  const gate = (await snapshot(threadId)).chat.permissions[0];
  assert.ok(gate);
  await act({ type: "submit", text: "later" });
  await act({ type: "attachImages", images: [image] });
  const attachment = (await snapshot(threadId)).outbox.images[0];
  assert.ok(attachment);
  await act({ type: "submit", text: "original", attachmentIds: [attachment.id] });
  await act({ type: "setDraft", draft: "unsent" });
  const [a, b] = (await snapshot(threadId)).outbox.queue;
  assert.ok(a && b);
  const edit: ThreadAction = { type: "editQueued", id: b.id, text: "check payload", links: [] };
  await assert.rejects(act({ ...edit, id: a.id, text: " " }), /Enter a message/);
  await assert.rejects(
    act({ type: "moveQueued", id: b.id, order: [a.id, b.id], beforeId: "gone" }),
    /this queue/,
  );
  await act(edit);
  await assert.rejects(other.act({ ...edit, text: "stale" }), /changed/);
  await assert.rejects(other.act({ type: "removeQueued", id: b.id }), /changed/);
  const updated = (await snapshot(threadId)).outbox.queue[1];
  assert.ok(updated?.revision);
  const move: ThreadAction = {
    type: "moveQueued",
    id: b.id,
    revision: updated.revision,
    order: [a.id, b.id],
    beforeId: a.id,
  };
  await other.act(move);
  await assert.rejects(act(move), /changed/);
  const state = await snapshot(threadId);
  assert.deepEqual(state.outbox.queue, [
    { ...b, text: "check payload", revision: updated.revision },
    a,
  ]);
  assert.deepEqual(state.outbox.queue[0]?.images, [image]);
  assert.equal(state.chat.permissions[0]?.requestId, gate.requestId);
  assert.equal(state.threads[threadId]?.draft, "unsent");
  await act({ type: "respond", requestId: gate.requestId, optionId: "once" });
  await waitForAnswer(t, client, "Received: later");
  const saved = (await snapshot(threadId)).entries.changed
    .map(([, e]) => e)
    .filter((e) => e.type === "agent");
  assert.deepEqual(
    saved.slice(-2).map((e) => e.text),
    ["image/png:QUJD", "Received: later"],
  );
  await assert.rejects(act(edit), /no longer queued/);
});

test("a delayed paste and submit cannot follow a first-turn provider change", async (t) => {
  const draft = "Keep this draft";
  const { act, threadId } = await conversation(t, draft);
  const other = thread(await connect(threadId), threadId);
  t.after(() => other.client.close());
  await other.act({ type: "changeProvider", provider: "codex" });
  await assert.rejects(
    act({
      type: "attachImages",
      expectedProvider: "claude",
      images: [image],
      insertion: { draft, at: 4 },
    }),
    /agent changed/,
  );
  await assert.rejects(
    act({ type: "submit", expectedProvider: "claude", text: draft }),
    /agent changed/,
  );
  const saved = await snapshot(threadId);
  assert.equal(saved.threads[threadId]?.draft, draft);
  assert.deepEqual(saved.outbox.images, []);
  assert.deepEqual(saved.outbox.queue, []);
});

test("inline attachments keep their place across queue edits and reject stale or split offsets", async (t) => {
  const { act, client, threadId } = await conversation(t);
  const other = thread(await connect(threadId), threadId);
  t.after(() => other.client.close());
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(client.views.some((v) => v.chat?.permissions.length)));
  const gate = (await snapshot(threadId)).chat.permissions[0]!;
  const draft = "context test 💡 here";
  const at = draft.indexOf(" here");
  await act({ type: "setDraft", draft });
  const attach: ThreadAction = { type: "attachImages", images: [image], insertion: { draft, at } };
  await assert.rejects(other.act({ ...attach, insertion: { draft, at: at - 1 } }), /draft changed/);
  await act(attach);
  const saved = await snapshot(threadId);
  const id = saved.outbox.images[0]!.id;
  assert.deepEqual(saved.threads[threadId]?.draftFiles, [{ id, at }]);
  await assert.rejects(
    other.act({ type: "setDraft", draft, draftFiles: [{ id, at: at - 1 }] }),
    /Invalid attachment position/,
  );
  const send = { type: "submit" as const, text: draft, attachmentIds: [id] };
  await assert.rejects(other.act(send), /positions changed/);
  await assert.rejects(other.act({ ...send, draftFiles: [{ id, at: 0 }] }), /positions changed/);
  await act({ ...send, draftFiles: [{ id, at }] });
  const queued = (await snapshot(threadId)).outbox.queue[0]!;
  assert.deepEqual(queued.images, [image]);
  assert.deepEqual(queued.fileOffsets, [at], "Queued file must stay at the paste position");
  await other.act({
    type: "editQueued",
    id: queued.id,
    text: "context test one 💡 here",
    links: [],
  });
  const updated = await snapshot(threadId);
  assert.deepEqual(updated.outbox.queue[0]?.fileOffsets, [at + 4]);
  assert.equal(updated.threads[threadId]?.draftFiles, undefined);
  await act({ type: "respond", requestId: gate.requestId, optionId: "once" });
  await waitForAnswer(t, client, "Blocks text,image,text");
});

test("sharing ordered files across threads preserves both drafts and rejects outdated IDs", async (t) => {
  const from = await conversation(t, "source draft");
  const to = await conversation(t, "destination draft");
  await from.act({ type: "attachImages", images: [image, { ...image, data: "REVG" }] });
  await to.act({ type: "attachImages", images: [image] });
  const original = (await snapshot(from.threadId)).outbox.images;
  const ids = original.map((a) => a.id);
  assert.equal(ids.length, 2);
  const send: ThreadAction = {
    type: "sendAttachments",
    targetId: to.threadId,
    targetProvider: "claude",
    attachmentIds: ids,
    text: "check payload",
  };
  await assert.rejects(
    from.act({ ...send, attachmentIds: ids.toReversed() }),
    /Attachments changed/,
  );
  await assert.rejects(from.act({ ...send, targetId: from.threadId }), /another/);
  await assert.rejects(from.act({ ...send, targetId: "gone" }), /thread/i);
  await from.act(send);
  await waitForAnswer(t, to.client, "image/png:QUJD,image/png:REVG");
  const source = await snapshot(from.threadId);
  const destination = await snapshot(to.threadId);
  assert.equal(destination.threads[to.threadId]?.draft, "destination draft");
  assert.equal(source.threads[from.threadId]?.draft, "source draft");
  assert.deepEqual(source.outbox.images, original);
  assert.equal(destination.outbox.images.length, 1);
  await from.act({ ...send, text: null });
  const copied = (await snapshot(to.threadId)).outbox.images;
  assert.deepEqual(
    copied.map((a) => a.data),
    ["QUJD", "QUJD", "REVG"],
  );
  assert.equal(new Set([...ids, ...copied.map((a) => a.id)]).size, 5);
  await to.act({ type: "attachImages", images: Array(5).fill(image) });
  const full = (await snapshot(to.threadId)).outbox;
  await assert.rejects(from.act({ ...send, text: null }), /eight files/);
  assert.deepEqual((await snapshot(to.threadId)).outbox, full);
  assert.deepEqual((await snapshot(from.threadId)).outbox.images, original);
  await from.act({ type: "removeImage", id: ids[0]! });
  await assert.rejects(from.act(send), /Attachments changed/);
});

test("a stored file named like a paste cannot be converted to empty text", async (t) => {
  const { act, threadId } = await conversation(t, "ab");
  const uploadId = crypto.randomUUID();
  const name = "Pasted text.txt";
  await act({ type: "uploadChunk", name, uploadId, offset: 0, size: 3, data: "YWJj" });
  await act({
    type: "attachImages",
    images: [{ name, data: "", mimeType: "text/plain", stored: { id: uploadId, size: 3 } }],
    insertion: { draft: "ab", at: 1 },
  });
  const before = await snapshot(threadId);
  const initial = before.threads[threadId]!;
  const files = initial.draftFiles!;
  await assert.rejects(
    act({
      type: "insertTextFile",
      id: files[0]!.id,
      files,
      revision: initial.draftRevision!,
      generation: initial.draftGeneration!,
    }),
    /plain text/i,
  );
  const after = await snapshot(threadId);
  assert.deepEqual(after.outbox.images, before.outbox.images);
  assert.equal(after.threads[threadId]!.draft, "ab");
});

test("converting pasted text preserves file order and rejects stale or duplicate conversions", async (t) => {
  const { act, threadId } = await conversation(t, "ab");
  const other = thread(await connect(threadId), threadId);
  t.after(() => other.client.close());
  const text = "line 🦜\n";
  const file = {
    name: "Pasted text.txt",
    mimeType: "text/plain",
    data: Buffer.from(text).toString("base64"),
  };
  await act({
    type: "attachImages",
    images: [file, file],
    insertion: { draft: "ab", at: 1 },
  });
  const before = await snapshot(threadId);
  const initial = before.threads[threadId]!;
  const files = initial.draftFiles!;
  const action = {
    type: "insertTextFile",
    id: files[0]!.id,
    files,
    revision: initial.draftRevision!,
    generation: initial.draftGeneration!,
  } as const;
  await other.act({ type: "setDraft", draft: "abc", draftFiles: files });
  await assert.rejects(act(action), /draft changed/i);
  const edited = await snapshot(threadId);
  assert.deepEqual(edited.outbox.images, before.outbox.images);
  const fresh = {
    ...action,
    revision: edited.threads[threadId]!.draftRevision!,
  };
  await act(fresh);
  await assert.rejects(other.act(fresh), /draft changed/i);
  const saved = await snapshot(threadId);
  assert.equal(saved.threads[threadId]!.draft, "a" + text + "bc");
  assert.deepEqual(saved.threads[threadId]!.draftFiles, [
    { id: files[1]!.id, at: 1 + text.length },
  ]);
  assert.deepEqual(saved.outbox.images, before.outbox.images.slice(1));
});

test("a reviewed draft cannot replace newer text, file placement or uploads", async (t) => {
  const current = await conversation(t, "Original");
  const other = thread(await connect(current.threadId), current.threadId);
  t.after(() => other.client.close());
  const review = {
    type: "setDraft" as const,
    draft: "Reuse this",
    reviewed: { provider: "claude", draft: "Original", files: [], attachmentIds: [] },
  };
  await other.act({ type: "setDraft", draft: "Newer" });
  await assert.rejects(current.act(review), /draft changed/i);
  assert.equal((await snapshot(current.threadId)).threads[current.threadId]?.draft, "Newer");
  await other.act({ type: "setDraft", draft: "Original" });
  await other.act({ type: "attachImages", images: [image] });
  await assert.rejects(current.act(review), /draft changed/i);
  const before = await snapshot(current.threadId);
  const attachmentIds = before.outbox.images.map((f) => f.id);
  await assert.rejects(
    current.act({
      ...review,
      reviewed: { ...review.reviewed, attachmentIds, files: [{ id: attachmentIds[0]!, at: 1 }] },
    }),
    /draft changed/i,
  );
  await current.act({ ...review, reviewed: { ...review.reviewed, attachmentIds } });
  const saved = await snapshot(current.threadId);
  assert.equal(saved.threads[current.threadId]?.draft, "Reuse this");
  assert.deepEqual(saved.outbox.images, before.outbox.images);
});

test("a rejected reuse leaves the original text and inline file in a fresh viewer", async (t) => {
  const draft = "Keep this draft";
  const { act, threadId } = await conversation(t, draft);
  await act({ type: "attachImages", images: [image], insertion: { draft, at: 8 } });
  const before = await snapshot(threadId);
  const files = before.threads[threadId]!.draftFiles!;
  const attachmentIds = before.outbox.images.map((file) => file.id);
  using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
  db.exec(
    "CREATE TRIGGER refuse_reuse BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT, 'reuse rejected'); END;",
  );
  try {
    await assert.rejects(
      act({
        type: "setDraft",
        draft: "Short",
        reviewed: { provider: "claude", draft, files, attachmentIds },
      }),
      /could not save/i,
    );
  } finally {
    db.exec("DROP TRIGGER refuse_reuse");
  }
  const after = await snapshot(threadId);
  assert.equal(after.threads[threadId]?.draft, draft);
  assert.deepEqual(after.threads[threadId]?.draftFiles, files);
  assert.deepEqual(after.outbox.images, before.outbox.images);
});

test("sharing delivers inline files in editor order after validating upload order", async (t) => {
  const draft = "Source draft";
  const from = await conversation(t, draft);
  const to = await conversation(t, "Destination");
  await from.act({ type: "attachImages", images: [image], insertion: { draft, at: 5 } });
  await from.act({
    type: "attachImages",
    images: [{ ...image, data: "REVG" }],
    insertion: { draft, at: 0 },
  });
  const before = await snapshot(from.threadId);
  const attachmentIds = before.outbox.images.map((f) => f.id);
  const sourceFiles = before.threads[from.threadId]!.draftFiles!;
  const send = {
    type: "sendAttachments" as const,
    targetId: to.threadId,
    targetProvider: "claude",
    attachmentIds,
    sourceFiles,
    text: "check payload",
  };
  await assert.rejects(
    from.act({ ...send, sourceFiles: sourceFiles.toReversed() }),
    /positions changed/,
  );
  await assert.rejects(
    from.act({ ...send, attachmentIds: attachmentIds.toReversed() }),
    /Attachments changed/,
  );
  await from.act({ ...send, text: null });
  await from.act(send);
  await waitForAnswer(t, to.client, "image/png:REVG,image/png:QUJD");
  const after = await snapshot(to.threadId);
  assert.deepEqual(
    after.outbox.images.map((f) => f.data),
    ["REVG", "QUJD"],
  );
  assert.equal(after.threads[to.threadId]?.draft, "Destination");
  assert.deepEqual((await snapshot(from.threadId)).outbox.images, before.outbox.images);
});

test("renaming one of two matching destinations invalidates reviewed files and task ownership", async (t) => {
  const from = await conversation(t, "Source");
  const to = await conversation(t, "Keep this draft");
  const other = await conversation(t, "Another draft");
  for (const destination of [to, other])
    await destination.act({
      type: "renameThread",
      expectedTitle: "New thread",
      newTitle: "Review",
    });
  await from.act({ type: "attachImages", images: [image] });
  const original = (await snapshot(from.threadId)).outbox;
  await to.act({ type: "renameThread", expectedTitle: "Review", newTitle: "Revised" });
  const scope = { threadId: from.threadId, root: from.root };
  const graph = () => from.client.request({ type: "taskGraph", ...scope });
  const before = await graph();
  for (const text of [null, "Check"]) {
    await assert.rejects(
      from.act({
        type: "sendAttachments",
        targetId: to.threadId,
        targetTitle: "Review",
        targetProvider: "claude",
        attachmentIds: [original.images[0]!.id],
        text,
      }),
      /active thread/,
    );
  }
  const create = (title: string, provider: string, handoffPosition?: number) =>
    from.client.request({
      type: "editWork",
      ...scope,
      ownerId: to.threadId,
      revision: before.revision,
      expectedOwner: { title, provider, handoffPosition },
      edit: { action: "create", title: "Check files" },
    });
  await assert.rejects(create("Review", "claude"), /destination changed/);
  await assert.rejects(create("Revised", "codex"), /destination changed/);
  await assert.rejects(create("Revised", "claude", 1), /destination changed/);
  assert.deepEqual((await graph()).tasks, before.tasks);
  for (const destination of [to, other]) {
    const view = await snapshot(destination.threadId);
    assert.equal(view.outbox.images.length, 0);
    assert.equal(view.outbox.queue.length, 0);
    assert.deepEqual(
      view.entries.changed.filter(([, e]) => e.type === "user"),
      [],
    );
    assert.equal(
      view.threads[destination.threadId]?.draft,
      destination === to ? "Keep this draft" : "Another draft",
    );
  }
  assert.deepEqual((await snapshot(from.threadId)).outbox, original);
  await create("Revised", "claude");
  assert.equal(
    (await graph()).tasks.find((item) => item.title === "Check files")?.parentId,
    to.threadId,
  );
});

test("a file share revision commits once across two viewers, later edits and restart", async (t) => {
  const from = await conversation(t, "Source");
  const to = await conversation(t);
  await from.act({ type: "attachImages", images: [image] });
  const source = (await snapshot(from.threadId)).outbox;
  const other = thread(await connect(from.threadId), from.threadId);
  t.after(() => other.client.close());
  const copy = {
    type: "sendAttachments" as const,
    targetId: to.threadId,
    targetProvider: "claude",
    attachmentIds: [source.images[0]!.id],
    text: null,
    share: { id: crypto.randomUUID(), revision: 1 },
  };
  await assert.rejects(
    from.act({ ...copy, share: { id: "bad", revision: 1 } }),
    /Check the destination/,
  );
  await assert.rejects(
    from.act({ ...copy, share: { ...copy.share, revision: 2 } }),
    /Check the destination/,
  );
  const results = await Promise.allSettled([from.act(copy), other.act(copy)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const saved = await snapshot(to.threadId);
  assert.deepEqual(saved.threads[to.threadId]?.lastShare, copy.share);
  assert.equal(saved.outbox.images.length, 1);
  await to.act({ type: "removeImage", id: saved.outbox.images[0]!.id });
  await to.act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(latestChat(to.client, to.threadId)?.permissions.length));
  await to.act({ type: "submit", text: "Keep this neighbor" });
  const send = { ...copy, text: "Check once", share: { id: crypto.randomUUID(), revision: 2 } };
  await from.act(send);
  await assert.rejects(other.act(send), /Check the destination/);
  await to.act({ type: "setDraft", draft: "Later edit" });
  const queued = await snapshot(to.threadId);
  assert.deepEqual(
    queued.outbox.queue.map((q) => q.text),
    ["Keep this neighbor", "Check once"],
  );
  assert.deepEqual(queued.threads[to.threadId]?.lastShare, send.share);
  await restartAfter(0);
  const reopened = thread(await connect(from.threadId), from.threadId);
  t.after(() => reopened.client.close());
  for (const action of [copy, send, { ...send, text: "Different note" }])
    await assert.rejects(reopened.act(action), /Check the destination/);
  const after = await snapshot(to.threadId);
  assert.deepEqual(after.outbox.queue, queued.outbox.queue);
  assert.deepEqual(after.outbox.images, []);
  assert.deepEqual(after.threads[to.threadId]?.lastShare, send.share);
  assert.equal(after.threads[to.threadId]?.draft, "Later edit");
  assert.deepEqual((await snapshot(from.threadId)).outbox, source);
});

test("a rejected attachment write cannot append a queued send or change a draft", async (t) => {
  const from = await conversation(t, "source");
  const to = await conversation(t);
  await from.act({ type: "attachImages", images: [{ ...image, name: "drawing.png" }] });
  const source = (await snapshot(from.threadId)).outbox;
  const copy = {
    type: "sendAttachments" as const,
    targetId: to.threadId,
    targetProvider: "claude",
    attachmentIds: [source.images[0]!.id],
    share: { id: crypto.randomUUID(), revision: 1 },
  };
  await to.act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(latestChat(to.client, to.threadId)?.permissions.length));
  await to.act({ type: "submit", text: "neighbor" });
  await to.act({ type: "setDraft", draft: "destination" });
  const paste: ThreadAction = {
    type: "attachImages",
    images: [image],
    insertion: { draft: "destination", at: 4 },
  };
  await to.act(paste);
  const before = await snapshot(to.threadId);
  const draftFiles = before.threads[to.threadId]!.draftFiles!;
  assert.equal(typeof before.threads[to.threadId]!.draftGeneration, "number");
  assert.equal(draftFiles.length, 1);
  const gate = before.chat.permissions[0]!;
  const db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
  t.after(() => db.close());
  async function rejectWrites(run: () => Promise<void>) {
    try {
      db.exec(
        "CREATE TRIGGER reject_copy BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'copy rejected'); END;",
      );
      await run();
    } finally {
      db.exec("DROP TRIGGER IF EXISTS reject_copy");
    }
  }
  const rejectedSend = () =>
    assert.rejects(from.act({ ...copy, text: "check payload" }), /copy rejected/);
  await rejectWrites(async () => {
    await rejectedSend();
    assert.deepEqual(
      (await snapshot(to.threadId)).outbox.queue,
      before.outbox.queue,
      "Rejected copy must leave the original queue intact",
    );
    await assert.rejects(from.act({ ...copy, text: null }), /copy rejected/);
    await assert.rejects(to.act({ type: "attachImages", images: [image] }), /copy rejected/);
    await assert.rejects(to.act(paste), /copy rejected/);
    const id = before.outbox.images[0]!.id;
    await assert.rejects(
      to.act({ type: "submit", text: "destination", attachmentIds: [id], draftFiles }),
      /copy rejected/,
    );
    await assert.rejects(to.act({ type: "removeImage", id }), /copy rejected/);
  });
  const after = await snapshot(to.threadId);
  assert.equal(
    after.threads[to.threadId]!.draftGeneration,
    before.threads[to.threadId]!.draftGeneration,
    "A refused queued send must leave the draft generation available for retry",
  );
  assert.deepEqual(after.threads[to.threadId]?.draftFiles, draftFiles);
  assert.equal(after.threads[to.threadId]?.lastShare, null);
  assert.deepEqual(after.outbox, before.outbox);
  assert.deepEqual((await snapshot(from.threadId)).outbox, source);
  assert.equal(after.threads[to.threadId]?.draft, "destination");
  await to.act({ type: "respond", requestId: gate.requestId, optionId: "once" });
  await waitForAnswer(t, to.client, "Received: neighbor");
  await t.waitFor(() => assert.equal(latestChat(to.client, to.threadId)?.status, "ready"));
  const saved = await snapshot(to.threadId);
  assert.deepEqual(
    saved.entries.changed.flatMap(([, e]) => (e.type === "user" ? [e.text] : [])),
    ["approval", "neighbor"],
  );
  assert.deepEqual(saved.outbox.queue, []);

  // Also reject an immediate send. The live agent must not see a copy before storage does.
  await rejectWrites(rejectedSend);
  assert.deepEqual((await snapshot(to.threadId)).entries.changed, saved.entries.changed);
  await from.act({ ...copy, text: "check payload" });
  await waitForAnswer(t, to.client, "image/png:QUJD");
  const delivered = await snapshot(to.threadId);
  assert.equal(
    delivered.entries.changed.filter(([, e]) => e.type === "user" && e.text === "check payload")
      .length,
    1,
  );
});

test("viewer and agent reject stale attachment destinations after a round-trip handoff", async (t) => {
  const from = await conversation(t);
  const to = await conversation(t);
  const agent = await conversation(t);
  await agent.access(true, await toolsRevision(agent.threadId));
  writeFileSync(join(agent.root, "handoff.png"), "ABC");
  const upload = await agent.call(t, "tuki_attachment_prepare_upload", { path: "handoff.png" });
  assert.ok(upload.id);
  const sendTool = (targetHandoffPosition?: number) =>
    agent.call(t, "tuki_thread_send_attachments", {
      threadId: to.threadId,
      targetProvider: "claude",
      targetHandoffPosition,
      attachmentIds: [upload.id],
      message: "check payload",
    });
  await from.act({ type: "attachImages", images: [image] });
  const original = (await snapshot(from.threadId)).outbox.images;
  const send: ThreadAction = {
    type: "sendAttachments",
    targetId: to.threadId,
    targetProvider: "claude",
    attachmentIds: [original[0]!.id],
    text: "share after review",
  };
  await to.act({ type: "submit", text: "initial" });
  await waitForAnswer(t, to.client, "Received: initial");
  const waitReady = (provider: string, handoffPosition?: number) =>
    t.waitFor(
      () => {
        // A fresh snapshot can see the switch before this viewer receives its patch.
        const view = to.client.views.findLast((v) => v.threads?.[to.threadId]);
        const current = view?.threads?.[to.threadId];
        assert.ok(current);
        assert.equal(current.provider, provider);
        assert.equal(current.handoffPosition, handoffPosition);
        assert.ok(latestChat(to.client, to.threadId)?.canHandoff);
      },
      { timeout: 15000 },
    );
  await waitReady("claude");
  await to.act({ type: "handoff", from: "claude", provider: "codex" });
  const switched = (await snapshot(to.threadId)).threads[to.threadId];
  assert.equal(switched?.provider, "codex");
  assert.ok(switched.handoffPosition != null);
  await assert.rejects(
    from.act({ ...send, targetHandoffPosition: switched.handoffPosition }),
    /destination agent changed/,
  );
  await waitReady("codex", switched.handoffPosition);
  await to.client.request({
    type: "thread",
    threadId: to.threadId,
    handoffPosition: switched.handoffPosition,
    action: { type: "handoff", from: "codex", provider: "claude" },
  });
  await assert.rejects(from.act(send), /destination agent changed/);
  await assert.rejects(from.act({ ...send, text: null }), /destination agent changed/);
  // The same provider is back, but a reply written before either handoff is stale.
  await assert.rejects(
    to.client.request({
      type: "thread",
      threadId: to.threadId,
      action: { type: "sendIndependent", expectedProvider: "claude", text: "Earlier reply" },
    }),
    /agent changed/,
  );
  assert.match((await sendTool()).error, /destination agent changed/);
  assert.deepEqual((await snapshot(from.threadId)).outbox.images, original);
  const after = await snapshot(to.threadId);
  assert.equal(after.threads[to.threadId]?.provider, "claude");
  assert.ok(
    !after.entries.changed.some(([, e]) => e.type === "user" && e.text === "Earlier reply"),
  );
  assert.deepEqual(after.outbox.images, []);
  assert.deepEqual(after.outbox.queue, []);
  const info = await agent.call(t, "tuki_thread_read", { threadId: to.threadId });
  assert.ok(info.handoffPosition > switched.handoffPosition);
  assert.equal(info.handoffPosition, after.threads[to.threadId]?.handoffPosition);
  await from.act({ ...send, targetHandoffPosition: info.handoffPosition });
  await t.waitFor(
    () =>
      assert.ok(
        to.client.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text.includes("share after review"),
          ),
        ),
      ),
    { timeout: 15000 },
  );
  await waitReady("claude", info.handoffPosition);
  await agent.client.request({ type: "preferences", changes: { agentMessages: "automatic" } });
  assert.ok((await sendTool(info.handoffPosition)).taskId);
  await waitForAnswer(t, to.client, "image/png:QUJD");
});

test("an agent without audio opens the host copy and both drafts stay intact", async (t) => {
  const from = await conversation(t, "source draft");
  const viewer = await connect();
  t.after(() => viewer.close());
  const provider = "registry-no-audio";
  await viewer.request({
    type: "saveAgent",
    revision: null,
    id: provider,
    agent: {
      name: "Images only",
      version: "1",
      enabled: true,
      command: [process.execPath, peer, "--no-audio"],
    },
  });
  const to = thread(
    viewer,
    await openThread(t, viewer, from.root, { provider, draft: "target draft" }),
  );
  await from.act({ type: "attachImages", images: [{ mimeType: "audio/wav", data: "QUJD" }] });
  const source = (await snapshot(from.threadId)).outbox;
  await from.act({
    type: "sendAttachments",
    targetId: to.threadId,
    targetProvider: provider,
    attachmentIds: [source.images[0]!.id],
    text: "Inspect uploaded file",
  });
  await waitForAnswer(t, to.client, "Opened .wav 3 65 67");
  const destination = await snapshot(to.threadId);
  assert.equal(destination.threads[to.threadId]?.draft, "target draft");
  assert.ok(!JSON.stringify(destination.entries).includes("Attached file:"));
  const original = await snapshot(from.threadId);
  assert.deepEqual(original.outbox, source);
  assert.equal(original.threads[from.threadId]?.draft, "source draft");
});

test("a granted adapter can only manage its own queue and cannot overwrite a newer version", async (t) => {
  const agent = await conversation(t);
  const { act, threadId, client } = agent;
  await agent.access(false, await toolsRevision(threadId));
  assert.match((await agent.call(t, "tuki_queue", { action: "list" })).error, /Workspace tools/);
  await agent.access(true, await toolsRevision(threadId));
  assert.ok((await agent.call(t, "tuki_queue", { action: "list", threadId: "foreign" })).error);
  await act({ type: "submit", text: "manage queue" });
  await t.waitFor(() => assert.ok(client.views.some((v) => v.chat?.permissions.length)));
  const gate = (await snapshot(threadId)).chat.permissions[0];
  assert.ok(gate);
  for (const text of ["first", "second", "last"]) await act({ type: "submit", text });
  await act({ type: "setDraft", draft: "private" });
  const ids = (await snapshot(threadId)).outbox.queue.map((item) => item.id);
  await act({ type: "respond", requestId: gate.requestId, optionId: "once" });
  await waitForAnswer(t, client, "Received: first");
  const state = await snapshot(threadId);
  const answers = state.entries.changed
    .map(([, e]) => e)
    .filter((e) => e.type === "agent")
    .slice(-3)
    .map((e) => e.text);
  assert.ok(answers[0]);
  const result = JSON.parse(answers[0]);
  assert.deepEqual(result.initial.order, ids);
  assert.deepEqual(
    result.initial.queue.map((item: { text: string }) => item.text),
    ["first", "second", "last"],
  );
  assert.ok(!answers[0].includes("private"));
  assert.match(result.stale.error, /changed/);
  assert.match(result.staleOrder.error, /changed/);
  assert.deepEqual(result.promoted.order, [ids[2], ids[0], ids[1]]);
  assert.deepEqual(result.moved.order, [ids[2], ids[1], ids[0]]);
  assert.deepEqual(result.cancelled.order, [ids[2], ids[0]]);
  assert.deepEqual(answers.slice(1), ["Received: updated", "Received: first"]);
  assert.equal(state.threads[threadId]?.draft, "private");
});

test("staged agent uploads are grant-scoped, single-use and delivered through task ownership checks", async (t) => {
  const first = await conversation(t);
  const second = await conversation(t, "unsent");
  const allow = async (agent: Awaited<ReturnType<typeof conversation>>, enabled: boolean) =>
    agent.access(enabled, await toolsRevision(agent.threadId));
  const prepare = () => first.call(t, "tuki_attachment_prepare_upload", { path: "a.png" });
  writeFileSync(join(first.root, "a.png"), "ABC");
  await allow(first, false);
  assert.match((await prepare()).error, /Workspace tools/);
  await allow(first, true);
  writeFileSync(join(first.root, "secret.png"), "blocked");
  writeFileSync(join(first.root, "Phones.sqlite3-wal.png"), "blocked");
  writeFileSync(join(first.root, "bad.bin"), "unsupported");
  writeFileSync(join(first.root, "large.png"), Buffer.alloc(2 * 1024 * 1024 + 1));
  for (const path of [
    "../a.png",
    "secret.png",
    "Phones.sqlite3-wal.png",
    "large.png",
    "bad.bin",
    "running.json",
    "tuki.sqlite3",
  ]) {
    assert.ok((await first.call(t, "tuki_attachment_prepare_upload", { path })).error);
  }
  const staged = await prepare();
  assert.ok(staged.id);
  assert.equal(staged.data, undefined);
  assert.equal(staged.mimeType, "image/png");
  writeFileSync(join(first.root, "a.png"), "DEF");
  const another = await prepare();
  assert.notEqual(another.id, staged.id);
  await allow(second, true);
  const discard = { id: staged.id };
  assert.ok((await second.call(t, "tuki_attachment_discard", discard)).error);
  assert.match(
    (
      await second.call(t, "tuki_thread_send_attachments", {
        threadId: first.threadId,
        targetProvider: "claude",
        message: "stolen",
        attachmentIds: [staged.id],
      })
    ).error,
    /expired upload/,
  );
  await second.act({ type: "setDraft", draft: "unsent" });
  const send = (attachmentIds = [another.id, staged.id]) =>
    first.call(t, "tuki_thread_send_attachments", {
      threadId: second.threadId,
      targetProvider: "claude",
      attachmentIds,
      message: "check payload",
    });
  assert.match((await send()).error, /permissions/);
  assert.equal((await snapshot(second.threadId)).outbox.queue.length, 0);
  await allow(second, false);
  assert.match((await send()).error, /permissions/);
  await second.act({ type: "setBrowserAccess", enabled: false });
  assert.match((await send([staged.id, staged.id])).error, /Invalid arguments/);
  assert.match((await send([staged.id, "missing"])).error, /expired upload/);
  await first.client.request({
    type: "preferences",
    changes: { agentMessages: "off" },
  });
  assert.match((await send()).error, /messages are off/i);
  await first.client.request({
    type: "preferences",
    changes: { agentMessages: "onRequest" },
  });
  const pending = send();
  const review = () => first.client.views.findLast((v) => v.chat)?.chat?.agentMessageRequest;
  await t.waitFor(() => assert.ok(review()));
  assert.deepEqual(review()!.attachments, ["a.png (image/png)", "a.png (image/png)"]);
  assert.equal((await snapshot(second.threadId)).outbox.queue.length, 0);
  await first.client.request({
    type: "answerAgentMessage",
    threadId: first.threadId,
    requestId: review()!.requestId,
    approve: true,
  });
  const result = await pending;
  assert.ok(result.taskId);
  await waitForAnswer(t, second.client, "image/png:REVG,image/png:QUJD");
  assert.equal((await snapshot(second.threadId)).threads[second.threadId]?.draft, "unsent");
  assert.ok((await send()).error);
  const next = await prepare();
  await allow(first, false);
  await allow(first, true);
  assert.ok((await first.call(t, "tuki_attachment_discard", { id: next.id })).error);
  const more = await prepare();
  assert.equal(
    (await first.call(t, "tuki_attachment_discard", { id: more.id })).discarded,
    more.id,
  );
  assert.ok((await first.call(t, "tuki_attachment_discard", { id: more.id })).error);
});

test("one draft generation survives concurrent sends and identical retyping", async (t) => {
  const text = "Check the orchard";
  const first = await conversation(t, text);
  const id = first.threadId;
  const other = await connect(id);
  t.after(() => other.close());
  const generation = other.views[0].threads[id]?.draftGeneration;
  assert.equal(typeof generation, "number");
  const send = { type: "submit", text, draftGeneration: generation } as const;
  const results = await Promise.allSettled([first.act(send), thread(other, id).act(send)]);
  assert.equal(
    results.filter((r) => r.status === "fulfilled").length,
    1,
    "Consume the shared draft once",
  );
  await waitForAnswer(t, first.client, "Received: " + text);
  await assert.rejects(
    thread(other, id).act({ type: "setDraft", draft: text, draftGeneration: generation }),
    /consumed/,
  );
  assert.equal((await snapshot(id)).threads[id]?.draft, "");
  await first.act({ type: "setDraft", draft: text });
  const retyped = (await snapshot(id)).threads[id]!;
  assert.notEqual(retyped.draftGeneration, generation);
  await assert.rejects(
    thread(other, id).act(send),
    /already sent/,
    "Reject a consumed generation even when the text matches",
  );
  assert.equal((await snapshot(id)).threads[id]?.draft, text);
  await first.act({ ...send, draftGeneration: retyped.draftGeneration });
  await t.waitFor(
    () =>
      assert.equal(
        first.client.views
          .flatMap((v) => v.entries?.changed ?? [])
          .filter(([, e]) => e.type === "agent" && e.text === "Received: " + text).length,
        2,
      ),
    { timeout: 15000 },
  );
});
