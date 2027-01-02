import type { ThreadAction } from "@tuki/protocol";
import type { View } from "@tuki/testing/workspace-rpc";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  useServer,
  setupTarget,
  connect,
  latestChat,
  openThread,
  primary,
} from "@tuki/testing/workspace-rpc";

useServer();

test("handoff keeps a single transcript, isolates sessions and rejects stale viewers", async (t) => {
  const threadId = primary.views[0].selected;
  const other = await connect(threadId);
  const act = (action: ThreadAction, handoffPosition?: number, client = primary) =>
    client.request({ type: "thread", threadId, handoffPosition, action });
  const snapshot = async () => (await connect(threadId)).views[0];
  const wait = async (predicate: (v: View) => unknown) => {
    await t.waitFor(() => assert.ok(primary.views.some(predicate), String(predicate)), {
      timeout: 15000,
    });
    return primary.views.find(predicate)!;
  };
  const send = (text: string, position?: number) => act({ type: "submit", text }, position);
  const handoff = { type: "handoff" as const, from: "claude", provider: "codex" };
  await act({
    type: "setSetup",
    target: await setupTarget(threadId),
    setup: { instructions: "private setup", replace: true, directories: [] },
  });
  await send("approval");
  const waiting = await wait((v) => v.chat?.permissions.length);
  assert.ok(waiting.chat?.permissions[0]);
  const requestId = waiting.chat.permissions[0].requestId;
  await assert.rejects(act(handoff), /finish|pending/i);
  await act({ type: "respond", requestId, optionId: "once" });
  const initial = await wait((v) => v.chat?.canHandoff && v.chat.workspaceTools);
  assert.ok(initial.chat?.workspaceTools);
  const grant = {
    type: "setWorkspaceTools" as const,
    threadId,
    revision: initial.chat.workspaceTools.revision,
    enabled: true,
  };
  await primary.request(grant);
  const allowed = await wait((v) => v.chat?.workspaceTools?.enabled);
  assert.ok(allowed.chat?.workspaceTools);
  grant.revision = allowed.chat.workspaceTools.revision;
  await act({ type: "setBrowserAccess", enabled: true });
  await act({ type: "setDraft", draft: "review it" });
  const images = [{ mimeType: "image/png", data: "AQ==" }];
  await act({ type: "attachImages", images });
  const attached = (await snapshot()).outbox.images;
  assert.ok(attached[0] && images[0]);
  assert.equal(attached[0].data, images[0].data);
  await assert.rejects(act({ ...handoff, provider: "registry-missing" }), /enable/i);
  await act(handoff);
  await assert.rejects(act(handoff, undefined, other), /changed/i);
  await assert.rejects(
    other.request({
      type: "newSideChat",
      parentId: threadId,
      draft: "private",
      command: "/side private",
    }),
    /changed/i,
  );
  await assert.rejects(act({ type: "submit", text: "stale" }, undefined, other), /changed/i);
  const switched = await wait((v) => v.threads?.[threadId]?.provider === "codex");
  const position = switched.threads?.[threadId]?.handoffPosition;
  assert.equal(position, 2);
  await wait((v) => v.threads?.[threadId]?.sessionId === "root");
  const ready = await snapshot();
  assert.equal(ready.selected, threadId);
  assert.ok(ready.threads[threadId]);
  assert.equal(ready.threads[threadId].draft, "review it");
  assert.ok(!ready.threads[threadId].setup);
  assert.ok(!ready.chat.browserAccess);
  assert.deepEqual(ready.outbox.images, attached);
  assert.equal(ready.entries.length, 3);
  const marker = ready.entries.changed[2]?.[1];
  assert.ok(marker?.type === "handoff");
  assert.equal(marker.from, "claude");
  await act({ type: "removeImage", id: attached[0].id }, position);
  await send("/review review it", position);
  await wait((v) =>
    v.entries?.changed.some(([, e]) => e.type === "agent" && e.text.includes("review it")),
  );
  const first = (await snapshot()).entries.changed.map(([, e]) => e);
  assert.ok(first[3]?.type === "user" && first[4]?.type === "agent");
  assert.equal(first[3].text, "/review review it");
  assert.match(first[4].text, /approval[\s\S]*Permission: once[\s\S]*skill=review\nreview it/);
  assert.doesNotMatch(first[4].text, /private setup|stale/);
  await send("second", position);
  await wait((v) =>
    v.entries?.changed.some(([, e]) => "text" in e && e.text === "Received: second"),
  );
  // The reply text can arrive before its turn ends.
  await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.canHandoff), {
    timeout: 15000,
  });
  await act({ type: "handoff", from: "codex", provider: "claude" }, position);
  await wait((v) => v.threads?.[threadId]?.handoffPosition === 7);
  await assert.rejects(act(handoff, undefined, other), /changed/i);
  await send("back again", 7);
  await wait((v) =>
    v.entries?.changed.some(([, e]) => e.type === "agent" && e.text.includes("back again")),
  );
  const last = await snapshot();
  assert.equal(last.entries.length, 10);
  assert.equal(last.chat.workspaceTools?.enabled, false);
  await assert.rejects(other.request(grant), /changed|unavailable/);
  const answer = last.entries.changed[9]?.[1];
  assert.ok(answer?.type === "agent");
  assert.match(answer.text, /approval[\s\S]*Received: second[\s\S]*back again/);
  assert.deepEqual(
    last.entries.changed.slice(0, 5).map(([, e]) => e),
    first,
  );
  await send("read handoff", 7);
  await wait((v) =>
    v.entries?.changed.some(([, e]) => "text" in e && e.text === "Historical text: approval"),
  );
});

test("a rejected attachment keeps history available without replaying the rejected request", async (t) => {
  const { root } = await primary.request({ type: "projects" });
  const threadId = await openThread(t, primary, root, { provider: "claude" });
  const act = (action: ThreadAction, handoffPosition?: number) =>
    primary.request({ type: "thread", threadId, action, handoffPosition });
  const wait = (predicate: (v: View) => unknown) =>
    t.waitFor(() => assert.ok(primary.views.some((v) => v.selected === threadId && predicate(v))), {
      timeout: 15000,
    });
  await act({ type: "submit", text: "source question" });
  await wait((v) => v.chat?.canHandoff);
  await act({ type: "handoff", from: "claude", provider: "codex" });
  // Legacy inline documents still require embedded context. Images can fall back to a path.
  await act({ type: "attachImages", images: [{ mimeType: "text/plain", data: "bm90ZQ==" }] }, 2);
  const [file] = (await connect(threadId)).views[0].outbox.images;
  assert.ok(file);
  await act(
    {
      type: "submit",
      text: "do not replay",
      attachmentIds: [file.id],
    },
    2,
  );
  await wait((v) =>
    v.entries?.changed.some(([, e]) => "text" in e && e.text?.includes("unsupported attachment")),
  );
  await act({ type: "submit", text: "plain text" }, 2);
  await wait((v) =>
    v.entries?.changed.some(([, e]) => e.type === "agent" && e.text.includes("plain text")),
  );
  const last = (await connect(threadId)).views[0].entries.changed.at(-1)?.[1];
  assert.ok(last?.type === "agent");
  assert.match(last.text, /source question[\s\S]*plain text/);
  assert.doesNotMatch(last.text, /do not replay/);
});
