// Suggest the next message with a model picked in Settings, in a hidden session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, beforeEach, test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PromptSuggestions, ThreadAction } from "@tuki/protocol";
import { peersDir } from "@tuki/testing/paths";
import {
  useServer,
  connect,
  request,
  requestRaw,
  requiredChat,
  restartAfter,
  newThread,
  openThread,
  thread,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

interface Trace {
  event: string;
  text: string;
  settings: { model: string; effort: string; mode: string };
  outcome?: string;
  capabilities?: { session?: { promptSuggestions?: object }; fs?: object; terminal?: boolean };
  config: {
    mcp_servers: Record<string, { enabled: boolean }>;
    features: Record<string, boolean>;
    web_search: string;
  };
  params: {
    cwd: string;
    mcpServers: unknown[];
    systemPrompt: { mode?: string };
    _meta: { codex?: object; claudeCode?: { options: object } };
  };
}
const folder = mkdtempDisposableSync(join(tmpdir(), "tuki-predictions-"));
const log = join(folder.path, "trace");
const wait = { timeout: 15000 };
const trace = (path = log): Trace[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
const events = (path = log) => trace(path).map((row) => row.event);
const prompts = (path = log) => trace(path).filter((row) => row.event === "prompt");
const choose = (promptSuggestions: PromptSuggestions) =>
  request({ type: "preferences", changes: { promptSuggestions } });
const pick = (model: string, provider = "codex") => choose({ mode: "model", provider, model });

// The shared fixture starts its own server first.
let started: Promise<void> | undefined;
after(() => folder.remove());
beforeEach(async () => {
  await (started ??= restartAfter(0, { codexScript: "predictions.ts", codexFlag: log }));
  // Changing the choice also restores the request rate and ends pending requests.
  await choose({ mode: "off" });
  await delay(100);
  for (const name of readdirSync(folder.path)) rmSync(join(folder.path, name));
});

let revision: string | null = null;
async function saveClaude(script: string, path: string) {
  const id = "registry-claude-acp";
  const command = [process.execPath, join(peersDir, script), path];
  const agent = { name: "Claude example", version: "1", enabled: true, command };
  const saved = await request({ type: "saveAgent", id, revision, agent });
  revision = saved.find((entry) => entry.id === id)?.revision ?? null;
  assert.ok(revision);
  return id;
}

// A new viewer first opens the latest thread. If that is this one, it asks again when
// the next test has picked a model. Stop it, so its request can't join that test's log.
// The next test can also only replace an agent that no thread is using.
const stopAfter = (t: TestContext, threadId: string) =>
  t.after(() =>
    request({ type: "thread", threadId, action: { type: "disconnect" } }).catch((error) =>
      // A busy thread or a new one that was never sent refuses. Neither can ask.
      assert.match(String(error), /Stop this turn first|This draft belongs to another viewer/),
    ),
  );

async function conversation(t: TestContext, viewer?: RpcClient, provider = "claude") {
  const client = viewer ?? (await connect());
  if (!viewer) t.after(() => client.close());
  const { root } = await client.request({ type: "projects" });
  const shared = thread(client, await openThread(t, client, root, { provider }));
  stopAfter(t, shared.threadId);
  const chat = () => requiredChat(client, shared.threadId);
  const submission = (text: string): ThreadAction => ({
    type: "submit",
    expectedModel: chat().options.find((option) => option.id === "model")?.value,
    text,
  });
  return {
    ...shared,
    client,
    chat,
    suggestions: () => chat().suggestions?.map((s) => s.text),
    submit: (text: string) => shared.act(submission(text)),
    async finish(text: string, action: ThreadAction = submission(text)) {
      const start = client.views.length;
      await shared.act(action);
      await t.waitFor(() => {
        const changes = client.views.slice(start).filter((v) => v.selected === shared.threadId);
        const entries = changes.flatMap((v) => v.entries?.changed ?? []);
        assert.ok(entries.some(([, e]) => e.type === "agent"));
        assert.equal(chat().status, "ready");
      }, wait);
    },
  };
}
// Long enough for a wrong request to reach the scripted agent.
const settle = () => delay(1500);

test("a picked model predicts from a short excerpt in an isolated session", async (t) => {
  await pick("small");
  const chat = await conversation(t);
  await chat.submit("Review the parser");
  await t.waitFor(() => assert.deepEqual(chat.suggestions(), ["Now run the small tests"]), wait);
  await t.waitFor(
    () => assert.deepEqual(events(), ["initialize", "new", "check", "prompt", "close"]),
    wait,
  );
  const [start, created, , prompt] = trace();
  assert.ok(start && created && prompt);
  assert.equal(start.capabilities?.session?.promptSuggestions, undefined);
  assert.ok(!start.capabilities?.terminal, "the hidden session must not offer a terminal");
  assert.deepEqual(prompt.settings, { model: "small", effort: "low", mode: "read-only" });
  assert.match(prompt.text, /Review the parser[\s\S]*Received: Review the parser/);
  assert.deepEqual(created.params.mcpServers, []);
  assert.deepEqual(created.params._meta.codex, { ephemeral: true });
  assert.equal(basename(created.params.cwd), "suggestions");
  assert.deepEqual(readdirSync(created.params.cwd), []);
  assert.equal(created.config.web_search, "disabled");
  assert.ok(Object.values(created.config.features).every((on) => !on));

  const [offer] = chat.chat().suggestions ?? [];
  assert.ok(offer);
  await chat.act({ type: "useSuggestion", id: offer.id });
  await t.waitFor(() => {
    const summary = chat.client.views.findLast((v) => v.threads?.[chat.threadId])?.threads;
    assert.equal(summary?.[chat.threadId]?.draft, "Now run the small tests");
  }, wait);
});

test("only the chosen source can offer a suggestion", async (t) => {
  await choose({ mode: "agent" });
  const chat = await conversation(t);
  await chat.finish("suggest");
  assert.deepEqual(chat.suggestions(), ["Suggested next step"]);
  await choose({ mode: "off" });
  await t.waitFor(() => assert.equal(chat.suggestions(), undefined), wait);
  await chat.finish("suggest");
  assert.equal(chat.suggestions(), undefined, "a connected agent must stay hidden");
  assert.deepEqual(events(), []);
  // The new choice answers for the turn on screen, without another message.
  await pick("small");
  await t.waitFor(() => assert.deepEqual(chat.suggestions(), ["Now run the small tests"]), wait);
  await chat.finish("suggest");
  await t.waitFor(() => assert.equal(prompts().length, 2), wait);
  await t.waitFor(() => assert.deepEqual(chat.suggestions(), ["Now run the small tests"]), wait);
});

test("a thread's agent learns whether to suggest when it connects", async (t) => {
  const { root } = await request({ type: "projects" });
  for (const [choice, expected] of [
    [{ mode: "agent" }, true],
    [{ mode: "off" }, false],
    [{ mode: "model", provider: "codex", model: "small" }, false],
  ] as const) {
    await choose(choice);
    rmSync(log, { force: true });
    const client = await connect();
    const threadId = await openThread(t, client, root, { provider: "codex" });
    const { act } = thread(client, threadId);
    await act({ type: "connect" });
    // Version negotiation can start this agent twice.
    await t.waitFor(() => assert.equal(requiredChat(client, threadId).status, "ready"), wait);
    const offered = trace().some((row) => row.capabilities?.session?.promptSuggestions);
    assert.equal(offered, expected, choice.mode + " must control the capability");
    await act({ type: "disconnect" });
    await client.close();
  }
});

test("the conversation waits until every MCP server in the agent's settings is off", async (t) => {
  writeFileSync(log + ".servers", JSON.stringify(["docs", "mail"]));
  await pick("small");
  const chat = await conversation(t);
  await chat.submit("Review the parser");
  await t.waitFor(() => assert.equal(prompts().length, 1), wait);
  const sessions = () => trace().filter((row) => row.event === "new");
  assert.deepEqual(
    sessions().map((row) => row.config.mcp_servers),
    [{}, { docs: { enabled: false }, mail: { enabled: false } }],
    "every configured server must be off before the conversation is sent",
  );
  // Later requests reuse the names. A removed server is forgotten.
  await t.waitFor(() => assert.ok(chat.suggestions()), wait);
  await chat.submit("Continue");
  await t.waitFor(() => assert.equal(prompts().length, 2), wait);
  assert.equal(sessions().length, 3);
  await t.waitFor(() => assert.ok(chat.suggestions()), wait);
  writeFileSync(log + ".servers", JSON.stringify(["mail"]));
  await chat.submit("Finish");
  await t.waitFor(() => assert.equal(prompts().length, 3), wait);
  assert.deepEqual(sessions().at(-1)?.config.mcp_servers, { mail: { enabled: false } });
});

for (const problem of ["outdated", "unclear"]) {
  test("an " + problem + " agent never receives the conversation", async (t) => {
    writeFileSync(log + "." + problem, "");
    await pick("small");
    const chat = await conversation(t);
    await chat.submit("Review the parser");
    await t.waitFor(() => assert.equal(chat.chat().suggestionFailed, true), wait);
    await settle();
    assert.equal(events().includes("new"), problem === "unclear");
    assert.equal(prompts().length, 0, "nothing is sent without confirmed isolation");
  });
}

for (const [model, failed] of [
  ["tool", false],
  ["permission", false],
  ["none", false],
  ["cut-off", false],
  ["failing", true],
  ["substitute", true],
] as const) {
  test("a " + model + " reply offers nothing", async (t) => {
    await pick(model);
    const chat = await conversation(t);
    await chat.submit("Review the parser");
    if (model === "substitute")
      await t.waitFor(() => assert.equal(chat.chat().suggestionFailed, true), wait);
    await t.waitFor(() => assert.ok(events().includes("close")), wait);
    await settle();
    assert.ok(!chat.suggestions()?.length);
    assert.equal(!!chat.chat().suggestionFailed, failed);
    assert.equal(prompts().length, model === "substitute" ? 0 : 1, "one request at most");
    if (model === "tool") assert.ok(events().includes("cancel"));
    if (model === "permission")
      assert.equal(trace().find((row) => row.event === "permission")?.outcome, "cancelled");
    assert.ok(!JSON.stringify(chat.client.views).includes("example-secret"));
  });
}

type Conversation = Awaited<ReturnType<typeof conversation>>;
for (const [change, act] of [
  ["newer message", (chat: Conversation) => chat.submit("approval")],
  ["changed setting", () => choose({ mode: "off" })],
  ["disconnect", (chat: Conversation) => chat.act({ type: "disconnect" })],
] as const) {
  test("a " + change + " cancels a running request", async (t) => {
    // Enabling suggestions on reconnect can start work for the previously selected thread.
    const chat = await conversation(t);
    await pick("slow");
    const message = "Review the parser before a " + change;
    await chat.submit(message);
    await t.waitFor(() => assert.equal(prompts().length, 1), wait);
    assert.ok(prompts()[0]?.text.includes(message), "the request must belong to this conversation");
    await act(chat);
    await t.waitFor(() => assert.ok(events().includes("close")), wait);
    assert.deepEqual(events(), ["initialize", "new", "check", "prompt", "cancel", "close"]);
    writeFileSync(log + ".release", "");
    await settle();
    assert.ok(!chat.suggestions()?.length, "a late reply must not reach the thread");
    assert.equal(prompts().length, 1);
  });
}

test("typing or leaving while the agent starts keeps the conversation back", async (t) => {
  await pick("small");
  const chat = await conversation(t);
  const starts = (count: number) =>
    t.waitFor(() => assert.equal(events().filter((e) => e === "new").length, count), wait);
  const held = async (reason: string) => {
    writeFileSync(log + ".ready", "");
    await t.waitFor(() => assert.equal(events().at(-1), "close"), wait);
    await settle();
    assert.equal(prompts().length, 0, reason);
    rmSync(log + ".ready");
  };
  writeFileSync(log + ".hold", "");
  await chat.submit("Review the parser");
  await starts(1);
  await chat.act({ type: "setDraft", draft: "My own" });
  await held("a draft must stop the request");

  // An empty draft asks again. This time the viewer opens another thread.
  await chat.act({ type: "setDraft", draft: "" });
  await starts(2);
  await conversation(t, chat.client);
  await held("an unviewed thread must stop the request");

  rmSync(log + ".hold");
  const reader = await connect(chat.threadId);
  t.after(() => reader.close());
  await t.waitFor(
    () => assert.equal(requiredChat(reader, chat.threadId).suggestions?.length, 1),
    wait,
  );
  assert.equal(prompts().length, 1);
});

test("a reply that arrives after the user starts typing is dropped", async (t) => {
  await pick("slow");
  const chat = await conversation(t);
  await chat.submit("Review the parser");
  await t.waitFor(() => assert.equal(prompts().length, 1), wait);
  await chat.act({ type: "setDraft", draft: "My own" });
  writeFileSync(log + ".release", "");
  await t.waitFor(() => assert.ok(events().includes("close")), wait);
  // The server reads the draft once the agent has exited.
  await settle();
  await chat.act({ type: "setDraft", draft: "" });
  await settle();
  assert.ok(!chat.suggestions()?.length);
  assert.equal(prompts().length, 1, "one turn never pays twice");
});

test("an agent with separate approval modes answers in its review mode", async (t) => {
  writeFileSync(log + ".legacy", "");
  await pick("small");
  const chat = await conversation(t);
  await chat.submit("Review the parser");
  await t.waitFor(() => assert.deepEqual(chat.suggestions(), ["Now run the small tests"]), wait);
  assert.equal(prompts()[0]?.settings.mode, "read-only");
});

test("a thread nobody is viewing and a waiting draft cost nothing until they are ready", async (t) => {
  await pick("small");
  const client = await connect();
  t.after(() => client.close());
  const first = await conversation(t, client);
  await first.act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.equal(first.chat().permissions.length, 1), wait);
  const permission = first.chat().permissions[0];
  assert.ok(permission);
  const other = await conversation(t, client);
  assert.notEqual(other.threadId, first.threadId);
  const { requestId } = permission;
  const helper = await connect(first.threadId);
  await thread(helper, first.threadId).act({ type: "setDraft", draft: "Not yet" });
  await thread(helper, first.threadId).act({
    type: "respond",
    requestId,
    optionId: "once",
  });
  await t.waitFor(() => assert.equal(requiredChat(helper, first.threadId).status, "ready"), wait);
  await settle();
  assert.equal(prompts().length, 0, "an unfinished draft must hold the request");
  await helper.close();
  await first.act({ type: "setDraft", draft: "" });
  await settle();
  assert.equal(prompts().length, 0, "an unviewed thread must hold the request");
  const reader = await connect(first.threadId);
  t.after(() => reader.close());
  await t.waitFor(() => assert.equal(prompts().length, 1), wait);
});

for (const scenario of ["v1", "v2", "v2 with draft", "v2 with retry"] as const) {
  test(scenario + " disables prediction at the agent for scheduled work", async (t) => {
    await request({ type: "preferences", changes: { labScheduledTasks: true } });
    await choose({ mode: "agent" });
    const own = log + ".own";
    const provider = scenario === "v1" ? "codex" : await saveClaude("own-suggestions.ts", own);
    const { root } = await request({ type: "projects" });
    const { id, revision } = await request({
      type: "createSchedule",
      spec: {
        root,
        name: "Review",
        provider,
        prompt: "Scheduled review",
        timing: { type: "interval", minutes: 30 },
      },
    });
    const held = own + ".held";
    if (scenario === "v2 with draft") writeFileSync(held, "");
    if (scenario === "v2 with retry") writeFileSync(own + ".drop", "");
    t.after(() => rmSync(held, { force: true }));
    const run = await request({ type: "runSchedule", id, revision });
    const threadId = run.lastThreadId;
    assert.ok(threadId);
    const viewer = await connect(threadId);
    const { act } = thread(viewer, threadId);
    t.after(async () => {
      await act({ type: "disconnect" });
      await viewer.close();
      await request({ type: "deleteSchedule", id, revision: run.revision });
    });
    if (scenario === "v2 with draft") {
      await act({ type: "setDraft", draft: "Typed follow-up" });
      rmSync(held);
    }
    const rows = () => trace(own) as unknown as Own[];
    const calls = () => rows().filter((row) => row.event === "prompt");
    if (scenario === "v2 with retry") {
      const retry = async () => {
        const ticket = await t.waitFor(() => {
          const value = requiredChat(viewer, threadId).uncertainPrompt;
          assert.ok(value);
          return value;
        }, wait);
        rmSync(own + ".drop");
        await act({ type: "retryPrompt", ticket });
        await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).status, "ready"), wait);
      };
      await retry();
      const [scheduled, retried] = calls();
      assert.ok(scheduled?.key);
      assert.equal(retried?.key, scheduled.key);
      assert.equal(retried?.predicting, false, "a scheduled retry must not predict");
      writeFileSync(own + ".drop", "");
      await act({ type: "submit", text: "Typed follow-up" });
      await retry();
      const [, , typed, repeated] = calls();
      assert.ok(typed?.key && typed.key !== scheduled.key);
      assert.equal(repeated?.key, typed.key);
      assert.equal(repeated?.predicting, true, "a manual retry uses the usual setting");
      return;
    }
    await t.waitFor(() => {
      const latest = viewer.views.findLast((v) => v.threads?.[threadId]);
      assert.equal(latest?.threads?.[threadId]?.scheduleStatus, "completed");
    }, wait);
    if (scenario === "v1") {
      assert.deepEqual(
        prompts().map((row) => row.text),
        ["Scheduled review"],
      );
      const init = trace().find((row) => row.capabilities?.session);
      assert.ok(init);
      assert.equal(
        init.capabilities?.session?.promptSuggestions,
        undefined,
        "v1 scheduled prediction",
      );
      return;
    }
    assert.deepEqual(
      calls().map((row) => [row.text, row.predicting]),
      [["Scheduled review", false]],
      "Claude must not predict a scheduled follow-up",
    );
    const retained = scenario === "v2 with draft";
    const latest = viewer.views.findLast((v) => v.threads?.[threadId])?.threads?.[threadId];
    assert.equal(requiredChat(viewer, threadId).status, retained ? "ready" : "idle");
    assert.equal(latest?.draft, retained ? "Typed follow-up" : "");
    await act({ type: "submit", text: retained ? latest.draft : "Typed follow-up" });
    await t.waitFor(() => assert.equal(calls().length, 2), wait);
    assert.equal(calls()[1]?.text, "Typed follow-up");
    assert.equal(calls()[1]?.predicting, true, "restore predictions for a typed follow-up");
    assert.equal(rows().filter((row) => row.event === "initialize").length, retained ? 1 : 2);
    if (retained) assert.deepEqual(events(own).slice(-3), ["close", "resume", "prompt"]);
    await t.waitFor(() => {
      assert.equal(requiredChat(viewer, threadId).suggestions?.[0]?.text, "Own next step");
    }, wait);
  });
}

test("a scheduled run gets no suggestion from either source", async (t) => {
  await request({ type: "preferences", changes: { labScheduledTasks: true } });
  const { root } = await request({ type: "projects" });
  const { id, revision } = await request({
    type: "createSchedule",
    spec: {
      root,
      name: "Review",
      provider: "claude",
      prompt: "suggest",
      timing: { type: "interval", minutes: 30 },
    },
  });
  let current = revision;
  for (const choice of [
    { mode: "agent" },
    { mode: "model", provider: "codex", model: "small" },
  ] as const) {
    await choose(choice);
    const run = await request({ type: "runSchedule", id, revision: current });
    current = run.revision;
    assert.ok(run.lastThreadId);
    const viewer = await connect(run.lastThreadId);
    await t.waitFor(() => {
      const threads = viewer.views.findLast((v) => v.threads?.[run.lastThreadId!])?.threads;
      assert.equal(threads?.[run.lastThreadId!]?.scheduleStatus, "completed");
    }, wait);
    await settle();
    const offers = viewer.views.flatMap((v) => v.chat?.suggestions ?? []);
    assert.deepEqual(offers, [], choice.mode + " must not answer an automatic message");
    await viewer.close();
    if (choice.mode === "agent") continue;
    assert.equal(prompts().length, 0);
    const reader = await connect(run.lastThreadId);
    t.after(() => reader.close());
    stopAfter(t, run.lastThreadId);
    await thread(reader, run.lastThreadId).act({ type: "submit", text: "Typed follow-up" });
    await t.waitFor(() => assert.equal(prompts().length, 1), wait);
    assert.match(
      prompts()[0]!.text,
      /oldest first:\nTyped follow-up\n\nEnd/,
      "a scheduled prompt is not something the user typed",
    );
  }
  await request({ type: "deleteSchedule", id, revision: current });
});

test("ignored suggestions slow down until one is used", async (t) => {
  await pick("small");
  const chat = await conversation(t);
  for (let turn = 1; turn <= 3; turn++) {
    const text = "Turn " + turn;
    // Every way of sending something else passes over the suggestion.
    await chat.finish(
      text,
      turn === 2
        ? { type: "submit", text, emptyDraft: true }
        : turn === 3
          ? { type: "sendIndependent", expectedProvider: "claude", text }
          : { type: "submit", text },
    );
    await t.waitFor(() => assert.equal(chat.suggestions()?.length, 1), wait);
  }
  await chat.finish("Turn 4");
  assert.equal(prompts().length, 3);
  const reader = await connect(chat.threadId);
  t.after(() => reader.close());
  assert.equal(reader.views[0].chat.suggestions ?? null, null);
  await settle();
  assert.equal(prompts().length, 3, "every other turn is skipped after three ignored");
  await chat.finish("Turn 5");
  await t.waitFor(() => assert.equal(chat.suggestions()?.length, 1), wait);
  const [offer] = chat.chat().suggestions ?? [];
  assert.ok(offer);
  await chat.act({ type: "useSuggestion", id: offer.id });
  await chat.act({ type: "setDraft", draft: "" });
  for (const count of [5, 6]) {
    await chat.finish("Used " + count);
    await t.waitFor(() => assert.equal(prompts().length, count), wait);
  }
});

test("a picked Claude model gets no tools, settings files or saved session", async (t) => {
  const own = log + ".claude";
  const provider = await saveClaude("predictions.ts", own);
  await pick("small", provider);
  const chat = await conversation(t);
  await chat.submit("Review the parser");
  await t.waitFor(() => assert.deepEqual(chat.suggestions(), ["Now run the small tests"]), wait);
  const created = trace(own).find((row) => row.event === "new");
  assert.equal(created?.params.systemPrompt.mode, "override");
  assert.deepEqual(created?.params._meta.claudeCode?.options, {
    tools: [],
    settingSources: [],
    persistSession: false,
    maxTurns: 1,
    strictMcpConfig: true,
  });
  assert.deepEqual(events(own).includes("check"), false);
});

// A thread with Claude, which predicts the next message itself.
interface Own {
  event: string;
  key?: string;
  offered?: boolean;
  predicting?: boolean;
  settings?: object;
  text?: string;
  params?: { sessionId?: string; cwd: string; mcpServers: unknown[]; _meta?: object };
}
async function claude(t: TestContext) {
  await choose({ mode: "agent" });
  const own = log + ".own";
  const chat = await conversation(t, undefined, await saveClaude("own-suggestions.ts", own));
  const rows = () => trace(own) as unknown as Own[];
  return {
    ...chat,
    own,
    rows,
    prompted: () => rows().filter((row) => row.event === "prompt"),
    async set(configId: string, value: string) {
      await chat.act({ type: "setOption", configId, value });
      const current = () => chat.chat().options?.find((o) => o.id === configId)?.value;
      await t.waitFor(() => assert.equal(current(), value), wait);
    },
    // An unwanted suggestion arrives after the turn, so wait for the next one.
    suggested: (texts?: string[]) =>
      t.waitFor(() => assert.deepEqual(chat.suggestions(), texts), wait),
  };
}

for (const scenario of [
  "normal",
  "stuck",
  "no-options",
  "changed",
  "refused",
  "model-only",
  "reset-effort",
]) {
  test(
    "idle agent release checks the session before sending, on reconnect: " + scenario,
    async (t) => {
      const chat = await claude(t);
      const modelOnly = scenario === "model-only" || scenario === "reset-effort";
      if (modelOnly) writeFileSync(chat.own + ".model-only", "");
      const review = () => request({ type: "reviewIdleAgents" });
      const local = await connect(chat.threadId, true);
      await assert.rejects(local.request({ type: "reviewIdleAgents" }), /profile owner/);
      local.close();
      await chat.act({ type: "setBrowserAccess", enabled: true });
      await chat.finish("first");
      await chat.set("model", "small");
      if (!modelOnly) await chat.set("mode", "plan");
      if (scenario === "reset-effort") await chat.set("effort", "low");
      assert.deepEqual((await review()).threads, []);
      const { root } = await chat.client.request({ type: "projects" });
      const other = await chat.client.request(newThread(root, { provider: "claude" }));
      await t.waitFor(() => assert.equal(chat.client.views.at(-1)?.selected, other), wait);
      const pending = await review();
      assert.deepEqual(
        pending.threads.map((t) => t.id),
        [chat.threadId],
      );
      assert.ok(pending.threads[0]?.granted);
      const reopened = await connect(chat.threadId);
      t.after(() => reopened.close());
      await assert.rejects(
        request({ type: "disconnectIdleAgents", revision: pending.revision }),
        /changed/,
      );
      reopened.close();
      await t.waitFor(async () => assert.equal((await review()).threads.length, 1), wait);
      const current = await review();
      await request({ type: "disconnectIdleAgents", revision: current.revision });
      await assert.rejects(
        request({ type: "disconnectIdleAgents", revision: current.revision }),
        /changed/,
      );
      const next = await connect(chat.threadId);
      t.after(() => next.close());
      assert.equal(requiredChat(next, chat.threadId).browserAccess, false);
      const heldOnResume = scenario !== "normal" && scenario !== "model-only";
      if (heldOnResume && !modelOnly) writeFileSync(chat.own + "." + scenario, "");
      // The adapter logs a prompt before replying. Disconnecting a busy thread
      // would leave the agent in use when the next test replaces it.
      const start = next.views.length;
      const waitForSecond = () =>
        t.waitFor(() => {
          assert.equal(chat.prompted().length, 2);
          assert.ok(
            next.views
              .slice(start)
              .some(
                (v) =>
                  v.selected === chat.threadId &&
                  v.entries?.changed.some(
                    ([, e]) => e.type === "agent" && e.text === "Received: second",
                  ),
              ),
          );
          assert.equal(requiredChat(next, chat.threadId).status, "ready");
        }, wait);
      await thread(next, chat.threadId).act({ type: "submit", text: "second" });
      await t.waitFor(() => assert.ok(chat.rows().some((r) => r.event === "resume")), wait);
      if (heldOnResume) {
        await t.waitFor(() => {
          const stopped = requiredChat(next, chat.threadId).status === "idle";
          assert.ok(stopped || chat.prompted().length > 1);
        }, wait);
        assert.equal(chat.prompted().length, 1, "never send under unconfirmed settings");
        assert.equal(requiredChat(next, chat.threadId).status, "idle");
        const held = await connect(chat.threadId);
        assert.equal(held.views[0].outbox.queue[0]?.text, "second");
        assert.equal(held.views[0].chat.paused, true);
        held.close();
        if (scenario === "changed") {
          rmSync(chat.own + ".changed");
          await thread(next, chat.threadId).act({
            type: "resumeQueue",
            revision: held.views[0].outbox.queueRevision!,
          });
          await waitForSecond();
          assert.deepEqual(chat.prompted()[1]?.settings, {
            model: "small",
            effort: "medium",
            mode: "plan",
          });
          assert.equal(chat.prompted()[1]?.text, "second");
        }
        if (scenario === "no-options") {
          const params = chat.rows().find((r) => r.event === "resume")?.params;
          assert.ok(params && !("configOptions" in params));
        }
      } else {
        await waitForSecond();
        const rows = chat.rows();
        const resumed = rows.slice(rows.findIndex((r) => r.event === "resume"));
        assert.deepEqual(
          resumed.map((r) => r.event),
          ["resume", "set", "prompt"],
        );
        assert.deepEqual(resumed[1]?.params, {
          sessionId: "own",
          configId: modelOnly ? "model" : "mode",
          type: "id",
          value: modelOnly ? "small" : "plan",
        });
        assert.deepEqual(chat.prompted()[1]?.settings, {
          model: "small",
          effort: "medium",
          mode: modelOnly ? "default" : "plan",
        });
      }
    },
  );
}

test("a connected Claude stops and starts predicting without losing the thread's access", async (t) => {
  const chat = await claude(t);
  await chat.act({ type: "setBrowserAccess", enabled: true });
  await chat.finish("One");
  await chat.suggested(["Own next step"]);
  await chat.set("model", "small");
  await chat.set("effort", "low");
  // A late settings update makes an earlier review stale.
  await t.waitFor(() => {
    const revision = chat.chat().approvalRevision;
    assert.ok(revision);
    return chat.act({ type: "confirmApproval", value: "bypassPermissions", revision });
  }, wait);
  const mode = () => chat.chat().options?.find((o) => o.id === "mode")?.value;
  await t.waitFor(() => assert.equal(mode(), "bypassPermissions"), wait);
  await pick("small");
  const before = chat.rows().length;
  await chat.finish("Two");
  await chat.suggested(["Now run the small tests"]);
  const switched = chat.rows().slice(before);
  assert.deepEqual(
    switched.map((row) => row.event),
    ["close", "resume", "prompt"],
    "Claude must restart before it gets the next message",
  );
  const [created] = chat.rows().filter((row) => row.event === "new");
  const resumed = switched[1]?.params;
  assert.ok(created?.params && resumed);
  assert.equal(resumed.sessionId, "own");
  assert.equal(resumed.cwd, created.params.cwd);
  assert.deepEqual(resumed.mcpServers, created.params.mcpServers);
  assert.ok(resumed.mcpServers.length, "the thread keeps its tools");
  assert.deepEqual(resumed._meta, { claudeCode: { options: { promptSuggestions: false } } });
  const kept = { model: "small", effort: "low", mode: "bypassPermissions" };
  assert.deepEqual(switched.at(-1)?.settings, kept, "the user's settings must survive");
  assert.equal(switched.at(-1)?.predicting, false, "a turn must never pay for both");
  assert.equal(chat.chat().browserAccess, true);
  assert.equal(mode(), "bypassPermissions");

  await chat.finish("Three");
  assert.equal(chat.rows().filter((row) => row.event === "close").length, 1, "one restart");
  await choose({ mode: "agent" });
  await chat.finish("Four");
  await chat.suggested(["Own next step"]);
  assert.deepEqual(chat.prompted().at(-1)?.settings, kept);
  assert.equal(chat.rows().filter((row) => row.event === "initialize").length, 1);
});

test("a setting change never interrupts background work or an unsent thread", async (t) => {
  const chat = await claude(t);
  await chat.act({ type: "connect" });
  await t.waitFor(() => assert.equal(chat.chat().status, "ready"), wait);
  // Claude has nothing to resume before its first message.
  await choose({ mode: "off" });
  writeFileSync(chat.own + ".background", "");
  await chat.finish("One");
  await t.waitFor(() => assert.equal(chat.chat().workState?.background.length, 1), wait);
  await chat.finish("Two");
  assert.ok(!chat.rows().some((row) => row.event === "close"), "the work must keep running");
  assert.equal(chat.suggestions(), undefined);
  rmSync(chat.own + ".background");
  await chat.finish("Three");
  await t.waitFor(() => assert.ok(!chat.chat().workState?.background.length), wait);
  await chat.finish("Four");
  assert.deepEqual(
    chat.prompted().map((row) => row.predicting),
    [true, true, true, false],
  );
});

test("stopping a message during the restart never sends it", async (t) => {
  const chat = await claude(t);
  await chat.finish("One");
  await choose({ mode: "off" });
  writeFileSync(chat.own + ".held", "");
  t.after(() => rmSync(chat.own + ".held", { force: true }));
  await chat.submit("Two");
  await t.waitFor(() => assert.equal(chat.rows().at(-1)?.event, "resume"), wait);
  await chat.act({ type: "stop" });
  rmSync(chat.own + ".held");
  await t.waitFor(() => assert.equal(chat.chat().status, "ready"), wait);
  await chat.finish("Three");
  const texts = chat.prompted().map((row) => row.text);
  assert.deepEqual(texts, ["One", "Three"], "a stopped message must not reach the agent");
  assert.equal(chat.rows().filter((row) => row.event === "initialize").length, 1);
});

for (const problem of ["broken", "stuck"]) {
  test("a " + problem + " restart sends nothing, and the next message reconnects", async (t) => {
    const chat = await claude(t);
    await chat.finish("One");
    await chat.set("mode", "plan");
    await choose({ mode: "off" });
    writeFileSync(chat.own + "." + problem, "");
    await chat.submit("Two");
    await t.waitFor(() => {
      const stopped = chat.chat().status === "idle" || chat.prompted().length > 1;
      assert.ok(stopped, "the message is neither refused nor sent");
    }, wait);
    assert.equal(chat.prompted().length, 1, "an unconfirmed session must not get the message");
    assert.ok(!JSON.stringify(chat.client.views).includes("example-secret"));
    rmSync(chat.own + "." + problem);
    await chat.finish("Three");
    const starts = chat.rows().filter((row) => row.event === "initialize");
    assert.deepEqual(
      starts.map((row) => row.offered),
      [true, false],
    );
    assert.equal(chat.prompted().at(-1)?.predicting, false);
  });
}

test("only viewers can pick a supported model, and the choice survives a restart", async (t) => {
  await assert.rejects(pick("small", "registry-example"), /Claude or Codex/);
  await assert.rejects(pick("small", "registry-codex-acp"), /enabled agent/);
  await assert.rejects(pick(" "), /Choose a model/);
  await assert.rejects(
    requestRaw({ type: "preferences", changes: { promptSuggestions: { mode: "later" } } }),
    /Invalid workspace command/,
  );
  const choice = { mode: "model", provider: "codex", model: "small" } as const;
  await choose(choice);
  const chat = await conversation(t);
  await chat.act({ type: "connect" });
  await t.waitFor(() => assert.ok(chat.chat().workspaceTools?.enabled), wait);
  const reply = await chat.call(t, "tuki_settings_update", { promptSuggestions: { mode: "off" } });
  assert.ok(reply.error, "an agent must not change where conversations go");
  await restartAfter(0, { codexScript: "predictions.ts", codexFlag: log });
  assert.deepEqual((await connect()).views[0].preferences.promptSuggestions, choice);
});

test("Git suggestions send only the reviewed index to a separate tools-off model", async (t) => {
  const client = await connect();
  t.after(() => client.close());
  const project = mkdtempDisposableSync(join(tmpdir(), "tuki-orchard-"));
  t.after(() => project.remove());
  const root = project.path;
  const previous = client.views[0].selected;
  await client.request({ type: "addRoot", root });
  await t.waitFor(() => assert.notEqual(client.views.at(-1)!.selected, previous), wait);
  const threadId = client.views.at(-1)!.selected;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "topic");
  mkdirSync(join(root, ".github"), { recursive: true });
  writeFileSync(join(root, ".github", "pull_request_template.md"), "## Change");
  writeFileSync(join(root, "AGENTS.md"), "Use short titles");
  writeFileSync(join(root, "trails.txt"), "staged trail");
  git("add", "--", "trails.txt", "AGENTS.md", ".github/pull_request_template.md");
  writeFileSync(join(root, "trails.txt"), "unstaged trail");
  await client.request({
    type: "preferences",
    changes: {
      gitSuggestions: { mode: "model", provider: "codex", model: "git-text" },
    },
  });
  const review = await client.request({ type: "reviewSuggestion", threadId });
  assert.equal(prompts().length, 0);
  assert.match(review.context, /## Change/);
  assert.match(review.context, /Use short titles/);
  assert.match(review.context, /staged trail/);
  assert.doesNotMatch(review.context, /unstaged trail/);
  const send = () =>
    client.request({
      type: "suggestGit",
      threadId,
      revision: review.revision,
      kind: "pull",
    });
  // The requesting viewer must publish another viewer's edit while the model is busy.
  const editor = await connect(threadId);
  t.after(() => editor.close());
  const editDuringSuggestion = async () => {
    try {
      await t.waitFor(() => assert.ok(events().includes("new")), wait);
      const draft = "Keep this follow-up";
      await thread(editor, threadId).act({ type: "setDraft", draft });
      await t.waitFor(() => {
        const latest = client.views.findLast((view) => view.threads?.[threadId]);
        assert.equal(latest?.threads?.[threadId]?.draft, draft);
      }, wait);
      assert.equal(prompts().length, 0);
    } finally {
      writeFileSync(log + ".ready", "");
    }
  };
  writeFileSync(log + ".hold", "");
  const [suggestion] = await Promise.all([send(), editDuringSuggestion()]);
  assert.deepEqual(suggestion, {
    kind: "pull",
    title: "Update trails",
    body: "## Change\nUpdate trails",
  });
  assert.equal(prompts()[0]!.text, review.context);
  assert.equal(prompts()[0]!.settings.mode, "read-only");
  git("add", "--", "trails.txt");
  await assert.rejects(send(), /changed/);
  assert.equal(prompts().length, 1);
});
