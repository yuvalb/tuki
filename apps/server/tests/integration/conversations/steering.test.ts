import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { exchange, freePort } from "@tuki/testing/phone-host";
import {
  connect,
  connectViewer,
  latestChat,
  openThread,
  primary,
  profileDir,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

const requests = () => {
  const path = join(profileDir(), "steering.jsonl");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
};
const setup = { codexScript: "steering.ts", codexFlag: "--v1" };
async function open(t: TestContext, codexFlag = "--v1", remotePort?: number) {
  await restartAfter(0, { ...setup, codexFlag, remotePort });
  const { root } = await primary.request({ type: "projects" });
  const id = await openThread(t, primary, root, { provider: "codex" });
  const client = thread(primary, id);
  const count = requests().length;
  await client.act({ type: "submit", text: "Review tests" });
  await t.waitFor(
    () => {
      assert.equal(requests()[count]?.method, "session/prompt");
      assert.equal(latestChat(primary, id)?.status, "working");
    },
    { timeout: 15000 },
  );
  return client;
}

async function stop(t: TestContext, id: string, viewer = primary) {
  const before = requests().length;
  await thread(viewer, id).act({ type: "stop" });
  // Stop can return before the adapter writes to the log shared across restarts.
  await t.waitFor(() => {
    assert.equal(latestChat(viewer, id)?.status, "ready");
    assert.deepEqual(
      requests()
        .slice(before)
        .map((r) => r.method),
      ["session/cancel"],
    );
  });
}

test("a draft can steer from the second watched chat only while it is displayed", async (t) => {
  const { act, threadId } = await open(t);
  const first = await primary.request({
    type: "newSideChat",
    parentId: threadId,
    draft: "Keep this draft",
    command: null,
  });
  const text = "Inspect the second chat";
  await act({ type: "setDraft", draft: text });
  const viewer = await connect(primary.views[0].selected);
  const watch = (otherThreadId?: string) =>
    viewer.request({ type: "watchThread", threadId: first, otherThreadId });
  await watch(threadId);
  const turn = () => viewer.views.findLast((v) => v.otherSide?.chat)?.otherSide?.chat?.steeringTurn;
  await t.waitFor(() => assert.ok(turn()));
  const submit = {
    type: "submit",
    text,
    steerTurn: turn()!,
    draftGeneration: viewer.views[0].threads[threadId]!.draftGeneration!,
  } as const;
  const second = thread(viewer, threadId);
  const start = requests().length;
  await watch();
  await assert.rejects(second.act(submit), /Review this draft|Select this thread/);
  assert.equal(requests().length, start);
  await watch(threadId);
  await second.act(submit);
  assert.deepEqual(
    requests()
      .slice(start)
      .map((r) => [r.method, r.params.prompt[0].text]),
    [["_session/steering", text]],
  );
  const saved = (await connect(threadId)).views[0];
  assert.equal(saved.threads[first]?.draft, "Keep this draft");
  assert.equal(saved.threads[threadId]?.draft, "");
  assert.deepEqual(saved.outbox.queue, []);
  await stop(t, threadId);
});

test("ACP v1 steering targets one live turn, preserves the queue, attachment and draft and survives reopening", async (t) => {
  const start = requests().length;
  const { act, actRaw, threadId: id } = await open(t);
  const turn = () => latestChat(primary, id)?.steeringTurn;
  await t.waitFor(() => assert.ok(turn()));
  const turnId = turn()!;
  const other = thread(await connect(id, true), id);
  const action = { type: "steer", turnId, text: "Only review tests" } as const;
  await assert.rejects(
    actRaw({ type: "steer", text: "missing turn" }),
    /Invalid workspace command/,
  );
  await assert.rejects(act({ ...action, text: "  " }), /Enter a direction/);
  await assert.rejects(act({ ...action, text: "x".repeat(32001) }), /Enter a direction/);
  await assert.rejects(act({ ...action, turnId: "stale" }), /no longer available/);
  const generation = other.client.views[0].threads[id]!.draftGeneration;
  await act({ type: "submit", text: "Next request" });
  // Start the next edit only once this viewer has seen the consumed draft.
  await t.waitFor(() =>
    assert.equal(
      other.client.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.draftGeneration,
      generation! + 1,
    ),
  );
  await other.act({ type: "setDraft", draft: "Unsent message" });
  await other.act({
    type: "attachImages",
    images: [{ mimeType: "image/png", data: "QQ==", name: "map.png" }],
  });
  const before = (await connect(id)).views[0];
  await assert.rejects(
    act({ ...action, text: "reject" }),
    /did not accept/,
    "Idle refusal must never acknowledge a direction",
  );
  await t.waitFor(() => assert.equal(turn(), turnId));
  await other.act(action);
  await assert.rejects(act(action), /no longer available/);
  await t.waitFor(() => {
    assert.ok(turn() && turn() !== turnId);
    assert.ok(
      primary.views.some((v) =>
        v.entries?.changed.some(
          ([, e]) => e.type === "agent" && e.text.includes("Review now covers Only review tests"),
        ),
      ),
    );
  });
  const after = (await connect(id)).views[0];
  assert.equal(after.chat.status, "working");
  assert.equal(after.threads[id]?.draft, "Unsent message");
  assert.deepEqual(after.outbox, before.outbox);
  const accepted = (snapshot: typeof after) =>
    snapshot.entries.changed
      .filter(([, e]) => e.type === "notice" && e.steered)
      .map(([, e]) => "text" in e && e.text);
  assert.deepEqual(accepted(after), [action.text]);
  const log = requests().slice(start);
  assert.deepEqual(
    log.map((r) => r.method),
    ["session/prompt", "_session/steering", "_session/steering"],
  );
  assert.deepEqual(log[2].params, {
    sessionId: "review",
    prompt: [{ type: "text", text: action.text }],
    _meta: { steering: { idleBehavior: "promptRequired" } },
  });
  const held = assert.rejects(
    act({ ...action, turnId: turn()!, text: "hold" }),
    /could not be confirmed/,
  );
  await t.waitFor(() => assert.equal(requests().at(-1)?.params.prompt[0].text, "hold"));
  await stop(t, id);
  await held;
  assert.equal(turn(), undefined);
  await restartAfter(0, setup);
  const restored = (await connect(id)).views[0];
  assert.deepEqual(accepted(restored), [action.text]);
  assert.equal(restored.chat.steeringTurn, undefined);
  assert.deepEqual(restored.outbox, before.outbox);
  assert.equal(requests().length, start + 5);
});

test("a paired viewer can steer only its selected live turn, and an old grant cannot steer a reloaded session", async (t) => {
  const port = await freePort();
  const { threadId: id } = await open(t, "--v1", port);
  const url = "ws://127.0.0.1:" + port + "/client";
  const { pair } = await primary.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const phone = await connectViewer(new WebSocket(url, { origin: "capacitor://localhost" }), {
    device,
    version: 1,
    selected: id,
  });
  await t.waitFor(() => assert.ok(latestChat(phone, id)?.steeringTurn));
  const turnId = latestChat(phone, id)!.steeringTurn!;
  const action = { type: "steer", turnId, text: "Check phone layout" } as const;
  const calls = requests().length;
  await assert.rejects(thread(phone, "unselected").act(action), /unavailable on a paired phone/);
  await thread(phone, id).act(action);
  assert.equal(requests().length, calls + 1);
  await stop(t, id);
  await restartAfter(0, setup);
  const viewer = await connect(id);
  const saved = thread(viewer, id);
  await saved.act({ type: "submit", text: "Continue reviewing" });
  await t.waitFor(() => assert.ok(latestChat(viewer, id)?.steeringTurn), {
    timeout: 15000,
  });
  await assert.rejects(saved.act(action), /no longer available/);
  const fresh = latestChat(viewer, id)!.steeringTurn!;
  await saved.act({ ...action, turnId: fresh, text: "Review touch targets" });
  assert.deepEqual(
    requests()
      .slice(calls)
      .map((r) => r.method),
    ["_session/steering", "session/cancel", "session/prompt", "_session/steering"],
  );
  await stop(t, id, viewer);
});

for (const mode of ["--v1", "--v2-codex"]) {
  for (const text of ["inject first", "finish first"]) {
    test(
      "a single write preserves steering and turn result order, " + mode + " " + text,
      async (t) => {
        const { act, threadId } = await open(t, mode);
        await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.steeringTurn));
        const turnId = latestChat(primary, threadId)!.steeringTurn!;
        const count = requests().length;
        const reply = act({ type: "steer", turnId, text });
        if (text === "inject first") await reply;
        else await assert.rejects(reply, /could not be confirmed/);
        await t.waitFor(() => assert.equal(latestChat(primary, threadId)?.status, "ready"));
        assert.deepEqual(
          requests()
            .slice(count)
            .map((r) => r.method),
          ["_session/steering"],
        );
        await restartAfter(0, setup);
        const restored = (await connect(threadId)).views[0];
        assert.equal(restored.chat.steeringTurn, undefined);
        assert.deepEqual(restored.outbox.queue, []);
        assert.deepEqual(
          restored.entries.changed.flatMap(([, e]) =>
            e.type === "notice" && e.steered ? [e.text] : [],
          ),
          text === "inject first" ? [text] : [],
        );
      },
    );
  }
}

for (const flag of ["--v1", "--v2-codex"]) {
  test(flag + " two viewers can deliver the middle queue item only once", async (t) => {
    const { act, threadId } = await open(t, flag);
    await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.steeringTurn));
    for (const text of ["First", "Middle", "Last"]) await act({ type: "submit", text });
    const other = thread(await connect(threadId), threadId);
    const { chat, outbox } = other.client.views[0];
    const [first, middle, last] = outbox.queue;
    const action = {
      type: "steerQueued",
      turnId: chat.steeringTurn!,
      id: middle!.id,
      revision: middle!.revision ?? null,
    } as const;
    await assert.rejects(act({ ...action, revision: "stale" }), /changed/);
    const start = requests().length;
    const results = await Promise.allSettled([act(action), other.act(action)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const saved = (await connect(threadId)).views[0];
    assert.deepEqual(saved.outbox.queue, [first, last]);
    assert.equal(saved.chat.status, "working");
    assert.equal(saved.chat.steeringReview, undefined);
    assert.deepEqual(
      saved.entries.changed.flatMap(([, e]) => (e.type === "notice" && e.steered ? [e.text] : [])),
      ["Middle"],
    );
    await assert.rejects(act({ type: "clearQueue", revision: outbox.queueRevision! }), /changed/);
    await act({ type: "clearQueue", revision: saved.outbox.queueRevision! });
    assert.deepEqual((await connect(threadId)).views[0].outbox.queue, []);
    assert.deepEqual(
      requests()
        .slice(start)
        .map((r) => [r.method, r.params.prompt[0].text]),
      [["_session/steering", "Middle"]],
    );
    await stop(t, threadId);
  });
}

test("automatic resume waits for review after restart during a queued direction", async (t) => {
  const { act, threadId } = await open(t);
  await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.steeringTurn));
  await primary.request({ type: "preferences", changes: { autoResume: true } });
  await act({ type: "submit", text: "hold" });
  const { chat, outbox } = (await connect(threadId)).views[0];
  const id = outbox.queue[0]!.id;
  const start = requests().length;
  const interrupted = assert.rejects(
    act({ type: "steerQueued", id, revision: null, turnId: chat.steeringTurn! }),
  );
  await t.waitFor(() => assert.equal(requests()[start]?.params.prompt[0].text, "hold"));
  await restartAfter(0, setup);
  await interrupted;
  const restored = (await connect(threadId)).views[0];
  assert.equal(restored.chat.steeringReview?.id, id);
  assert.equal(restored.chat.steeringReview?.pending, false);
  assert.equal(restored.chat.paused, true);
  assert.equal(
    restored.entries.changed.some(([, e]) => e.type === "notice" && e.resumeId),
    false,
  );
  // Shutdown can cancel the old turn before the adapter exits.
  assert.deepEqual(
    requests()
      .slice(start)
      .filter((r) => r.method !== "session/cancel")
      .map((r) => r.method),
    ["_session/steering"],
  );
});

test("lost steering receipt holds the queue through idle and restart until reviewed", async (t) => {
  const { act, threadId } = await open(t);
  await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.steeringTurn));
  for (const text of ["First", "too late", "Last"]) await act({ type: "submit", text });
  const { chat, outbox } = (await connect(threadId)).views[0];
  const start = requests().length;
  await assert.rejects(
    act({
      type: "steerQueued",
      id: outbox.queue[1]!.id,
      revision: null,
      turnId: chat.steeringTurn!,
    }),
    /could not be confirmed/,
  );
  await t.waitFor(() => assert.equal(latestChat(primary, threadId)?.status, "ready"));
  const held = (await connect(threadId)).views[0];
  assert.equal(held.chat.paused, true);
  const ticket = held.chat.steeringReview!.ticket;
  assert.equal(held.chat.steeringReview!.id, outbox.queue[1]!.id);
  await assert.rejects(act({ type: "rewindThread", cursorId: "earlier" }), /delivery/);
  assert.equal((await connect(threadId)).views[0].chat.steeringReview?.ticket, ticket);
  await restartAfter(0, setup);
  const other = thread(await connect(threadId), threadId);
  const restored = other.client.views[0];
  assert.equal(restored.chat.steeringReview!.ticket, ticket);
  assert.equal(restored.chat.steeringReview!.pending, false);
  assert.deepEqual(
    restored.outbox.queue.map((q) => q.text),
    ["First", "too late", "Last"],
  );
  for (const type of ["resumeQueue", "clearQueue"] as const)
    await assert.rejects(other.act({ type, revision: restored.outbox.queueRevision! }), /delivery/);
  await assert.rejects(
    other.act({ type: "removeQueued", id: outbox.queue[1]!.id, revision: ticket }),
    /delivery/,
  );
  await other.act({ type: "resolveSteering", ticket, decision: "discard" });
  await assert.rejects(
    other.act({ type: "resolveSteering", ticket, decision: "keepPaused" }),
    /no longer/,
  );
  const after = (await connect(threadId)).views[0];
  assert.deepEqual(after.outbox.queue, [outbox.queue[0], outbox.queue[2]]);
  assert.equal(after.chat.paused, true);
  assert.deepEqual(
    requests()
      .slice(start)
      .map((r) => r.method),
    ["_session/steering"],
  );
});

test("unsupported agents cannot consume a waiting prompt", async (t) => {
  const { act, threadId } = await open(t, "--old");
  await act({ type: "submit", text: "Keep waiting" });
  const before = (await connect(threadId)).views[0].outbox;
  const count = requests().length;
  await assert.rejects(
    act({ type: "steerQueued", id: before.queue[0]!.id, revision: null, turnId: "old" }),
    /no longer available/,
  );
  assert.deepEqual((await connect(threadId)).views[0].outbox, before);
  assert.equal(requests().length, count);
  await stop(t, threadId);
});

test("a refused queued direction stays paused and invalidates the previous click", async (t) => {
  const { act, threadId } = await open(t);
  await t.waitFor(() => assert.ok(latestChat(primary, threadId)?.steeringTurn));
  await act({ type: "submit", text: "reject" });
  const { outbox, chat } = (await connect(threadId)).views[0];
  const action = {
    type: "steerQueued",
    turnId: chat.steeringTurn!,
    id: outbox.queue[0]!.id,
    revision: null,
  } as const;
  const count = requests().length;
  await assert.rejects(act(action), /did not accept/);
  await t.waitFor(() => assert.equal(latestChat(primary, threadId)?.steeringTurn, action.turnId));
  await assert.rejects(act(action), /changed/);
  const after = (await connect(threadId)).views[0];
  assert.equal(after.chat.paused, true);
  assert.equal(after.chat.steeringReview, undefined);
  assert.equal(after.outbox.queue[0]!.id, action.id);
  assert.equal(after.outbox.queue[0]!.text, "reject");
  assert.equal(requests().length, count + 1);
  await stop(t, threadId);
});

test("a late response cannot acknowledge a direction on the next queued turn", async (t) => {
  const { act, threadId } = await open(t);
  const turn = () => latestChat(primary, threadId)?.steeringTurn;
  await t.waitFor(() => assert.ok(turn()));
  const turnId = turn()!;
  await act({ type: "submit", text: "Next queued prompt" });
  const before = requests().length;
  const stale = { type: "steer", turnId, text: "too late" } as const;
  await assert.rejects(act(stale), /could not be confirmed/);
  await t.waitFor(() => {
    assert.ok(turn() && turn() !== turnId);
    assert.equal(requests().at(-1)?.params.prompt[0].text, "Next queued prompt");
  });
  await assert.rejects(act(stale), /no longer available/);
  await act({ type: "steer", turnId: turn()!, text: "Only the new turn" });
  const now = (await connect(threadId)).views[0];
  assert.deepEqual(now.outbox.queue, []);
  assert.doesNotMatch(JSON.stringify(now), /too late/);
  assert.deepEqual(
    requests()
      .slice(before)
      .map((r) => r.method),
    ["_session/steering", "session/prompt", "_session/steering"],
  );
  await stop(t, threadId);
});

test("a malformed steering result never shows success or leaks the response", async (t) => {
  const { act, threadId } = await open(t);
  const turn = () => latestChat(primary, threadId)?.steeringTurn;
  await t.waitFor(() => assert.ok(turn()));
  await assert.rejects(
    act({ type: "steer", turnId: turn()!, text: "malformed" }),
    /could not be confirmed/,
  );
  const snapshot = (await connect(threadId)).views[0];
  assert.equal(snapshot.chat.status, "working");
  assert.equal(snapshot.chat.steeringTurn, undefined);
  assert.doesNotMatch(JSON.stringify(snapshot), /private adapter data|malformed/);
  await stop(t, threadId);
});

test("Codex v2 only steers an active turn and keeps idle refusals out of the transcript", async (t) => {
  const start = requests().length;
  const { act, threadId: id } = await open(t, "--v2-codex");
  const turn = () => latestChat(primary, id)?.steeringTurn;
  await t.waitFor(() => assert.ok(turn()));
  const action = {
    type: "steer",
    turnId: turn()!,
    text: "Check tests only",
  } as const;
  await assert.rejects(act({ ...action, text: "reject" }), /did not accept/);
  await t.waitFor(() => assert.equal(turn(), action.turnId));
  await act(action);
  await t.waitFor(() => {
    assert.ok(
      primary.views.some(
        (v) =>
          v.selected === id &&
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text.includes("Review now covers Check tests only"),
          ),
      ),
    );
    assert.ok(turn() && turn() !== action.turnId);
  });
  await assert.rejects(act(action), /no longer available/);
  const view = (await connect(id)).views[0];
  assert.deepEqual(
    view.entries.changed
      .filter(([, e]) => e.type === "notice" && e.steered)
      .map(([, e]) => "text" in e && e.text),
    [action.text],
  );
  assert.equal(view.entries.changed.filter(([, e]) => e.type === "user").length, 1);
  assert.deepEqual(
    requests()
      .slice(start)
      .map((r) => r.method),
    ["session/prompt", "_session/steering", "_session/steering"],
  );
  const held = assert.rejects(
    act({ ...action, turnId: turn()!, text: "hold" }),
    /could not be confirmed/,
  );
  await t.waitFor(() => assert.equal(requests().at(-1)?.params.prompt[0].text, "hold"));
  await stop(t, id);
  await held;
  assert.equal(turn(), undefined);
  assert.equal(
    requests()
      .slice(start)
      .filter((r) => r.method === "session/prompt").length,
    1,
  );
});

for (const mode of [
  "--old",
  "--disabled",
  "--v2",
  "--v2-claude",
  "--v2-codex-disabled",
  "--v2-codex-missing",
]) {
  test("steering stays unavailable with " + mode, async (t) => {
    const { act, threadId } = await open(t, mode);
    await t.waitFor(() =>
      assert.ok(
        primary.views.some(
          (v) =>
            v.selected === threadId &&
            v.entries?.changed.some(
              ([, e]) => e.type === "agent" && e.text.includes("Review in progress"),
            ),
        ),
      ),
    );
    const snapshot = (await connect(threadId)).views[0];
    assert.equal(snapshot.chat.status, "working");
    assert.equal(snapshot.chat.steeringTurn, undefined);
    await assert.rejects(
      act({ type: "steer", turnId: "other", text: "not supported" }),
      /no longer available/,
    );
    assert.equal(requests().at(-1)?.method, "session/prompt");
    await stop(t, threadId);
  });
}

test("a denial is written before exactly one live direction", async (t) => {
  const before = requests().length;
  const { act, threadId: id } = await open(t, "--v1-approval");
  await t.waitFor(() => assert.ok(latestChat(primary, id)?.permissions[0]));
  const requestId = latestChat(primary, id)!.permissions[0]!.requestId;
  await act({
    type: "denyWithNote",
    requestId,
    note: "Check a sample instead",
  });
  assert.deepEqual(
    requests()
      .slice(before)
      .map((r) => r.method),
    ["session/prompt", "permission", "_session/steering"],
  );
  assert.deepEqual(requests()[before + 1].params.outcome, {
    outcome: "selected",
    optionId: "refuse",
  });
  assert.equal(requests()[before + 2].params.prompt[0].text, "Check a sample instead");
  await stop(t, id);
});

test("a refused denial note precedes queued work even when the turn ends in the same read", async (t) => {
  const before = requests().length;
  const { act, threadId: id } = await open(t, "--v1-approval");
  await t.waitFor(() => assert.ok(latestChat(primary, id)?.permissions[0]));
  const requestId = latestChat(primary, id)!.permissions[0]!.requestId;
  await act({ type: "submit", text: "later work" });
  await act({ type: "denyWithNote", requestId, note: "refuse and finish" });
  await t.waitFor(() => assert.equal(requests().length, before + 4));
  assert.deepEqual(
    requests()
      .slice(before)
      .map((r) => r.method),
    ["session/prompt", "permission", "_session/steering", "session/prompt"],
  );
  assert.equal(requests()[before + 3].params.prompt[0].text, "refuse and finish");
  await stop(t, id);
});
