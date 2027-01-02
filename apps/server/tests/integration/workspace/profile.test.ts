import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startPhoneHost } from "@tuki/testing/phone-host";
import {
  useServer,
  connect,
  openThread,
  primary,
  requiredChat,
  thread,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

async function waitForAnswer(t: TestContext, client: RpcClient, start: number, text: string) {
  await t.waitFor(
    () => {
      const id = client.views.at(-1)!.selected;
      assert.equal(requiredChat(client, id).status, "ready");
      assert.ok(
        client.views
          .slice(start)
          .some((v) =>
            v.entries?.changed.some(([, entry]) => entry.type === "agent" && entry.text === text),
          ),
      );
    },
    { timeout: 15000, interval: 10 },
  );
}

test("desktop, web and a paired phone share timing for selected and watched threads", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const threadId = desktop.views[0].selected;
  const web = await connect(threadId, true);
  t.after(() => web.close());
  const page = { type: "loadProfile", threadId, limit: 50 } as const;
  const setProfiler = (enabled: boolean) =>
    desktop.request({ type: "preferences", changes: { labThreadProfiler: enabled } });
  const disabled = /Turn on Thread profiler in Settings/;
  await assert.rejects(phone.request(page), disabled);
  await setProfiler(true);
  const empty = await phone.request(page);
  assert.equal(empty.threadId, threadId);
  assert.deepEqual(empty.turns, []);
  assert.equal(empty.more, false);
  const { act } = thread(desktop, threadId);
  await act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.equal(requiredChat(phone, threadId).permissions.length, 1), {
    timeout: 15000,
  });
  const { requestId } = requiredChat(phone, threadId).permissions[0]!;
  await act({ type: "submit", text: "queued" });
  await t.waitFor(() => assert.ok(web.views.some((v) => v.outbox?.queue[0]?.text === "queued")));
  const during = await phone.request(page);
  assert.deepEqual(
    during.turns.map((turn) => [turn.prompt, turn.active]),
    [["approval", true]],
  );
  assert.equal(during.revision, 0);
  const beforeLive = await web.request({ ...page, beforeTurn: during.turns[0]!.id });
  assert.deepEqual(beforeLive.turns, []);
  assert.equal(beforeLive.more, false);
  assert.ok(beforeLive.totals.waitedMs >= during.totals.waitedMs);
  const detail = await phone.request({ ...page, turn: during.turns[0]!.id });
  assert.equal(detail.turns[0]?.spans?.at(-1)?.category, "approval");
  await setProfiler(false);
  await assert.rejects(phone.request({ ...page, turn: during.turns[0]!.id }), disabled);
  await assert.rejects(web.request({ ...page, limit: 0 }), disabled);
  // Deliberately hold approval so both clocks advance before dispatch.
  await delay(80);
  const before = web.views.length;
  await thread(phone, threadId).act({ type: "respond", requestId, optionId: "once" });
  await waitForAnswer(t, web, before, "Received: queued");
  await assert.rejects(desktop.request(page), disabled);
  await setProfiler(true);
  await delay(80);
  const after = web.views.length;
  const preview = "a".repeat(79) + "🪶";
  const message = preview + " omit this\nprivate notes";
  await act({ type: "submit", text: message });
  await waitForAnswer(t, web, after, "Received: " + message);
  const profile = await web.request(page);
  assert.deepEqual(
    profile.turns.map((turn) => turn.prompt),
    [preview, "queued", "approval"],
  );
  assert.equal(profile.revision, 3);
  const [follow, queued, approved] = profile.turns;
  assert.ok(follow && queued && approved);
  assert.equal(approved.id, during.turns[0]?.id);
  assert.equal(approved.active, false);
  assert.ok(profile.totals.waitedMs >= 50);
  assert.ok(queued.queuedMs >= 50);
  assert.equal(queued.betweenMs, 0);
  assert.ok(follow.betweenMs >= 50);
  assert.equal(
    follow.betweenMs,
    follow.started - follow.queuedMs - queued.started - queued.durationMs,
  );
  assert.equal(approved.betweenMs, 0);
  assert.equal(profile.totals.betweenMs, follow.betweenMs + queued.betweenMs);
  assert.equal(
    profile.totals.workedMs + profile.totals.waitedMs,
    approved.durationMs + queued.durationMs + follow.durationMs,
  );
  assert.deepEqual(await phone.request(page), profile);
  const summary = await desktop.request({ ...page, limit: 0 });
  assert.deepEqual(summary.turns, []);
  assert.equal(summary.more, true);
  assert.deepEqual(summary.totals, profile.totals);
  const { root } = await web.request({ type: "projects" });
  const other = await openThread(t, web, root, { provider: "claude" });
  await assert.rejects(web.request(page), /Select this conversation/);
  await assert.rejects(
    phone.request({ ...page, threadId: other }),
    /unavailable on a paired phone/,
  );
  await assert.rejects(
    web.request({ ...page, threadId: other, turn: approved.id }),
    /Unknown activity turn/,
  );
  assert.deepEqual((await web.request({ ...page, threadId: other })).turns, []);
  await web.request({ type: "watchThread", threadId });
  assert.deepEqual(await web.request(page), profile);
  await web.request({ type: "watchThread", threadId: null });
  await assert.rejects(web.request({ ...page, turn: approved.id }), /Select this conversation/);
  assert.deepEqual(await desktop.request(page), profile);

  await setProfiler(false);
  const start = desktop.views.length;
  await act({ type: "submit", text: "inspect tool output" });
  await waitForAnswer(t, desktop, start, "Two files found.");
  await setProfiler(true);
  const recent = await phone.request(page);
  assert.ok(!("toolTitles" in recent));
  const expand = { ...page, turn: recent.turns[0]!.id };
  const expanded = await phone.request(expand);
  const tool = expanded.turns[0]!.spans?.find((span) => span.category === "other");
  assert.ok(tool?.entry != null);
  assert.deepEqual(expanded.toolTitles, { [tool.entry]: "Inspect files" });
  assert.doesNotMatch(JSON.stringify(expanded), /notes\.txt|README\.md/);
  assert.deepEqual(await desktop.request(expand), expanded);
  await assert.rejects(web.request(expand), /Select this conversation/);
  await web.request({ type: "watchThread", threadId });
  assert.deepEqual(await web.request(expand), expanded);
  assert.ok(!("toolTitles" in (await web.request({ ...page, turn: approved.id }))));
  await setProfiler(false);
  await assert.rejects(web.request(expand), disabled);
  for (const viewer of [desktop, phone, web]) {
    assert.doesNotMatch(
      JSON.stringify(viewer.views),
      /"queuedAt"|"workedMs"|"toolMs"|"spans"|"toolTitles"/,
    );
  }
});

test("the timeline sends at most 50 turns and expands only the requested turn", async (t) => {
  const { root } = await primary.request({ type: "projects" });
  const threadId = await openThread(t, primary, root, { provider: "claude" });
  const { act } = thread(primary, threadId);
  await primary.request({ type: "preferences", changes: { labThreadProfiler: true } });
  const prompts = Array.from({ length: 51 }, (_, index) => "Check item " + index);
  const start = performance.now();
  for (const text of prompts) {
    const before = primary.views.length;
    await act({ type: "submit", text });
    await waitForAnswer(t, primary, before, "Received: " + text);
  }
  const elapsed = Math.round(performance.now() - start);
  const snapshot = (await connect(threadId)).views[0];
  assert.doesNotMatch(JSON.stringify(snapshot), /"workedMs"|"toolMs"|"spans"/);
  t.diagnostic(
    "51 scripted turns in " +
      elapsed +
      " ms, snapshot " +
      Buffer.byteLength(JSON.stringify(snapshot)) +
      " bytes",
  );
  const command = { type: "loadProfile", threadId, limit: 50 } as const;
  const sent = performance.now();
  const page = await primary.request(command);
  const latency = (performance.now() - sent).toFixed(1);
  const bytes = Buffer.byteLength(JSON.stringify(page));
  t.diagnostic("50 turn summaries in " + latency + " ms, " + bytes + " bytes");
  assert.ok(bytes < 50_000);
  assert.deepEqual(await primary.request({ ...command, limit: 500 }), page);
  await assert.rejects(
    primary.request({ ...command, beforeTurn: "missing" }),
    /Unknown activity turn/,
  );
  assert.deepEqual(
    page.turns.map((turn) => turn.prompt),
    prompts.toReversed().slice(0, 50),
  );
  assert.equal(page.more, true);
  assert.equal(new Set(page.turns.map((turn) => turn.id)).size, 50);
  assert.ok(page.turns.every((turn) => !("spans" in turn)));
  const older = await primary.request({ ...command, beforeTurn: page.turns.at(-1)!.id });
  assert.deepEqual(
    older.turns.map((turn) => turn.prompt),
    [prompts[0]],
  );
  assert.equal(older.more, false);
  assert.deepEqual(older.totals, page.totals);
  const target = older.turns[0]!;
  await assert.rejects(
    primary.request({ ...command, turn: target.id, beforeTurn: target.id }),
    /Choose a page or a single turn/,
  );
  const detail = await primary.request({ ...command, turn: target.id, limit: 1 });
  assert.equal(detail.turns.length, 1);
  const { spans, ...summary } = detail.turns[0]!;
  assert.deepEqual(summary, target);
  assert.ok(spans?.length);
  assert.deepEqual(detail.totals, page.totals);
});
