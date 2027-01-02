import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  useServer,
  connect,
  newThread,
  primary,
  profileDir,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

test("stashed text survives restart and stale viewers cannot lose a draft or another stash", async (t) => {
  const id = primary.views[0].selected;
  const { act } = thread(primary, id);
  const other = thread(await connect(id), id);
  await assert.rejects(act({ type: "stashPrompt", draft: "" }), /32 KB/);
  const oversized = "é".repeat(16001);
  await act({ type: "setDraft", draft: oversized });
  await assert.rejects(act({ type: "stashPrompt", draft: oversized }), /32 KB/);
  assert.equal((await connect(id)).views[0].threads[id]?.draft, oversized);
  const draft = "Review **the patch**";
  await act({ type: "attachImages", images: [{ mimeType: "text/plain", data: "YWJj" }] });
  await Promise.all([act({ type: "setDraft", draft }), act({ type: "stashPrompt", draft })]);
  await t.waitFor(() =>
    assert.ok(primary.views.slice(1).some((v) => v.threads?.[id]?.draft === "")),
  );
  const first = (await connect(id)).views[0];
  assert.equal(first.outbox.images[0]?.data, "YWJj");
  const entry = first.outbox.stash?.[0];
  assert.ok(entry);
  assert.equal(entry.text, draft);
  assert.equal(first.entries.length, 0);
  assert.ok(!JSON.stringify(first.threads).includes("the patch"));
  await act({ type: "setDraft", draft: "keep" });
  await assert.rejects(other.act({ type: "stashPrompt", draft }), /changed/);
  await assert.rejects(
    other.act({ type: "restoreStashedPrompt", draft: "", id: entry.id }),
    /changed/,
  );
  assert.equal((await connect(id)).views[0].threads[id]?.draft, "keep");
  await act({ type: "stashPrompt", draft: "keep" });
  await restartAfter(Date.now());
  const fresh = await connect(id);
  const { act: edit } = thread(fresh, id);
  const [second, old] = fresh.views[0].outbox.stash ?? [];
  assert.ok(second && old);
  assert.deepEqual(old, entry);
  assert.notEqual(second.id, entry.id);
  const stale = thread(await connect(id), id);
  await edit({ type: "deleteStashedPrompt", id: old.id });
  await assert.rejects(stale.act({ type: "deleteStashedPrompt", id: old.id }), /no longer/);
  await assert.rejects(
    stale.act({ type: "restoreStashedPrompt", id: old.id, draft: "" }),
    /no longer/,
  );
  await edit({ type: "setDraft", draft: "before" });
  await edit({ type: "restoreStashedPrompt", draft: "before", id: second.id });
  const result = (await connect(id)).views[0];
  assert.equal(result.threads[id]?.draft, "before\n\nkeep");
  assert.deepEqual(result.outbox.stash, [second]);
  assert.deepEqual(result.outbox.images, first.outbox.images);
  assert.deepEqual(result.outbox.queue, []);
  const { root } = await fresh.request({ type: "projects" });
  await fresh.request(newThread(root, { provider: "claude" }));
  await assert.rejects(edit({ type: "deleteStashedPrompt", id: second.id }), /Select this thread/);
});

test("Stash detaches inline files in reading order before loose uploads and rolls back a refused save", async () => {
  const draft = "First: . Second: .";
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request(newThread(root, { provider: "claude", draft }));
  const { act } = thread(primary, id);
  const file = (data: string) => ({
    mimeType: "image/png",
    name: "same.png",
    data,
  });
  await act({ type: "attachImages", images: [file("Qw=="), file("RA==")] });
  await act({
    type: "attachImages",
    images: [file("Qg==")],
    insertion: { draft, at: 17 },
  });
  await act({
    type: "attachImages",
    images: [file("QQ==")],
    insertion: { draft, at: 7 },
  });
  const viewer = await connect(id);
  const before = viewer.views[0];
  const [c, d, b, a] = before.outbox.images;
  assert.ok(a && b && c && d);
  const stale = thread(viewer, id);
  const stash = { type: "stashPrompt", draft } as const;
  using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
  db.exec(
    "CREATE TRIGGER reject_stash BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'stash rejected'); END;",
  );
  try {
    await assert.rejects(act(stash), /stash rejected/);
  } finally {
    db.exec("DROP TRIGGER reject_stash");
  }
  const rejected = (await connect(id)).views[0];
  assert.equal(rejected.threads[id]?.draft, draft);
  assert.equal(rejected.threads[id]?.draftRevision, before.threads[id]?.draftRevision);
  assert.deepEqual(rejected.threads[id]?.draftFiles, [
    { id: a.id, at: 7 },
    { id: b.id, at: 17 },
  ]);
  assert.deepEqual(rejected.outbox, before.outbox);

  await act(stash);
  const saved = (await connect(id)).views[0];
  assert.deepEqual(
    saved.outbox.images,
    [a, b, c, d],
    "Keep reading order when Stash clears file positions",
  );
  await assert.rejects(stale.act(stash), /changed/);
  await assert.rejects(
    stale.act({
      type: "submit",
      text: draft,
      attachmentIds: before.outbox.images.map((image) => image.id),
    }),
    /Attachments changed/,
  );
  assert.equal(saved.threads[id]?.draft, "");
  assert.equal(saved.threads[id]?.draftFiles, undefined);
  const entry = saved.outbox.stash?.[0];
  assert.ok(entry);
  assert.deepEqual(saved.outbox.stash, [{ id: entry.id, text: draft }]);
  await act({ type: "setDraft", draft: "New text" });
  await restartAfter(0);
  const reopened = await connect(id);
  assert.deepEqual(reopened.views[0].outbox.images, [a, b, c, d]);
  await thread(reopened, id).act({
    type: "restoreStashedPrompt",
    draft: "New text",
    id: entry.id,
  });
  const restored = (await connect(id)).views[0];
  assert.equal(restored.threads[id]?.draft, "New text\n\n" + draft);
  assert.equal(restored.threads[id]?.draftFiles, undefined);
  assert.deepEqual(restored.outbox.images, [a, b, c, d]);
  assert.deepEqual(restored.outbox.stash, [entry]);
  assert.deepEqual(restored.outbox.queue, []);
  assert.equal(restored.entries.length, 0);
});
