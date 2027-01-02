import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { AgentAccountStatus } from "@tuki/protocol";
import { start, type Harness } from "./prompt-harness.ts";
import { newThread } from "@tuki/testing/workspace-rpc";

const adapter = "failures.ts";
// Starting an agent can take seconds on a busy computer.
const slow = { timeout: 15000 };
const failure = (w: Harness) => w.thread()?.agentFailure;
const notices = (w: Harness) =>
  w
    .entries()
    .filter((e) => e.type === "notice")
    .map((e) => e.text);
const queued = (w: Harness) => w.wait((c) => c.status === "idle" && c.paused && c.queue.length);
// The view already looks paused before the retry, so wait for a newer result.
async function retry(w: Harness) {
  const before = w.thread()!.updated;
  await w.resume();
  return w.wait((c) => c.status === "idle" && c.paused && w.thread()!.updated > before);
}
const account = (w: Harness, method: string | null) =>
  w.command({
    type: "account",
    input: {
      workspace: w.workspace,
      id: crypto.randomUUID(),
      browserAccess: false,
      provider: w.provider()!,
    },
    operation: { type: "account", method, logout: false },
  });

async function failing(t: TestContext, mode: string, version = "v1") {
  const w = await start(t, { adapter });
  w.set("mode", mode);
  if (version === "v2") w.set("v2", "");
  return w;
}

for (const version of ["v1", "v2"])
  test(`a failed start explains itself once and keeps the message (${version})`, async (t) => {
    const w = await failing(t, "start", version);
    await w.submit("Review the build");
    let chat = await queued(w);
    for (let attempt = 0; attempt < 2; attempt++) {
      chat = await retry(w);
    }
    assert.deepEqual(failure(w), {
      kind: "rejected",
      text: "The agent could not start (error -32603). Check that it is installed and up to date in Settings > Agent Providers, then try again.",
    });
    assert.deepEqual(notices(w), [], "Repeated attempts must not fill the transcript");
    assert.deepEqual(
      chat.queue.map((q) => q.text),
      ["Review the build"],
    );
    assert.equal(w.requests().length, 0);
    await w.open();
    assert.equal(failure(w)?.kind, "rejected", "The reason must survive a restart");
    w.set("mode", "ok");
    await w.resume();
    await w.wait((c) => c.status === "ready" && !c.queue.length && w.requests().length);
    await t.waitFor(() => assert.equal(failure(w) ?? null, null), slow);
    assert.equal(w.requests()[0].prompt[0].text, "Review the build");
    assert.doesNotMatch(JSON.stringify(w.thread()), /private/);
  });

for (const mode of ["incompatible", "unsupported"])
  test(`an agent without a shared protocol version asks for an update (${mode})`, async (t) => {
    const w = await failing(t, mode);
    await w.submit("Review the build");
    await queued(w);
    assert.equal(failure(w)?.kind, "incompatible");
    assert.match(failure(w)!.text, /does not work with this version of Tuki\. Update/);
  });

const closed = {
  kind: "stopped",
  text: "The agent closed before it was ready. Check that it is installed and up to date in Settings > Agent Providers, then try again.",
};

test("an agent that closes during startup points to its settings", async (t) => {
  const w = await failing(t, "exit");
  await w.submit("Review the build");
  await queued(w);
  assert.deepEqual(failure(w), closed);
});

test("an agent that closes while reopening a conversation says so", async (t) => {
  const w = await failing(t, "ok");
  await w.submit("First");
  await w.wait((c) => c.status === "ready" && w.entries().some((e) => e.type === "agent"));
  w.set("mode", "exit");
  await w.request({ type: "disconnect" });
  await w.submit("Second");
  await queued(w);
  assert.deepEqual(failure(w), closed);
});

for (const [mode, version] of [
  ["signin", "v1"],
  ["signin-prompt", "v1"],
  ["signin-prompt", "v2"],
] as const)
  test(`signing in clears the warning and keeps the message paused (${mode} ${version})`, async (t) => {
    const w = await failing(t, mode, version);
    await w.submit("Review the build");
    await queued(w);
    await t.waitFor(() => assert.equal(failure(w)?.kind, "signIn"), slow);
    // The message is already queued, so nobody should send it again.
    assert.equal(
      failure(w)!.text,
      mode === "signin"
        ? "This agent needs you to sign in before it can answer."
        : "This agent needs you to sign in before it can answer. Sign in, then resume the queue.",
    );
    await retry(w);
    assert.ok(notices(w).length <= 1, "Repeated attempts must not fill the transcript");
    // Checking the account without signing in proves nothing.
    await account(w, null);
    assert.equal(failure(w)?.kind, "signIn");
    const sent = w.requests().length;
    await account(w, "test");
    // A timeout hides the reason, so check again after waiting.
    await t.waitFor(() => assert.ok(!failure(w)), slow).catch(() => {});
    assert.equal(failure(w) ?? null, null, "A confirmed account must clear the warning");
    const chat = await queued(w);
    assert.deepEqual(
      chat.queue.map((q) => q.text),
      ["Review the build"],
    );
    assert.equal(w.requests().length, sent, "Signing in must not send anything");
    await w.resume();
    await w.wait((c) => c.status === "ready" && !c.queue.length);
    assert.equal(w.requests().length, sent + 1);
    assert.equal(w.users().length, 1);
  });

for (const version of ["v1", "v2"])
  test(`a usage report cannot stand in for signing in (${version})`, async (t) => {
    const w = await failing(t, "ok", version);
    await account(w, "test");
    const status = async () => {
      const accounts = (await w.command({ type: "agentAccounts" })) as AgentAccountStatus[];
      return accounts.find((a) => a.id === w.provider());
    };
    assert.match((await status())?.state ?? "", /^authenticated/);
    // The account expired after its last check.
    w.set("mode", "signin-prompt");
    await w.submit("Review the build");
    await queued(w);
    assert.equal(failure(w)?.kind, "signIn");
    const refused = w.selected();
    // Another conversation in the same project reports usage without a new sign-in.
    w.set("mode", "ok");
    w.set("usage", "");
    await w.command(newThread(w.workspace, { provider: w.provider()! }));
    await t.waitFor(() => assert.notEqual(w.selected(), refused), slow);
    await w.submit("Check the tests");
    await t.waitFor(async () => assert.match((await status())?.quota.join() ?? "", /30%/), {
      timeout: 15000,
    });
    const other = await w.otherViewer(refused);
    assert.equal(
      other.initial.threads[refused]?.agentFailure?.kind,
      "signIn",
      "Only a confirmed account may clear the warning",
    );
    other.close();
  });

for (const [mode, version, expected] of [
  ["partial", "v1", /ran into a problem and stopped \(error -32603\)/],
  ["partial", "v2", /ran into a problem and stopped/],
  ["crash", "v1", /stopped unexpectedly before it finished/],
  ["crash", "v2", /stopped unexpectedly before it finished/],
] as const)
  test(`partial work warns about changed files (${mode} ${version})`, async (t) => {
    const w = await failing(t, mode, version);
    await w.submit("Review the build");
    await w.wait(() => notices(w).length);
    assert.match(notices(w)[0]!, expected);
    assert.match(notices(w)[0]!, /may have changed some files\. Check Changes/);
    assert.doesNotMatch(JSON.stringify(w.entries()), /private/);
    assert.equal(failure(w) ?? null, null);
  });

test("a refused message names the error and the next step", async (t) => {
  const w = await failing(t, "reject");
  await w.submit("Review the build");
  await w.wait(() => notices(w).length);
  assert.deepEqual(notices(w), [
    "The agent could not answer this message (error -32602). Send it again or start a new thread.",
  ]);
});

test("an agent that ignores Stop is ended with a warning", async (t) => {
  const w = await failing(t, "stuck");
  await w.submit("Review the build");
  await w.wait(() => w.entries().some((e) => e.type === "agent"));
  await w.request({ type: "stop" });
  await w.wait(() => notices(w).length);
  assert.match(notices(w)[0]!, /did not stop when asked, so Tuki ended it\. It may have changed/);
});

const image = { mimeType: "image/png", data: "aGVsbG8=", name: "layout.png" };

test("another agent can take a message that was never delivered", async (t) => {
  const w = await failing(t, "start");
  await w.request({ type: "attachImages", images: [image] });
  const [attached] = (await w.wait((c) => c.images.length)).images;
  await w.submit("Review the build", { attachmentIds: [attached!.id] });
  await queued(w);
  const other = await w.otherViewer();
  await w.request({
    type: "selectModel",
    from: "claude",
    provider: "codex",
    model: null,
    handoff: false,
  });
  const ready = await w.wait((c) => c.status === "ready");
  assert.equal(w.provider(), "codex");
  assert.equal(failure(w) ?? null, null);
  assert.equal(ready.paused, true, "Switching must not send the message");
  assert.equal(ready.resumeHistoryRecipient, undefined, "No previous conversation to share");
  assert.equal(w.requests(".codex").length, 0);
  // A window that still shows the first agent cannot send to the second.
  await assert.rejects(
    other.request({
      type: "selectModel",
      from: "claude",
      provider: "claude",
      model: null,
      handoff: false,
    }),
    /Review the current provider/,
  );
  await assert.rejects(
    other.request({ type: "resumeQueue", revision: other.initial.outbox.queueRevision! }),
    /The queue changed/,
    "Reject the original viewer even before there is a handoff entry",
  );
  other.close();
  assert.equal(w.requests(".codex").length, 0);
  await w.resume();
  await t.waitFor(() => assert.equal(w.requests(".codex").length, 1), slow);
  const [sent] = w.requests(".codex");
  assert.equal(sent.prompt[0].text, "Review the build");
  assert.equal(sent.prompt[1].data, image.data);
  assert.equal(w.requests().length, 0);
});

test("a refused message can move to another agent before anyone signs in", async (t) => {
  const w = await failing(t, "signin-prompt");
  await w.submit("Review the build");
  await queued(w);
  await w.request({
    type: "selectModel",
    from: "claude",
    provider: "codex",
    model: null,
    handoff: false,
  });
  await w.wait((c) => c.status === "ready");
  await w.resume();
  await t.waitFor(() => assert.equal(w.requests(".codex").length, 1), slow);
  assert.equal(w.requests(".codex")[0].prompt[0].text, "Review the build");
});

test("switching with history keeps the queue paused until it is resumed", async (t) => {
  const w = await failing(t, "ok");
  await w.submit("First");
  await w.wait((c) => c.status === "ready" && w.entries().some((e) => e.type === "agent"));
  w.set("mode", "signin");
  await w.request({ type: "disconnect" });
  await w.submit("Second");
  await queued(w);
  const previous = await w.otherViewer();
  t.after(() => previous.close());
  await w.request({
    type: "selectModel",
    from: "claude",
    provider: "codex",
    model: null,
    handoff: true,
  });
  const switched = await w.wait((c) => c.status === "ready");
  assert.equal(
    switched.resumeHistoryRecipient,
    "Codex",
    "Resume must disclose the pending history transfer",
  );
  await assert.rejects(
    previous.request({ type: "resumeQueue", revision: previous.initial.outbox.queueRevision! }),
    /The agent changed/,
  );
  const other = await w.otherViewer();
  assert.equal(other.initial.chat.resumeHistoryRecipient, "Codex");
  assert.equal(other.initial.threads[other.initial.selected]?.provider, "codex");
  assert.equal(w.requests(".codex").length, 0);
  await other.request({ type: "resumeQueue", revision: other.initial.outbox.queueRevision! });
  other.close();
  await t.waitFor(() => assert.equal(w.requests(".codex").length, 1), slow);
  const sent = await w.wait((c) => c.status === "ready" && !c.queue.length);
  assert.equal(sent.resumeHistoryRecipient, undefined);
  const text = w
    .requests(".codex")[0]
    .prompt.map((part: { text?: string }) => part.text)
    .join("\n");
  assert.match(text, /First/);
  assert.match(text, /Second/);
});

test("an archived conversation keeps its draft and queue until it is restored", async (t) => {
  const w = await failing(t, "start");
  await w.submit("Queued message");
  await queued(w);
  const id = w.thread()!.id;
  await w.request({ type: "setDraft", draft: "Unsent draft" });
  const stale = await w.otherViewer();
  await w.command(newThread(w.workspace));
  await w.command({
    type: "thread",
    threadId: id,
    action: {
      type: "setArchived",
      archived: true,
      review: (await w.command({ type: "threadImpact", threadId: id, archive: true })).review,
    },
  });
  await w.command({
    type: "thread",
    threadId: id,
    action: { type: "selectThread" },
  });
  w.set("mode", "ok");
  for (const action of [
    { type: "submit", text: "Unsent draft" },
    { type: "resumeQueue", revision: stale.initial.outbox.queueRevision! },
    { type: "connect" },
  ] as const)
    await assert.rejects(
      stale.send(id, action),
      /Restore this conversation before continuing/,
      "An archived conversation must not reach an agent",
    );
  stale.close();
  await w.open(id);
  assert.equal(w.thread()?.archived, true);
  assert.equal(w.thread()?.draft, "Unsent draft");
  assert.equal(w.requests().length, 0);
  await w.request({ type: "setArchived", archived: false });
  await w.resume();
  await t.waitFor(() => assert.equal(w.requests().length, 1), slow);
  assert.equal(w.requests()[0].prompt[0].text, "Queued message");
  assert.equal(w.thread()?.draft, "Unsent draft");
});

test("a reconnect that resets the approval mode says so and never restores it", async (t) => {
  const w = await start(t, { adapter });
  w.set("modes", "");
  await w.submit("First");
  const mode = (chat: { options: { id: string; value: string }[] }) =>
    chat.options.find((o) => o.id === "mode")?.value;
  await w.wait((c) => c.status === "ready" && mode(c) === "default" && w.requests().length);
  await w.request({
    type: "setOption",
    configId: "mode",
    value: "acceptEdits",
  });
  await w.wait((c) => mode(c) === "acceptEdits");
  assert.deepEqual(notices(w), []);
  await w.open();
  await w.request({ type: "connect" });
  await w.wait((c) => c.status === "ready" && mode(c) === "default");
  await t.waitFor(
    () =>
      assert.deepEqual(notices(w), [
        "Approvals changed from Accept Edits to Default when the agent reconnected. Choose the mode again if you still want it.",
      ]),
    slow,
  );
  // The same mode on the next connection is not a change.
  await w.open();
  await w.request({ type: "connect" });
  await w.wait((c) => c.status === "ready" && mode(c) === "default");
  assert.equal(notices(w).length, 1);
});

for (const [mode, expected] of [
  ["reject", /cannot clear a conversation in Tuki\. Start a new thread/],
  ["signin-prompt", /^Your message is first in the paused queue\.$/],
  ["exit", /stopped unexpectedly before it answered\. Check Changes/],
  ["silent", /did not stop when asked, so Tuki ended it/],
] as const)
  test(`/clear offers a new thread only when the agent refuses it (${mode})`, async (t) => {
    const w = await failing(t, "ok");
    await w.submit("First");
    await w.wait((c) => c.status === "ready" && w.entries().some((e) => e.type === "agent"));
    w.set("mode", mode);
    await w.submit("/clear");
    if (mode === "silent") {
      await t.waitFor(() => assert.equal(w.requests().length, 2), slow);
      await w.request({ type: "stop" });
    }
    await w.wait(() => notices(w).length);
    const [notice] = w.entries().filter((e) => e.type === "notice");
    assert.match(notice!.text!, expected);
    assert.equal(!!(notice as { newThread?: boolean }).newThread, mode === "reject");
    if (mode === "signin-prompt")
      assert.deepEqual(
        (await queued(w)).queue.map((q) => q.text),
        ["/clear"],
      );
  });

test("compacting never repeats an earlier answer", async (t) => {
  const w = await failing(t, "compact");
  const said = () =>
    w
      .entries()
      .filter((e) => e.type === "agent")
      .map((e) => e.text);
  await w.submit("First");
  await w.wait((c) => c.status === "ready" && said().length === 1);
  await w.submit("/compact");
  await w.wait((c) => c.status === "ready" && said().length === 2);
  assert.deepEqual(
    said(),
    ["Earlier answer", "Compacted"],
    "Compacting must not repeat an earlier answer",
  );
  await w.open();
  assert.deepEqual(said(), ["Earlier answer", "Compacted"]);
});
