import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThreadAction } from "@tuki/protocol";
import {
  useServer,
  connect,
  openThread,
  primary,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

test("a prepared session accepts the submitted prompt once across viewers", async (t) => {
  const { root } = await primary.request({ type: "projects" });
  const original = primary.views[0].selected;
  const other = await connect(original);
  const threadId = await openThread(t, primary, root, {
    provider: "claude",
    draft: "private draft",
  });
  const act = (client: RpcClient, action: ThreadAction) =>
    client.request({ type: "thread", threadId, action });
  await t.waitFor(() =>
    assert.ok(primary.views.some((v) => v.selected === threadId && v.chat?.preparing)),
  );
  await act(other, { type: "connect" });
  await act(primary, { type: "submit", text: "final text" });
  await assert.rejects(act(other, { type: "changeProvider", provider: "codex" }), /new thread/);
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: final text",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  assert.ok(other.views.every((v) => v.selected === original));
  const snapshot = (await connect(threadId)).views[0];
  assert.ok(snapshot.threads[threadId]);
  assert.equal(snapshot.threads[threadId].sessionId, "test-session");
  assert.equal(snapshot.threads[threadId].draft, "");
  assert.deepEqual(snapshot.outbox.queue, []);
  assert.deepEqual(
    snapshot.entries.changed.map(([, e]) => [e.threadId, e.type, "text" in e ? e.text : undefined]),
    [
      [threadId, "user", "final text"],
      [threadId, "agent", "Received: final text"],
    ],
  );
});
