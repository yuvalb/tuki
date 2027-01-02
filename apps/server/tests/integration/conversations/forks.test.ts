import { startPhoneHost, phoneThreads } from "@tuki/testing/phone-host";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  useServer,
  connect,
  latestChat,
  newThread,
  primary,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

for (const [cursorId, prompt, excerpt] of [
  ["cur-1", "checkpoint", "Saved answer"],
  [null, "checkpoint", "Later answer"],
  ["cur-1", "before checkpoint", "before checkpoint"],
] as const) {
  test(
    "fork preserves its origin across rename and restart, " + prompt + ", cursor=" + cursorId,
    async (t) => {
      const { root } = await primary.request({ type: "projects" });
      const parent = await primary.request(newThread(root, { provider: "claude" }));
      const { act } = thread(primary, parent);
      await act({ type: "submit", text: prompt });
      await t.waitFor(
        () => assert.equal(latestChat(primary, parent)?.cursors?.[0]?.cursorId, "cur-1"),
        { timeout: 15000 },
      );
      await t.waitFor(() => assert.equal(latestChat(primary, parent)?.status, "ready"));
      await act({ type: "forkThread", cursorId });
      await t.waitFor(() => assert.notEqual(primary.views.at(-1)?.selected, parent));
      const id = primary.views.at(-1)!.selected;
      await t.waitFor(() => assert.equal(latestChat(primary, id)?.status, "ready"), {
        timeout: 15000,
      });
      await thread(primary, id).act({
        type: "renameThread",
        expectedTitle: `Fork of ${prompt}`,
        newTitle: "Next steps",
      });
      async function verify() {
        const view = (await connect(id)).views[0];
        assert.deepEqual(view.threads[id]?.forkOrigin, {
          threadId: parent,
          checkpoint: !!cursorId,
          excerpt,
        });
        assert.equal(view.threads[id]?.title, "Next steps");
        assert.ok(view.entries.changed.every(([, entry]) => entry.type === "notice"));
        assert.deepEqual(view.chat.permissions, []);
        assert.equal(view.chat.cursors, undefined);
        assert.equal(view.threads[id]?.usage, undefined);
      }
      await verify();
      const other = await connect(parent);
      assert.equal(other.views[0].threads[id]?.forkOrigin?.excerpt, undefined);
      other.close();
      await restartAfter(0);
      await verify();
      await thread(primary, parent).act({ type: "deleteThread" });
      await restartAfter(0);
      const orphan = (await connect(id)).views[0];
      assert.equal(orphan.threads[parent], undefined);
      assert.deepEqual(orphan.threads[id]?.forkOrigin, {
        threadId: parent,
        checkpoint: !!cursorId,
      });
    },
  );
}

test("following a fork on a phone keeps the source paged and search counts each answer once", async (t) => {
  const { phone, desktop, dir, stop } = await startPhoneHost();
  t.after(stop);
  const parent = crypto.randomUUID();
  await desktop.request({
    type: "importThread",
    data: {
      thread: { id: parent, workspace: dir, provider: "claude", title: "Trail updates" },
      entries: Array.from({ length: 10000 }, (_, position) => ({
        threadId: parent,
        position,
        type: position % 2 ? "agent" : "user",
        text: "Trail " + position,
      })),
      usage: [],
    },
  });
  const source = thread(desktop, parent);
  await source.act({ type: "selectThread" });
  await source.act({ type: "submit", text: "checkpoint" });
  await t.waitFor(
    () => assert.equal(latestChat(desktop, parent)?.cursors?.[0]?.cursorId, "cur-1"),
    { timeout: 15000 },
  );
  await t.waitFor(() => assert.equal(latestChat(desktop, parent)?.status, "ready"));
  await source.act({ type: "forkThread", cursorId: "cur-1" });
  await t.waitFor(() => assert.notEqual(desktop.views.at(-1)?.selected, parent));
  const id = desktop.views.at(-1)!.selected;
  await t.waitFor(() => assert.equal(phoneThreads(phone)[id]?.forkOrigin?.threadId, parent));
  assert.equal(phoneThreads(phone)[id]?.forkOrigin?.excerpt, undefined);
  await thread(phone, id).act({ type: "selectThread" });
  await t.waitFor(() => assert.equal(phoneThreads(phone)[id]?.forkOrigin?.excerpt, "Saved answer"));
  await thread(phone, parent).act({ type: "selectThread" });
  await t.waitFor(() => assert.equal(phone.views.at(-1)?.selected, parent));
  const entries = phone.views.findLast((v) => v.selected === parent && v.entries)?.entries;
  assert.equal(entries?.changed.length, 100);
  assert.equal(phoneThreads(phone)[id]?.forkOrigin?.excerpt, undefined);
  const matches = await desktop.request({
    type: "searchMessages",
    threadId: id,
    root: dir,
    query: "Saved answer",
  });
  assert.deepEqual(
    matches.map((m) => m.threadId),
    [parent],
  );
});
