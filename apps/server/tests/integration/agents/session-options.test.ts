import type { WorkspaceCommand, SessionPreview, ThreadAction } from "@tuki/protocol";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { peersDir } from "@tuki/testing/paths";
import {
  useServer,
  setupTarget,
  requiredChat,
  newThread,
  openThread,
  type Snapshot,
  connect,
  latestChat,
  primary,
  request,
  restartAfter,
  thread,
  rejectUnauthenticated,
} from "@tuki/testing/workspace-rpc";

useServer();

test("the picker gets configured built-ins on each viewer's first snapshot", async (t) => {
  assert.deepEqual(
    primary.views[0].builtinProviders,
    ["claude", "codex"],
    "Missing configured picker providers",
  );
  await restartAfter(0, { noAdapters: true });
  t.after(() => restartAfter(0));
  const web = await connect(undefined, true);
  for (const viewer of [primary, web]) {
    assert.deepEqual(viewer.views[0].builtinProviders, []);
    assert.deepEqual(viewer.views[0].agents, []);
  }
});

async function prepare(scenario: string) {
  const { root } = await request({ type: "projects" });
  const dataDir = mkdtempSync(join(root, scenario + "-"));
  const options = { dataDir, codexScript: "session-options.ts", codexFlag: scenario };
  await restartAfter(0, options);
  const threadId = primary.views[0].selected;
  const { act } = thread(primary, threadId);
  const setup = { instructions: "Draft", replace: false, directories: [] };
  // A blank thread otherwise prepares a session on provider change.
  await act({ type: "setSetup", target: await setupTarget(threadId), setup });
  await act({ type: "changeProvider", provider: "codex" });
  const command: Extract<WorkspaceCommand, { type: "sessionOptions" }> = {
    type: "sessionOptions",
    target: await setupTarget(threadId),
    threadId,
    directories: [],
  };
  const log = join(root, "requests.jsonl");
  if (existsSync(log)) unlinkSync(log);
  function trace() {
    return existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  }
  return { root, threadId, command, act, setup, trace, options };
}

async function rejectSetupWrite(options: { dataDir: string }, send: () => Promise<unknown>) {
  const db = new DatabaseSync(join(options.dataDir, "tuki.sqlite3"));
  try {
    db.exec(`CREATE TRIGGER reject_setup BEFORE UPDATE ON threads
      WHEN json_extract(NEW.data, '$.setupRevision') IS NOT json_extract(OLD.data, '$.setupRevision')
      BEGIN SELECT RAISE(ABORT, 'test setup write failed'); END;
      BEGIN IMMEDIATE;`);
    // Hold the writer lock while the viewer submits the change. The trigger
    // rejects the actual transaction once SQLite can acquire the lock.
    const result = send().catch((error: unknown) => error);
    await delay(40);
    db.exec("COMMIT");
    const failure = await result;
    assert.ok(failure && typeof failure === "object");
    const message =
      failure instanceof Error ? failure.message : "error" in failure ? failure.error : undefined;
    assert.ok(typeof message === "string");
    assert.match(message, /test setup write failed/);
    db.exec("DROP TRIGGER reject_setup");
  } finally {
    db.close();
  }
}

test("v1 legacy mode waits for the empty acknowledgement before applying a change", async (t) => {
  const { act, root, threadId, trace, command } = await prepare("v1-legacy");
  await act({ type: "clearSetup", target: command.target });
  const viewer = await connect(threadId, true);
  const value = (id: string) =>
    latestChat(viewer, threadId)?.options.find((o) => o.id === id)?.value;
  await act({ type: "connect" });
  await t.waitFor(() => assert.equal(value("mode"), "plan"), { timeout: 15000 });
  await act({ type: "setOption", configId: "fast", value: "true" });
  await t.waitFor(() => assert.equal(value("fast"), "true"), { timeout: 15000 });
  assert.equal(value("mode"), "plan", "Legacy approvals survive a settings refresh");
  const hold = join(root, "hold");
  writeFileSync(hold, "");
  try {
    await act({ type: "setOption", configId: "mode", value: "project-review" });
    await t.waitFor(() => assert.equal(trace().length, 4), { timeout: 15000 });
    await t.waitFor(() =>
      assert.equal(requiredChat(viewer, threadId).commands[0]?.name, "holding"),
    );
    await assert.rejects(
      thread(viewer, threadId).act({ type: "setOption", configId: "mode", value: "plan" }),
      /approval mode change is pending/,
    );
    assert.equal(value("mode"), "plan");
  } finally {
    unlinkSync(hold);
  }
  await t.waitFor(() => assert.equal(value("mode"), "project-review"), { timeout: 15000 });
  assert.equal(value("fast"), "true", "A mode acknowledgement keeps the latest settings");
  const mode = (modeId: string) => ({
    method: "session/set_mode",
    params: { sessionId: "fixture", modeId },
  });
  assert.deepEqual(trace().slice(1), [
    mode("plan"),
    {
      method: "session/set_config_option",
      params: { sessionId: "fixture", configId: "fast", type: "boolean", value: true },
    },
    mode("project-review"),
  ]);
  await act({ type: "submit", text: "Update options" });
  await t.waitFor(() => assert.equal(value("model"), "plus"), { timeout: 15000 });
  assert.equal(value("mode"), "plan", "Live settings keep the agent's latest legacy mode");
  assert.equal(value("fast"), "true");
  await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).status, "ready"));
  const revision = requiredChat(viewer, threadId).approvalRevision;
  assert.ok(revision);
  const full = { type: "confirmApproval", value: "agent-full-access", revision } as const;
  await assert.rejects(
    act({ type: "setOption", configId: "mode", value: full.value }),
    /Confirm full access/,
  );
  await act(full);
  await t.waitFor(() => assert.equal(value("mode"), full.value));
  assert.deepEqual(trace().at(-1), mode(full.value));
  // Legacy v1 reports modes separately. Its config refresh must preserve the warning.
  await act({ type: "setOption", configId: "model", value: "basic" });
  await t.waitFor(() => assert.equal(value("model"), "basic"));
  assert.equal(value("mode"), full.value);
  await act({ type: "disconnect" });
  await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).status, "idle"));
  await act({ type: "connect" });
  await t.waitFor(() => assert.equal(value("mode"), "plan"), { timeout: 15000 });
  assert.deepEqual(trace().at(-1), mode("plan"));
  assert.equal(trace().at(-2).method, "session/load");
  assert.equal(trace().at(-2).sessionId, "fixture");
  assert.equal(trace().at(-2).initial, undefined);
  await assert.rejects(act(full), /Review approvals/);
});

for (const version of ["v1", "v2"]) {
  test(
    version + " rejects private content in advisory settings before displaying it",
    async (t) => {
      const { command, threadId, trace } = await prepare(version + "-masked");
      await request({ type: "preloadModels", threadId, provider: "codex" });
      await t.waitFor(() => assert.equal(trace().length, 1), { timeout: 15000 });
      await assert.rejects(request(command), /Could not preview/);
      assert.equal(trace().length, 2);
      assert.deepEqual((await connect(threadId)).views[0].modelPreviews.providers, {});
      assert.ok(!JSON.stringify(primary.views).includes("tuki_secret_"));
    },
  );
  test(version + " discards disabled and superseded model previews across viewers", async (t) => {
    const { root, threadId, trace } = await prepare(version + "-catalog-registry");
    const observer = await connect(threadId, true);
    const id = "registry-example";
    const [agent] = await request({
      type: "saveAgent",
      id,
      revision: null,
      agent: {
        name: "Example",
        version: "1",
        command: [process.execPath, join(peersDir, "session-options.ts"), version + "-catalog"],
      },
    });
    assert.ok(agent?.revision);
    const read = { type: "preloadModels", threadId, provider: id } as const;
    const hold = join(root, "hold");
    writeFileSync(hold, "");
    let revision: string;
    try {
      await observer.request(read);
      await t.waitFor(() => assert.equal(trace()[0]?.method, "session/options"), {
        timeout: 15000,
      });
      const [disabled] = await request({
        type: "enable",
        id,
        revision: agent.revision,
        enabled: false,
      });
      assert.ok(disabled?.revision);
      await assert.rejects(observer.request(read), /enabled agent/);
      const [enabled] = await request({
        type: "enable",
        id,
        revision: disabled.revision,
        enabled: true,
      });
      assert.ok(enabled?.revision);
      revision = enabled.revision;
      await request(read);
      await t.waitFor(() => assert.equal(trace().length, 2), { timeout: 15000 });
    } finally {
      unlinkSync(hold);
    }
    const current = () =>
      observer.views.findLast((view) => view.modelPreviews)?.modelPreviews?.providers[id];
    await t.waitFor(() => assert.equal(current()?.revision, revision), { timeout: 15000 });
    assert.equal(
      observer.views.some((view) => view.modelPreviews?.providers[id]?.revision === agent.revision),
      false,
    );
    await request({ type: "enable", id, revision, enabled: false });
    await t.waitFor(() => assert.equal(current(), undefined));
    assert.deepEqual((await connect(threadId)).views[0].modelPreviews.providers, {});
    assert.deepEqual(
      trace().map(({ method }) => method),
      ["session/options", "session/options"],
    );
  });

  test(
    version + " preloads a shared advisory list without opening a session or blocking edits",
    async (t) => {
      const { act, root, threadId, trace, command } = await prepare(version + "-catalog");
      const observer = await connect(threadId, true);
      const read = { type: "preloadModels", threadId, provider: "codex" } as const;
      await assert.rejects(request({ ...read, threadId: "other" }), /Select this thread/);
      await assert.rejects(
        observer.request({ ...read, provider: "registry-disabled" }),
        /enabled agent/,
      );
      const hold = join(root, "hold");
      writeFileSync(hold, "");
      try {
        await request(read);
        await t.waitFor(() => assert.equal(trace()[0]?.method, "session/options"), {
          timeout: 15000,
        });
        await observer.request(read);
        await act({ type: "setDraft", draft: "Keep this draft" });
        await t.waitFor(() =>
          assert.ok(observer.views.some((v) => v.threads?.[threadId]?.draft === "Keep this draft")),
        );
      } finally {
        unlinkSync(hold);
      }
      for (const viewer of [primary, observer]) {
        const catalog = () => viewer.views.findLast((v) => v.modelPreviews)?.modelPreviews;
        await t.waitFor(() => assert.ok(catalog()?.providers.codex));
        assert.equal(catalog()?.workspace, root);
        assert.deepEqual(
          catalog()?.providers.codex?.options.map((o) => o.id),
          ["fast", "model", "reasoning_effort"],
        );
        assert.equal(requiredChat(viewer, threadId).status, "idle");
        assert.deepEqual(requiredChat(viewer, threadId).options, []);
        assert.deepEqual(requiredChat(viewer, threadId).commands, []);
      }
      const restored = (await connect(threadId)).views[0];
      assert.equal(restored.modelPreviews.providers.codex?.options[1]?.choices[2]?.id, "retired");
      assert.equal(restored.threads[threadId]?.sessionId ?? null, null);
      assert.deepEqual(
        trace().map(({ method }) => method),
        ["session/options"],
      );
      assert.equal(trace()[0].cwd, root);
      assert.deepEqual(trace()[0].additionalDirectories ?? [], []);
      assert.equal(trace()[0].servers, undefined);

      await act({ type: "clearSetup", target: command.target });
      const choose = (model: string) =>
        act({
          type: "selectModel",
          from: "codex",
          provider: "codex",
          handoff: false,
          model,
        });
      const chat = () => requiredChat(observer, threadId);
      const selected = () => chat().options.find((o) => o.id === "model")?.value;
      writeFileSync(hold, "");
      try {
        await choose("retired");
        await t.waitFor(
          () => {
            assert.equal(chat().pendingModel, "retired");
            assert.equal(chat().status, "ready");
            // Session readiness can arrive before the observer's initial options.
            assert.equal(selected(), "basic");
            assert.equal(trace()[2]?.method, "session/set_config_option");
          },
          { timeout: 15000 },
        );
        await assert.rejects(act({ type: "submit", text: "Keep this draft" }), {
          code: "modelPending",
          message: "Wait for model availability before sending.",
        });
        assert.equal(selected(), "basic");
      } finally {
        unlinkSync(hold);
      }
      await t.waitFor(() => assert.equal(chat().pendingModel, undefined));
      assert.equal(
        chat().status,
        "ready",
        version + " must preserve the session after a model rejection",
      );
      assert.match(chat().modelError ?? "", /Choose another model/);
      assert.equal(selected(), "basic");
      assert.doesNotMatch(JSON.stringify(observer.views), /private diagnostic|Agent stopped/);
      assert.equal(
        observer.views.some((view) =>
          view.entries?.changed.some(
            ([, entry]) => entry.type === "notice" && entry.text.includes("Choose another model"),
          ),
        ),
        false,
      );
      assert.equal((await connect(threadId)).views[0].threads[threadId]?.draft, "Keep this draft");
      const sendDraft = (expectedModel?: string) =>
        thread(observer, threadId).act({ type: "submit", expectedModel, text: "Keep this draft" });
      await assert.rejects(sendDraft("basic"), {
        code: "modelRequired",
        message: /Choose a model before sending/,
      });
      await choose("plus");
      await t.waitFor(() => assert.equal(selected(), "plus"));
      assert.equal(chat().modelError, undefined);
      await assert.rejects(sendDraft("basic"), { code: "modelChanged", message: /model changed/ });
      await assert.rejects(sendDraft(), /model changed/);
      assert.equal((await connect(threadId)).views[0].threads[threadId]?.draft, "Keep this draft");
      assert.deepEqual(
        trace().map(({ method }) => method),
        [
          "session/options",
          "session/new",
          "session/set_config_option",
          "session/set_config_option",
        ],
      );
      assert.deepEqual(
        trace()
          .slice(2)
          .map(({ params }) => params),
        ["retired", "plus"].map((value) => ({
          sessionId: "fixture",
          configId: "model",
          value,
          ...(version === "v2" ? { type: "id" } : {}),
        })),
      );
    },
  );

  test(
    version + " blocks send copy from another viewer during a model change and after rejection",
    async (t) => {
      const { root, act, threadId, trace, command } = await prepare(version + "-catalog-sharing");
      await act({ type: "setDraft", draft: "destination" });
      await act({ type: "clearSetup", target: command.target });
      const sender = await connect(threadId, true);
      const from = thread(
        sender,
        await openThread(t, sender, root, { provider: "claude", draft: "source" }),
      );
      await from.act({ type: "attachImages", images: [{ mimeType: "image/png", data: "QUJD" }] });
      const source = (await connect(from.threadId)).views[0].outbox.images;
      const copy = {
        type: "sendAttachments" as const,
        targetId: threadId,
        targetProvider: "codex",
        attachmentIds: [source[0]!.id],
      };
      const sendCopy = () => from.act({ ...copy, text: "wait for the new model" });
      const holdStart = join(root, "hold-start");
      const hold = join(root, "hold");
      const chat = () => requiredChat(primary, threadId);
      writeFileSync(holdStart, "");
      writeFileSync(hold, "");
      try {
        await act({
          type: "selectModel",
          from: "codex",
          provider: "codex",
          handoff: false,
          model: "retired",
        });
        await t.waitFor(() => assert.equal(trace()[0]?.method, "session/new"), { timeout: 15000 });
        await assert.rejects(sendCopy, /model availability/);
        unlinkSync(holdStart);
        await t.waitFor(() => {
          assert.equal(trace()[1]?.method, "session/set_config_option");
          assert.equal(chat().pendingModel, "retired");
          assert.equal(chat().status, "ready");
        });
        await assert.rejects(sendCopy, /model availability/);
        await assert.rejects(act({ type: "resumeQueue", revision: "" }), /model availability/);
        await from.act({ ...copy, text: null });
      } finally {
        if (existsSync(holdStart)) unlinkSync(holdStart);
        unlinkSync(hold);
      }
      await t.waitFor(() => assert.match(chat().modelError ?? "", /Choose another model/));
      await assert.rejects(sendCopy, /Choose a model/);
      await from.act({ ...copy, text: null });
      await act({ type: "setOption", configId: "model", value: "plus" });
      await t.waitFor(() =>
        assert.equal(chat().options.find((o) => o.id === "model")?.value, "plus"),
      );
      assert.deepEqual(
        trace().map((r) => r.method),
        ["session/new", "session/set_config_option", "session/set_config_option"],
      );
      const destination = (await connect(threadId)).views[0];
      assert.equal(destination.threads[threadId]?.draft, "destination");
      assert.deepEqual(destination.outbox.queue, []);
      assert.deepEqual(
        destination.outbox.images.map((image) => image.data),
        ["QUJD", "QUJD"],
      );
      assert.notEqual(destination.outbox.images[0]?.id, source[0]?.id);
      assert.deepEqual((await connect(from.threadId)).views[0].outbox.images, source);
    },
  );

  for (const scenario of ["unconfirmed", "mixedmodel"]) {
    test(version + " verifies direct model changes with " + scenario + " options", async (t) => {
      const { act, threadId, trace, command } = await prepare(version + "-" + scenario + "-direct");
      await act({ type: "clearSetup", target: command.target });
      const observer = await connect(threadId, true);
      const chat = () => requiredChat(observer, threadId);
      const selected = () => chat().options.find((o) => o.id === "model")?.value;
      await act({ type: "connect" });
      await t.waitFor(() => assert.equal(selected(), "basic"), { timeout: 15000 });
      await act({ type: "setOption", configId: "model", value: "plus" });
      await t.waitFor(() => {
        assert.equal(trace()[1]?.params.value, "plus");
        assert.equal(chat().pendingModel, undefined);
        if (scenario === "unconfirmed") {
          assert.match(chat().modelError ?? "", /did not confirm/);
          assert.equal(selected(), "basic");
        } else {
          assert.equal(selected(), "plus");
          assert.equal(chat().modelError, undefined);
        }
      });
      if (scenario === "mixedmodel") {
        await assert.rejects(act({ type: "submit", text: "Before startup" }), /model changed/);
      }
      assert.equal(chat().status, "ready");
      assert.equal(trace().length, 2);
    });
  }

  for (const invalid of ["malformedmodel", "nullmodel", "brokenmodel"]) {
    test(
      version + " does not treat malformed settings as a recoverable model rejection: " + invalid,
      async (t) => {
        const { act, threadId, trace, command } = await prepare(version + "-" + invalid);
        await act({ type: "clearSetup", target: command.target });
        const observer = await connect(threadId, true);
        const chat = () => requiredChat(observer, threadId);
        await act({ type: "connect" });
        await t.waitFor(
          () => assert.equal(chat().options.find((o) => o.id === "model")?.value, "basic"),
          { timeout: 15000 },
        );
        await act({ type: "setOption", configId: "model", value: "plus" });
        await t.waitFor(() => assert.equal(chat().status, "idle"));
        assert.equal(chat().modelError, undefined);
        assert.deepEqual(chat().options, []);
        assert.doesNotMatch(JSON.stringify(observer.views), /private diagnostic/);
        assert.deepEqual(trace().slice(1), [
          {
            method: "session/set_config_option",
            params: {
              sessionId: "fixture",
              configId: "model",
              value: "plus",
              ...(version === "v2" ? { type: "id" } : {}),
            },
          },
        ]);
      },
    );
  }

  for (const scenario of ["dropmode", "dropnotice"]) {
    const source = scenario === "dropmode" ? "a model reply" : "a settings notification";
    test(version + " stops when " + source + " drops the active full-access mode", async (t) => {
      const { act, threadId, trace, command } = await prepare(version + "-" + scenario);
      await act({ type: "clearSetup", target: command.target });
      const viewer = await connect(threadId, true);
      const chat = () => requiredChat(viewer, threadId);
      const mode = () => chat().options.find((o) => o.id === "mode")?.value;
      await act({ type: "connect" });
      await t.waitFor(() => assert.equal(mode(), "plan"), { timeout: 15000 });
      const revision = chat().approvalRevision;
      assert.ok(revision);
      await act({ type: "confirmApproval", value: "bypassPermissions", revision });
      await t.waitFor(() => assert.equal(mode(), "bypassPermissions"));
      const before = viewer.views.length;
      await act({ type: "setOption", configId: "model", value: "plus" });
      await t.waitFor(() => assert.equal(mode(), undefined), { timeout: 15000 });
      assert.equal(chat().status, "idle", "Missing mode must stop a full-access session");
      const changes = viewer.views.slice(before);
      assert.ok(
        changes.some((view) =>
          view.entries?.changed.some(
            ([, entry]) =>
              entry.type === "notice" && entry.text.includes("stopped reporting its approval mode"),
          ),
        ),
      );
      assert.ok(
        changes.every(
          ({ chat }) =>
            !chat || chat.status === "idle" || chat.options.some((option) => option.id === "mode"),
        ),
      );
      assert.deepEqual(
        trace().slice(1),
        [
          ["mode", "bypassPermissions"],
          ["model", "plus"],
        ].map(([configId, value]) => ({
          method: "session/set_config_option",
          params: {
            sessionId: "fixture",
            configId,
            value,
            ...(version === "v2" && { type: "id" }),
          },
        })),
      );
      const fresh = (await connect(threadId)).views[0].chat;
      assert.equal(fresh.status, "idle");
      assert.deepEqual(fresh.options, []);
      assert.equal(fresh.approvalRevision, undefined);
      assert.equal(fresh.workspaceTools, undefined);
    });
  }
  test(version + " full access requires a current review and expires on disconnect", async (t) => {
    const { act, root, threadId, trace, command } = await prepare(version + "-full");
    await act({ type: "clearSetup", target: command.target });
    const viewer = await connect(threadId, true);
    const other = thread(viewer, threadId);
    const chat = () => requiredChat(viewer, threadId);
    const mode = () => chat().options.find((option) => option.id === "mode");
    const value = version === "v2" ? "full-access" : "danger-full-access";
    await act({ type: "connect" });
    await t.waitFor(() => assert.equal(mode()?.value, "plan"), { timeout: 15000 });
    assert.deepEqual(
      mode()?.choices.map((c) => c.id),
      ["plan", value, "custom-review", "default"],
    );
    const revision = chat().approvalRevision;
    assert.ok(revision);
    const confirm = { type: "confirmApproval", value, revision } as const;
    await assert.rejects(
      act({ type: "setOption", configId: "mode", value }),
      /Confirm full access/,
    );
    await assert.rejects(
      act({ ...confirm, revision: "stale" }),
      /Review approvals/,
      version + " requires the current approval revision",
    );
    await assert.rejects(act({ ...confirm, value: "dontAsk" }), /available approval mode/);
    await assert.rejects(
      act({ ...confirm, value: "bypassPermissions" }),
      /available approval mode/,
    );
    assert.equal(trace().length, 1);
    const hold = join(root, "hold");
    writeFileSync(hold, "");
    try {
      await act(confirm);
      await t.waitFor(() => assert.equal(chat().pendingMode, value));
      assert.equal(mode()?.value, "plan");
      await assert.rejects(other.act(confirm), /approval mode change is pending/);
    } finally {
      unlinkSync(hold);
    }
    await t.waitFor(() => assert.equal(mode()?.value, value), { timeout: 15000 });
    assert.equal(chat().pendingMode, undefined);
    assert.notEqual(chat().approvalRevision, revision);
    await assert.rejects(other.act(confirm), /Review approvals/);
    assert.deepEqual(trace().slice(1), [
      {
        method: "session/set_config_option",
        params: {
          sessionId: "fixture",
          configId: "mode",
          value,
          ...(version === "v2" && { type: "id" }),
        },
      },
    ]);
    const liveRevision = chat().approvalRevision;
    assert.ok(liveRevision);
    await act({ type: "disconnect" });
    await t.waitFor(() => assert.equal(chat().status, "idle"));
    assert.equal(chat().approvalRevision, undefined);
    assert.equal(mode(), undefined);
    await assert.rejects(other.act({ ...confirm, revision: liveRevision }), /Review approvals/);
    assert.equal((await connect(threadId)).views[0].chat.approvalRevision, undefined);
  });
  test(
    version + " rejects conflicting startup modes before dispatching a queued prompt",
    async (t) => {
      const { act, threadId, trace, command } = await prepare(version + "-conflicting");
      await act({ type: "clearSetup", target: command.target });
      const viewer = await connect(threadId, true);
      await act({ type: "submit", text: "Review the draft" });
      await t.waitFor(
        () =>
          assert.ok(
            trace().length > 1 ||
              viewer.views.some((view) =>
                view.threads?.[threadId]?.agentFailure?.text.includes(
                  "did not confirm a safe approval mode",
                ),
              ),
          ),
        { timeout: 15000 },
      );
      assert.deepEqual(
        trace().map((r) => r.method),
        ["session/new"],
      );
      assert.ok(viewer.views.every((view) => !view.threads?.[threadId]?.sessionId));
      const saved = (await connect(threadId)).views[0];
      assert.equal(saved.chat.status, "idle");
      assert.equal(saved.chat.paused, true);
      assert.deepEqual(
        saved.outbox.queue.map((item) => item.text),
        ["Review the draft"],
      );
    },
  );

  test(version + " stops an unsolicited update with conflicting modes", async (t) => {
    const { act, root, threadId, trace, command } = await prepare(version + "-unsolicited");
    await act({ type: "clearSetup", target: command.target });
    const viewer = await connect(threadId, true);
    const hold = join(root, "hold");
    writeFileSync(hold, "");
    try {
      await act({ type: "submit", text: "First" });
      await t.waitFor(() => assert.equal(trace()[1]?.method, "session/prompt"), { timeout: 15000 });
      await t.waitFor(() => assert.equal(requiredChat(viewer, threadId).status, "working"), {
        timeout: 15000,
      });
      await act({ type: "submit", text: "Wait" });
    } finally {
      unlinkSync(hold);
    }
    await t.waitFor(
      () => {
        const chat = requiredChat(viewer, threadId);
        assert.ok(chat.status === "idle" || chat.options.filter((o) => o.id === "mode").length > 1);
      },
      { timeout: 15000 },
    );
    const saved = (await connect(threadId)).views[0];
    assert.equal(saved.chat.status, "idle", version + " conflicting update must stop the agent");
    assert.deepEqual(saved.chat.options, []);
    assert.equal(saved.chat.paused, true);
    assert.equal(saved.outbox.queue.at(-1)?.text, "Wait");
    assert.deepEqual(
      trace().map((r) => r.method),
      ["session/new", "session/prompt"],
    );
  });

  test(
    version + " persists a staged message before sending and waits for outstanding settings",
    async (t) => {
      const { act, root, threadId, trace, command, options } = await prepare(version + "-recover");
      await act({ type: "clearSetup", target: command.target });
      const observer = await connect(threadId, true);
      const chat = () => requiredChat(observer, threadId);
      const hold = join(root, "hold");
      const nextModel = { model: "plus" };
      const send = { type: "submit", text: "Follow-up", nextModel } as const;
      const db = new DatabaseSync(join(options.dataDir, "tuki.sqlite3"));
      t.after(() => db.close());
      writeFileSync(hold, "");
      try {
        await act({ type: "submit", text: "Current" });
        await t.waitFor(() => assert.equal(trace()[1]?.method, "session/prompt"), {
          timeout: 15000,
        });
        await act({
          type: "setNextModel",
          provider: "codex",
          sessionId: "fixture",
          selection: nextModel,
        });
        await act({ type: "setDraft", draft: send.text });
        db.exec(
          "CREATE TRIGGER reject_queue BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'queue write failed'); END;",
        );
        await assert.rejects(act(send), /queue write failed/);
        db.exec("DROP TRIGGER reject_queue");
        const restored = (await connect(threadId)).views[0];
        assert.deepEqual(restored.chat.nextModel, nextModel);
        assert.deepEqual(restored.outbox.queue, []);
        assert.equal(restored.threads[threadId]?.draft, send.text);
        await act(send);
        db.exec(`CREATE TRIGGER reject_dispatch BEFORE INSERT ON entries
        WHEN json_extract(NEW.data, '$.text') = 'Follow-up'
        BEGIN SELECT RAISE(ABORT, 'dispatch write failed'); END;`);
      } finally {
        unlinkSync(hold);
      }
      await t.waitFor(() => assert.equal(chat().paused, true), { timeout: 15000 });
      db.exec("DROP TRIGGER reject_dispatch");
      const snapshot = (await connect(threadId)).views[0];
      assert.equal(snapshot.chat.status, "ready");
      assert.deepEqual(
        snapshot.outbox.queue.map((q) => [q.text, q.nextModel]),
        [[send.text, nextModel]],
      );
      assert.equal(trace().length, 3);
      assert.equal(trace()[2].params.value, "plus");
      const revision = chat().approvalRevision;
      assert.ok(revision);
      writeFileSync(hold, "");
      try {
        await act({ type: "setOption", configId: "model", value: "basic" });
        await t.waitFor(() => assert.equal(trace()[3]?.params.value, "basic"));
        await act({ type: "resumeQueue", revision: snapshot.outbox.queueRevision! });
        await t.waitFor(() => assert.equal(chat().applyingModel, true));
        await assert.rejects(
          act({ type: "resumeQueue", revision: snapshot.outbox.queueRevision! }),
          /queued model change/,
        );
        await assert.rejects(
          act({ type: "rewindThread", cursorId: "previous" }),
          /queued model change/,
        );
        await assert.rejects(
          act({
            type: "setNextModel",
            provider: "codex",
            sessionId: "fixture",
            selection: nextModel,
          }),
          /queued model change/,
        );
        await assert.rejects(
          act({ type: "removeQueued", id: snapshot.outbox.queue[0]!.id }),
          /queued model change/,
        );
        assert.equal(trace().length, 4);
      } finally {
        unlinkSync(hold);
      }
      await t.waitFor(() => assert.equal(trace().at(-1)?.params.prompt?.[0]?.text, send.text), {
        timeout: 15000,
      });
      assert.deepEqual(
        trace()
          .slice(2)
          .map(({ params }) => params.value ?? params.prompt[0].text),
        ["plus", "basic", "plus", send.text],
      );
      await t.waitFor(() => assert.equal(chat().status, "ready"));
      await assert.rejects(
        act({ type: "confirmApproval", value: "custom-review", revision }),
        /Review approvals/,
      );
      assert.equal(chat().applyingModel, undefined);
    },
  );

  test(version + " drops an unsent model choice withdrawn by the agent", async (t) => {
    const { act, root, threadId, trace, command } = await prepare(version + "-dropmodel");
    await act({ type: "clearSetup", target: command.target });
    const viewer = await connect(threadId, true);
    const chat = () => requiredChat(viewer, threadId);
    const hold = join(root, "hold");
    writeFileSync(hold, "");
    try {
      await act({ type: "submit", text: "First" });
      await t.waitFor(() => assert.equal(trace()[1]?.method, "session/prompt"), { timeout: 15000 });
      await act({
        type: "setNextModel",
        provider: "codex",
        sessionId: "fixture",
        selection: { model: "plus" },
      });
      await t.waitFor(() => assert.equal(chat().nextModel?.model, "plus"));
    } finally {
      unlinkSync(hold);
    }
    await t.waitFor(() => assert.equal(chat().status, "ready"), { timeout: 15000 });
    assert.equal(
      chat().options.some((o) => o.id === "model"),
      false,
    );
    assert.equal(chat().nextModel, undefined);
    assert.ok(
      viewer.views.some((v) =>
        v.entries?.changed.some(
          ([, e]) => e.type === "notice" && e.text.includes("Choose a model again"),
        ),
      ),
    );
    await act({ type: "submit", text: "Second" });
    await t.waitFor(() => assert.equal(trace()[2]?.params.prompt?.[0]?.text, "Second"));
  });

  for (const scenario of ["queued", "reordered", "unconfirmed", "rejected"]) {
    test(
      version + " binds next-message settings to the intended prompt, " + scenario,
      async (t) => {
        const { act, root, threadId, trace, command, options } = await prepare(
          version + "-" + scenario,
        );
        await act({ type: "clearSetup", target: command.target });
        const observer = await connect(threadId, true);
        const reordered = scenario === "reordered";
        const hold = join(root, "hold");
        const nextModel = { model: "plus", effort: "high" };
        const choose = {
          type: "setNextModel",
          provider: "codex",
          sessionId: "fixture",
          selection: nextModel,
        } as const;
        writeFileSync(hold, "");
        try {
          await act({ type: "submit", text: "Current" });
          await t.waitFor(() => assert.equal(trace()[1]?.method, "session/prompt"), {
            timeout: 15000,
          });
          await act({ type: "submit", text: "Earlier" });
          await assert.rejects(act({ ...choose, sessionId: "old" }), /session changed/);
          await assert.rejects(
            act({ ...choose, selection: { model: "missing" } }),
            /available model/,
          );
          await assert.rejects(
            act({ ...choose, selection: { model: "plus", effort: "missing" } }),
            /available effort/,
          );
          await act(choose);
          await t.waitFor(() =>
            assert.deepEqual(requiredChat(observer, threadId).nextModel, nextModel),
          );
          await assert.rejects(act({ type: "submit", text: "Stale" }), {
            code: "nextModelChanged",
            message: /next model changed/,
          });
          await act({ type: "submit", text: "Next", nextModel });
          const snapshot = (await connect(threadId)).views[0];
          assert.equal(snapshot.chat.nextModel, undefined);
          if (reordered) {
            const order = snapshot.outbox.queue.map((q) => q.id);
            await act({ type: "moveQueued", id: order[1]!, beforeId: order[0]!, order });
          } else
            assert.deepEqual(
              snapshot.outbox.queue.map((q) => [q.text, q.nextModel]),
              [
                ["Earlier", { model: "basic", effort: "low" }],
                ["Next", nextModel],
              ],
              version + " saves settings on the intended queued message",
            );
          assert.equal(trace().length, 2);
        } finally {
          unlinkSync(hold);
        }
        const success = scenario === "queued" || reordered;
        await t.waitFor(
          () => {
            const state = requiredChat(observer, threadId);
            assert.equal(state.status, "ready");
            assert.equal(state.paused, !success);
            assert.equal(
              trace().at(-1)?.params.prompt?.[0]?.text,
              success ? (reordered ? "Earlier" : "Next") : undefined,
            );
          },
          { timeout: 15000 },
        );
        assert.deepEqual(
          trace()
            .slice(1)
            .map(({ method, params }) => [
              method,
              params.sessionId,
              params.configId ?? params.prompt[0].text,
              params.value,
            ]),
          [
            ["session/prompt", "fixture", "Current", undefined],
            ...(!reordered ? [["session/prompt", "fixture", "Earlier", undefined]] : []),
            ["session/set_config_option", "fixture", "model", "plus"],
            ...(success
              ? [
                  ["session/set_config_option", "fixture", "reasoning_effort", "high"],
                  ["session/prompt", "fixture", "Next", undefined],
                  ...(reordered
                    ? [
                        ["session/set_config_option", "fixture", "model", "basic"],
                        ["session/set_config_option", "fixture", "reasoning_effort", "low"],
                        ["session/prompt", "fixture", "Earlier", undefined],
                      ]
                    : []),
                ]
              : []),
          ],
        );
        const saved = (await connect(threadId)).views[0];
        assert.deepEqual(
          saved.outbox.queue.map((q) => q.text),
          success ? [] : ["Next"],
        );
        if (!success) {
          assert.equal(saved.chat.paused, true);
          await restartAfter(0, options);
          const reopened = (await connect(threadId)).views[0];
          assert.equal(reopened.chat.paused, true);
          assert.deepEqual(reopened.outbox.queue, saved.outbox.queue);
          assert.equal(trace().length, 4);
        }
      },
    );
  }

  test(version + " releases a mode change rejected by the local settings queue", async (t) => {
    const { act, root, threadId, trace, command } = await prepare(version + "-live");
    await act({ type: "clearSetup", target: command.target });
    const viewer = await connect(threadId, true);
    const option = (id: string) =>
      latestChat(viewer, threadId)?.options.find((o) => o.id === id)?.value;
    await act({ type: "connect" });
    await t.waitFor(() => assert.equal(option("mode"), "plan"), { timeout: 15000 });
    const hold = join(root, "hold");
    const change: ThreadAction = { type: "setOption", configId: "mode", value: "custom-review" };
    const fast = (value: string) => act({ type: "setOption", configId: "fast", value });
    writeFileSync(hold, "");
    try {
      await fast("true");
      await t.waitFor(() => assert.equal(trace()[1]?.params.configId, "fast"), { timeout: 15000 });
      // The first write is at the adapter. Fill all four waiting command slots.
      for (const value of ["false", "true", "false", "true"]) await fast(value);
      await act(change);
      await t.waitFor(
        () =>
          assert.ok(
            viewer.views.some((view) =>
              view.entries?.changed.some(
                ([, entry]) =>
                  entry.type === "notice" && entry.text.includes("Unable to change settings"),
              ),
            ),
          ),
        { timeout: 15000 },
      );
      assert.equal(option("mode"), "plan");
      await act({ type: "setOption", configId: "model", value: "plus" });
      await t.waitFor(() =>
        assert.match(requiredChat(viewer, threadId).modelError ?? "", /Choose another model/),
      );
      assert.equal(requiredChat(viewer, threadId).pendingModel, undefined);
      assert.equal(option("model"), "basic");
    } finally {
      unlinkSync(hold);
    }
    await t.waitFor(() => assert.equal(trace().length, 6), { timeout: 15000 });
    assert.deepEqual(
      trace()
        .slice(1)
        .map((item) => item.params.configId),
      Array(5).fill("fast"),
    );
    await thread(viewer, threadId).act(change);
    await t.waitFor(() => assert.equal(option("mode"), "custom-review"), { timeout: 15000 });
    assert.equal(option("fast"), "true");
    assert.equal(trace().length, 7);
    assert.equal(trace()[6].params.configId, "mode");
    assert.equal(trace()[6].params.value, "custom-review");
    await act({ type: "setOption", configId: "model", value: "plus" });
    await t.waitFor(() => assert.equal(option("model"), "plus"));
    assert.equal(requiredChat(viewer, threadId).modelError, undefined);
    assert.equal(trace()[7].params.configId, "model");
    assert.equal(trace()[7].params.value, "plus");
  });

  for (const scenario of ["mismatched", "missing", "duplicate", "withdrawn"]) {
    test(version + " stops on a " + scenario + " mode confirmation", async (t) => {
      const { act, root, threadId, trace, command } = await prepare(version + "-" + scenario);
      await act({ type: "clearSetup", target: command.target });
      const viewer = await connect(threadId, true);
      const mode = (chat: ReturnType<typeof latestChat>) =>
        chat?.options.find((o) => o.id === "mode")?.value;
      await act({ type: "connect" });
      await t.waitFor(() => assert.equal(mode(latestChat(viewer, threadId)), "plan"), {
        timeout: 15000,
      });
      await assert.rejects(
        act({ type: "setOption", configId: "mode", value: "bypassPermissions" }),
        /Confirm full access/,
      );
      const hold = join(root, "hold");
      writeFileSync(hold, "");
      try {
        await act({ type: "setOption", configId: "mode", value: "custom-review" });
        await t.waitFor(() => assert.equal(trace()[1]?.method, "session/set_config_option"), {
          timeout: 15000,
        });
        if (version === "v1" && scenario === "mismatched") {
          await t.waitFor(() =>
            assert.equal(requiredChat(viewer, threadId).commands[0]?.name, "holding"),
          );
          assert.equal(mode(latestChat(viewer, threadId)), "plan");
        }
        await assert.rejects(
          thread(viewer, threadId).act({ type: "setOption", configId: "mode", value: "default" }),
          /approval mode change is pending/,
        );
      } finally {
        unlinkSync(hold);
      }
      // Observe the first replacement, including a mistakenly accepted fallback.
      await t.waitFor(() => assert.notEqual(mode(latestChat(viewer, threadId)), "plan"), {
        timeout: 15000,
      });
      assert.deepEqual(trace().slice(1), [
        {
          method: "session/set_config_option",
          params: {
            sessionId: "fixture",
            configId: "mode",
            value: "custom-review",
            ...(version === "v2" && { type: "id" }),
          },
        },
      ]);
      for (const chat of [
        requiredChat(viewer, threadId),
        (await connect(threadId)).views[0].chat,
      ]) {
        assert.equal(chat.status, "idle", version + " " + scenario + " mode must stop the agent");
        assert.deepEqual(chat.options, []);
      }
      assert.ok(
        viewer.views.some((view) =>
          view.entries?.changed.some(
            ([, entry]) =>
              entry.type === "notice" &&
              entry.text.includes("did not confirm a safe approval mode"),
          ),
        ),
      );
    });
  }
  test(version + " shares another chat's folder only after project promotion", async (t) => {
    const { threadId, command, setup, trace } = await prepare(version + "-scratch");
    const editor = await connect(threadId, true);
    await request({ type: "newScratch", provider: null, draft: "Outline" });
    await t.waitFor(() => assert.notEqual(primary.views.at(-1)!.selected, threadId));
    const scratch = primary.views.at(-1)!.selected;
    const directories = [(await setupTarget(scratch)).workspace];
    const preview = () => editor.request({ ...command, directories });
    const save = () =>
      thread(editor, threadId).act({
        type: "setSetup",
        target: command.target,
        setup: { ...setup, directories },
      });
    await assert.rejects(preview(), /Turn this conversation into a project/);
    await assert.rejects(save(), /Turn this conversation into a project/);
    assert.deepEqual(trace(), []);
    assert.deepEqual((await connect(threadId)).views[0].threads[threadId]?.setup?.directories, []);
    await request({ type: "promoteScratch", threadId: scratch, name: "Outline" });
    await preview();
    assert.deepEqual(
      trace().map((call) => [call.method, call.additionalDirectories]),
      [["session/options", directories]],
    );
    await save();
    assert.deepEqual(
      (await connect(threadId)).views[0].threads[threadId]?.setup?.directories,
      directories,
    );
  });

  for (const type of ["setSetup", "clearSetup", "changeProvider"] as const) {
    test(version + " keeps committed grants when SQLite rejects " + type, async (t) => {
      const { threadId, command, act, setup, trace, options } = await prepare(version + "-" + type);
      const extra = join(options.dataDir, "shared");
      mkdirSync(extra);
      await request({ type: "addRoot", root: extra });
      await act({ type: "selectThread" });
      const initial = [{ configId: "model", value: "plus" }];
      const server = {
        name: "committed",
        command: join(extra, "fixture-only"),
        args: ["--index"],
        env: [{ name: "SCOPE", value: "docs" }],
        _meta: { "test/revision": 3 },
      };
      const saved = {
        ...setup,
        instructions: "",
        directories: [extra],
        initial: JSON.stringify(initial),
        servers: JSON.stringify([type === "setSetup" ? { ...server, type: "stdio" } : server]),
      };
      await act({ type: "setSetup", target: command.target, setup: saved });
      const target = await setupTarget(threadId);
      await act({ type: "connect" });
      await t.waitFor(() => assert.equal(requiredChat(primary, threadId).status, "ready"), {
        timeout: 15000,
      });
      const second = await connect(threadId, true);
      const attempted = {
        ...setup,
        instructions: "Rejected",
        servers: JSON.stringify([{ ...server, name: "rejected" }]),
      };
      const action =
        type === "setSetup"
          ? { type, target, setup: attempted }
          : type === "clearSetup"
            ? { type, target }
            : { type, provider: "claude" };
      await rejectSetupWrite(options, () => act(action));
      function check(view: Snapshot) {
        const current = view.threads[threadId];
        assert.ok(current);
        assert.equal(current.provider, "codex");
        assert.equal(current.setupRevision, target.revision);
        assert.deepEqual(current.setup, saved);
      }
      const live = (await connect(threadId, true)).views[0];
      check(live);
      assert.equal(live.chat.status, "ready");
      assert.equal(live.threads[threadId]?.sessionId, "fixture");
      // The original dialog is still current. An unrelated write must not
      // persist anything from the failed edit.
      await second.request({ ...command, target });
      await thread(second, threadId).act({ type: "setDraft", draft: "Unrelated" });
      await restartAfter(0, options);
      const reopened = await connect(threadId);
      check(reopened.views[0]);
      assert.equal(reopened.views[0].threads[threadId]?.draft, "Unrelated");
      await thread(reopened, threadId).act({ type: "connect" });
      await t.waitFor(() => assert.equal(requiredChat(reopened, threadId).status, "ready"), {
        timeout: 15000,
      });
      assert.deepEqual(
        trace().map((r) => r.method),
        ["session/new", "session/options", "session/new"],
      );
      const started = trace()[2];
      assert.deepEqual(started.additionalDirectories, [extra]);
      assert.deepEqual(started.servers, [version === "v1" ? server : { ...server, type: "stdio" }]);
      assert.deepEqual(
        started.initial,
        version === "v1" ? initial : [{ ...initial[0], type: "id" }],
      );
    });
  }
  test(
    version + " discovers advisory settings for the selected folders without creating a session",
    async () => {
      const { root, threadId, command, act, setup, trace } = await prepare(version);
      const extra = join(root, version + "-extra");
      mkdirSync(extra);
      await rejectUnauthenticated(command);
      await assert.rejects(
        request({ ...command, target: { ...command.target, provider: "claude" } }),
        /agent changed/,
      );
      await assert.rejects(request({ ...command, handoffPosition: 5 }), /agent changed/);
      await assert.rejects(request({ ...command, directories: [extra] }), /Open this folder/);
      await assert.rejects(
        act({
          type: "setSetup",
          target: command.target,
          setup: { ...setup, directories: [extra] },
        }),
        /Open this folder/,
      );
      await request({ type: "addRoot", root: extra });
      await act({ type: "selectThread" });
      for (const directories of [[root], [extra, extra]]) {
        await assert.rejects(request({ ...command, directories }), /only once/);
      }
      assert.deepEqual(trace(), []);
      const second = await connect(threadId, true);
      const preview: SessionPreview = await second.request({ ...command, directories: [extra] });
      assert.deepEqual(
        preview.options.map((o) => o.id),
        ["fast", "model", "mode"],
      );
      assert.equal(preview.options[0]?.boolean, true);
      assert.equal(preview.options[1]?.choices[1]?.group, "Standard");
      assert.deepEqual(
        preview.options[2]?.choices.map((o) => o.id),
        ["plan"],
      );
      assert.deepEqual(
        preview.commands.map((c) => c.name),
        version === "v2" ? ["tidy", "outline"] : [],
      );
      assert.equal(preview.legacyMode, version === "v1" ? "plan" : null);
      const snapshot = (await connect(threadId)).views[0];
      assert.deepEqual(snapshot.chat.commands, []);
      assert.deepEqual(snapshot.chat.options, []);
      assert.ok(snapshot.threads[threadId]?.setup);
      assert.equal(snapshot.threads[threadId].setup.instructions, setup.instructions);
      assert.equal(snapshot.threads[threadId].sessionId ?? null, null);
      await second.request(newThread(root, { provider: "claude" }));
      await assert.rejects(second.request(command), /Select this thread/);
      const calls = trace();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, "session/options");
      assert.equal(calls[0].sessionId ?? null, null);
      assert.equal(calls[0].cwd, root);
      assert.deepEqual(calls[0].additionalDirectories, [extra]);
      assert.equal(calls[0].initial, undefined);
    },
  );
  test(version + " gates discovery and protects adapter errors", async () => {
    for (const [scenario, reason] of [
      ["unavailable", /does not offer/],
      ["single", /does not support additional/],
      ["private", /^Could not preview settings from this agent\.$/],
    ]) {
      const { command, root, trace, act } = await prepare(version + "-" + scenario);
      if (scenario === "single") {
        const extra = join(root, version + "-single-extra");
        mkdirSync(extra);
        await request({ type: "addRoot", root: extra });
        await act({ type: "selectThread" });
        command.directories = [extra];
      }
      await assert.rejects(request(command), { message: reason });
      assert.deepEqual(
        trace().map((r) => r.method),
        scenario === "private" ? ["session/options"] : [],
      );
    }
  });
  test(
    version + " rejects stale results and setup writes after a second viewer changes the agent",
    async (t) => {
      const { root, threadId, command, act, setup, trace } = await prepare(version + "-stale");
      const web = await connect(threadId, true);
      const hold = join(root, "hold");
      writeFileSync(hold, "");
      const pending = assert.rejects(request(command), /agent changed/);
      try {
        await t.waitFor(() => assert.equal(trace()[0]?.method, "session/options"), {
          timeout: 10000,
        });
        await thread(web, threadId).act({ type: "changeProvider", provider: "claude" });
      } finally {
        unlinkSync(hold);
      }
      await pending;
      await assert.rejects(act({ type: "clearSetup", target: command.target }), /agent changed/);
      await assert.rejects(
        act({
          type: "setSetup",
          target: command.target,
          setup: { ...setup, instructions: "Stale" },
        }),
        /agent changed/,
      );
      assert.equal(
        (await connect(threadId)).views[0].threads[threadId]?.setup?.instructions,
        "Draft",
      );
    },
  );
}

test("an agent's rejected provider switch leaves the original setup target usable", async (t) => {
  const { threadId, act, command, options, root } = await prepare("v2-tool");
  await act({ type: "clearSetup", target: command.target });
  const target = await setupTarget(threadId);
  const owner = await connect(threadId);
  const id = await openThread(t, owner, root, { provider: "claude" });
  const agent = thread(owner, id);
  const tools = await t.waitFor(
    () => {
      const chat = requiredChat(owner, id);
      assert.ok(chat.workspaceTools);
      return chat.workspaceTools;
    },
    { timeout: 15000 },
  );
  await agent.access(true, tools.revision);
  const change = () => agent.call(t, "tuki_thread_configure", { threadId, provider: "claude" });
  await rejectSetupWrite(options, change);
  assert.deepEqual(await setupTarget(threadId), target);
  assert.equal((await change()).provider, "claude");
  await restartAfter(0, options);
  const switched = await setupTarget(threadId);
  assert.equal(switched.provider, "claude");
  assert.notEqual(switched.revision, target.revision);
});

for (const [reason, description, expected] of [
  ["nostdio", "an agent without stdio support", "does not support MCP stdio"],
  ["relative", "a relative command path", "absolute path for the MCP stdio command"],
] as const) {
  test("v2 blocks MCP startup for " + description, async (t) => {
    const { threadId, act, command, trace, root } = await prepare("v2-" + reason);
    const server = {
      name: "docs",
      command: reason === "relative" ? "fixture-only" : join(root, "fixture-only"),
      args: [],
      env: [],
    };
    await act({
      type: "setSetup",
      target: command.target,
      setup: {
        instructions: "",
        replace: false,
        directories: [],
        servers: JSON.stringify([server]),
      },
    });
    const before = primary.views.length;
    await act({ type: "connect" });
    await t.waitFor(
      () =>
        assert.ok(
          primary.views
            .slice(before)
            .some((v) => v.threads?.[threadId]?.agentFailure?.text.includes(expected)),
        ),
      { timeout: 15000 },
    );
    assert.equal(requiredChat(primary, threadId).status, "idle");
    assert.deepEqual(trace(), []);
  });
}

test("MCP errors identify the entry without exposing its values or saving a partial change", async () => {
  const { threadId, command, act, setup } = await prepare("v1-mcpcheck");
  const secret = "private-fixture";
  const docs = { name: "docs", type: "http", url: "https://example.org/mcp" };
  const save = (servers: unknown) =>
    act({
      type: "setSetup",
      target: command.target,
      setup: { ...setup, servers: JSON.stringify(servers) },
    });
  for (const [entry, problem] of [
    [1, "object"],
    [{}, "name"],
    [docs, "unique"],
    [{ ...docs, name: "tuki" }, "reserved"],
    [{ ...docs, name: secret, url: "nope" }, "URL"],
    [{ ...docs, name: "extra", url: "https://" + secret + "@example.org" }, "URL"],
    [{ ...docs, name: "extra", headers: [secret] }, "headers"],
    [{ ...docs, name: "extra", headers: null }, "headers"],
    [{ ...docs, name: "extra", headers: {}, command: secret, args: [], env: [] }, "headers"],
    [{ name: "extra", command: secret, args: {} }, "args"],
    [{ name: "extra", command: secret, args: null }, "args"],
    [{ name: "extra", command: secret, env: null }, "env"],
    [{ name: "extra", command: secret, env: { TOKEN: secret } }, "env"],
    [{ name: "extra", type: "unknown", command: secret }, "type"],
  ] as const) {
    await assert.rejects(save([docs, entry]), (error: Error) => {
      assert.match(error.message, new RegExp("MCP server 2.*" + problem));
      assert.ok(!error.message.includes(secret));
      return true;
    });
  }
  await assert.rejects(save({ mcpServers: {} }), /JSON array/);
  await assert.rejects(
    act({
      type: "setSetup",
      target: command.target,
      setup: {
        ...setup,
        servers: '[{"name":"docs","command":"first","command":"second","args":[],"env":[]}]',
      },
    }),
    /MCP server 1.*repeated/,
  );
  assert.deepEqual(await setupTarget(threadId), command.target);
});

for (const version of ["v1", "v2"]) {
  test(version + " accepts the HTTP placeholder and omitted stdio lists", async (t) => {
    const { threadId, command, act, root, trace } = await prepare(version + "-mcplists");
    const docs = {
      name: "docs",
      type: "http",
      url: "https://example.org/mcp",
    };
    const local = { name: "local", command: join(root, "fixture-only") };
    await act({
      type: "setSetup",
      target: command.target,
      setup: {
        instructions: "",
        replace: false,
        directories: [],
        servers: JSON.stringify([docs, local]),
      },
    });
    await act({ type: "connect" });
    await t.waitFor(() => assert.equal(requiredChat(primary, threadId).status, "ready"), {
      timeout: 15000,
    });
    // Tuki's own workspace server precedes the list in v1 and follows it in v2.
    const servers = trace().find((call) => call.method === "session/new").servers;
    assert.deepEqual(
      servers.filter((server: { name: string }) => server.name !== "tuki"),
      [
        { name: docs.name, type: "http", ...(version === "v1" && { headerCount: 0 }) },
        version === "v1" ? { ...local, args: [], env: [] } : { ...local, type: "stdio" },
      ],
    );
  });
}

test("a stale setup cannot overwrite, clear, or preview new choices and unsafe modes never persist", async () => {
  const { threadId, command, act, setup } = await prepare("v2-revision");
  const { target } = command;
  const second = thread(await connect(threadId, true), threadId);
  const initial = JSON.stringify([{ configId: "model", value: "plus" }]);
  const updated = { ...setup, initial };
  for (const options of [
    [{ configId: "mode", value: "bypassPermissions" }],
    [{ configId: "mode", value: "agent-full-access" }],
    [{ configId: "mode", value: "full-access" }],
    [{ configId: "mode", value: "danger-full-access" }],
    [{ configId: "mode", type: "boolean", value: true }],
    [
      { configId: "model", value: "first" },
      { configId: "model", value: "second" },
    ],
  ]) {
    await assert.rejects(
      act({ type: "setSetup", target, setup: { ...setup, initial: JSON.stringify(options) } }),
      /Check initial/,
    );
  }
  await assert.rejects(
    act({ type: "clearSetup", target: { ...target, workspace: "elsewhere" } }),
    /thread or agent changed/,
  );
  await second.act({ type: "setSetup", target, setup: updated });
  await assert.rejects(act({ type: "setSetup", target, setup }), /settings changed/);
  await assert.rejects(act({ type: "clearSetup", target }), /settings changed/);
  await assert.rejects(request(command), /settings changed/);
  const snapshot = async () => (await connect(threadId)).views[0].threads[threadId];
  assert.equal((await snapshot())?.setup?.initial, initial);
  await second.act({ type: "changeProvider", provider: "claude" });
  const switched = await snapshot();
  assert.ok(switched?.setup);
  assert.equal(switched.setup.initial, null);
  assert.equal(switched.setup.instructions, setup.instructions);
  assert.equal(switched.provider, "claude");
});

test("new threads confirm the scoped model, effort and approvals before delivery", async (t) => {
  const { root, trace } = await prepare("v1-picker");
  const settings = { provider: "codex", value: "high" };
  const defaults = {
    effort: settings,
    approvals: { provider: "codex", value: "plan" },
  };
  await request({
    type: "setProjectProvider",
    root,
    provider: "codex",
    model: "plus",
  });
  await request({
    type: "setThreadDefaults",
    root: null,
    expected: {},
    defaults: { effort: { provider: "codex", value: "low" } },
  });
  await request({ type: "setThreadDefaults", root, expected: {}, defaults });
  const viewer = await connect();
  const id = await viewer.request(newThread(root, { draft: "Check settings" }));
  const value = (key: string) => latestChat(viewer, id)?.options.find((o) => o.id === key)?.value;
  await t.waitFor(
    () => {
      assert.equal(value("model"), "plus");
      assert.equal(value("reasoning_effort"), "high");
      assert.equal(value("mode"), "plan");
    },
    { timeout: 20000 },
  );
  assert.equal(trace().filter((r) => r.method === "session/prompt").length, 0);
  await thread(viewer, id).act({
    type: "submit",
    text: "Check settings",
    expectedModel: "plus",
  });
  await t.waitFor(
    () => assert.equal(trace().filter((r) => r.method === "session/prompt").length, 1),
    { timeout: 15000 },
  );
  await request({
    type: "setThreadDefaults",
    root,
    expected: defaults,
    defaults: { effort: settings },
  });
  await request({
    type: "setProjectProvider",
    root,
    provider: "codex",
    model: "retired",
  });
  const other = await viewer.request(newThread(root, { draft: "Keep this draft" }));
  await t.waitFor(() => assert.match(latestChat(viewer, other)?.modelError ?? "", /model/i), {
    timeout: 15000,
  });
  await assert.rejects(thread(viewer, other).act({ type: "submit", text: "Keep this draft" }));
  assert.equal((await connect(other)).views[0].threads[other]?.draft, "Keep this draft");
  assert.equal(trace().filter((r) => r.method === "session/prompt").length, 1);
});

test("new host threads confirm Auto review before sending and respect a saved account choice after restart", async (t) => {
  const { root, trace, options } = await prepare("v1-live-automatic");
  const open = (parentId: string | null = null) =>
    request(newThread(root, { provider: "codex", parentId, draft: "Draft" }));
  const mode = (id: string) => latestChat(primary, id)?.options.find((o) => o.id === "mode")?.value;
  const changes = () => trace().filter((row) => row.method === "session/set_config_option");
  const hold = join(root, "hold");
  writeFileSync(hold, "");
  const id = await open();
  try {
    await t.waitFor(() => assert.equal(changes().length, 1), {
      timeout: 15000,
    });
    assert.equal(changes()[0].params.configId, "mode");
    assert.equal(changes()[0].params.value, "agent");
    assert.equal(mode(id), "plan");
    await assert.rejects(
      thread(primary, id).act({ type: "submit", text: "Draft" }),
      /confirm|pending|wait/i,
    );
    assert.ok(!trace().some((row) => row.method === "session/prompt"));
  } finally {
    unlinkSync(hold);
  }
  await t.waitFor(() => assert.equal(mode(id), "agent"));
  const { act } = thread(primary, id);
  await act({ type: "submit", text: "Draft", expectedModel: "basic" });
  await t.waitFor(() =>
    assert.equal(trace().filter((row) => row.method === "session/prompt").length, 1),
  );
  const child = await open(id);
  await t.waitFor(() => assert.equal(mode(child), "plan"), { timeout: 15000 });
  assert.equal(changes().length, 1);
  await thread(primary, child).act({
    type: "setAccessDefault",
    provider: "codex",
    value: "plan",
    expected: null,
    revision: requiredChat(primary, child).approvalRevision!,
  });
  await restartAfter(0, options);
  const other = await open();
  await t.waitFor(() => assert.equal(mode(other), "plan"), { timeout: 15000 });
  assert.equal(changes().length, 1);
  const saved = primary.views[0].preferences.accessDefaults.codex!;
  await request({
    type: "clearAccessDefault",
    provider: "codex",
    revision: saved.revision,
  });
  assert.equal(mode(other), "plan");
  const next = await open();
  await t.waitFor(() => assert.equal(mode(next), "agent"), { timeout: 15000 });
  assert.equal(changes().length, 2);
});

test("a first prompt queued during connection waits for live Auto confirmation", async (t) => {
  const { root, trace } = await prepare("v2-live-automatic");
  const starting = join(root, "hold-start"),
    reply = join(root, "hold");
  writeFileSync(starting, "");
  writeFileSync(reply, "");
  try {
    const id = await request(newThread(root, { provider: "codex", draft: "Queue first" }));
    await t.waitFor(() => assert.ok(trace().some((row) => row.method === "session/new")), {
      timeout: 15000,
    });
    await thread(primary, id).act({ type: "submit", text: "Queue first" });
    unlinkSync(starting);
    await t.waitFor(() => assert.equal(latestChat(primary, id)?.pendingMode, "agent"));
    assert.ok(!trace().some((row) => row.method === "session/prompt"));
    unlinkSync(reply);
    await t.waitFor(
      () => assert.equal(trace().filter((row) => row.method === "session/prompt").length, 1),
      { timeout: 15000 },
    );
    assert.deepEqual(
      trace()
        .filter((row) => row.method !== "session/options")
        .map((row) => row.method),
      ["session/new", "session/set_config_option", "session/prompt"],
    );
  } finally {
    for (const path of [starting, reply]) if (existsSync(path)) unlinkSync(path);
  }
});

test("Auto and explicit review stay separate across accounts of the same agent", async (t) => {
  const { root, options } = await prepare("v1-live-automatic");
  const second = await request({
    type: "addAgentAccount",
    agent: "codex",
    name: "Work",
    folder: null,
  });
  const open = (provider: string) => request(newThread(root, { provider, draft: "Draft" }));
  const mode = (id: string) => latestChat(primary, id)?.options.find((o) => o.id === "mode")?.value;
  const first = await open("codex");
  await t.waitFor(() => assert.equal(mode(first), "agent"), { timeout: 15000 });
  const { act } = thread(primary, first);
  await act({ type: "setOption", configId: "mode", value: "plan" });
  await t.waitFor(() => assert.equal(mode(first), "plan"));
  await act({
    type: "setAccessDefault",
    provider: "codex",
    value: "plan",
    expected: null,
    revision: requiredChat(primary, first).approvalRevision!,
  });
  await request({
    type: "setThreadDefaults",
    root: null,
    expected: {},
    defaults: { approvals: { provider: "codex", value: "plan" } },
  });
  const work = await open(second);
  await t.waitFor(() => assert.equal(mode(work), "agent"), { timeout: 15000 });
  await thread(primary, work).act({
    type: "setAccessDefault",
    provider: second,
    value: "agent",
    expected: null,
    revision: requiredChat(primary, work).approvalRevision!,
  });
  // A project setting for another account must not hide this account's server choice.
  await request({
    type: "setThreadDefaults",
    root: null,
    expected: { approvals: { provider: "codex", value: "plan" } },
    defaults: { approvals: { provider: second, value: "plan" } },
  });
  await request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { approvals: { provider: "codex", value: "plan" } },
  });
  const scoped = await open(second);
  await t.waitFor(
    () => {
      const chat = requiredChat(primary, scoped);
      assert.equal(chat.status, "ready");
      assert.equal(chat.pendingMode, undefined);
      assert.equal(mode(scoped), "plan");
    },
    { timeout: 15000 },
  );
  await request({
    type: "setThreadDefaults",
    root: null,
    expected: { approvals: { provider: second, value: "plan" } },
    defaults: {},
  });
  await restartAfter(0, options);
  assert.equal(primary.views[0].preferences.accessDefaults[second]?.value, "agent");
  assert.equal(primary.views[0].preferences.accessDefaults.codex?.value, "plan");
  for (const [provider, expected] of [
    ["codex", "plan"],
    [second, "agent"],
  ] as const) {
    const next = await open(provider);
    await t.waitFor(() => assert.equal(mode(next), expected), {
      timeout: 15000,
    });
  }
});

test("a refused automatic mode holds the first prompt for review", async (t) => {
  const { root, trace } = await prepare("v1-rejected-automatic");
  const id = await request(newThread(root, { provider: "codex", draft: "Keep" }));
  await t.waitFor(
    () => {
      assert.ok(
        trace().some(
          (row) => row.method === "session/set_config_option" && row.params.value === "agent",
        ),
      );
      assert.equal(latestChat(primary, id)?.status, "idle");
    },
    { timeout: 15000 },
  );
  assert.equal((await connect(id)).views[0].threads[id]?.draft, "Keep");
  assert.ok(!trace().some((row) => row.method === "session/prompt"));
  assert.deepEqual(latestChat(primary, id)?.options, []);
});

test("remembered access requires a current confirmed mode and only applies to new local main drafts", async (t) => {
  const { act, root, threadId, command, options, trace } = await prepare("v2-catalog");
  const value = "bypassPermissions";
  await act({ type: "clearSetup", target: command.target });
  await act({ type: "connect" });
  const mode = (id: string) => latestChat(primary, id)?.options.find((o) => o.id === "mode")?.value;
  await t.waitFor(() => assert.equal(mode(threadId), "plan"), {
    timeout: 15000,
  });
  const revision = requiredChat(primary, threadId).approvalRevision!;
  const save = {
    type: "setAccessDefault",
    provider: "codex",
    revision,
    expected: null,
    value,
  } as const;
  await assert.rejects(act(save), /confirmed approval/);
  await act({ type: "confirmApproval", value, revision });
  await t.waitFor(() => assert.equal(mode(threadId), value));
  await assert.rejects(
    act(save),
    /changed/,
    "Saving a default requires the current approval revision",
  );
  const current = {
    ...save,
    revision: requiredChat(primary, threadId).approvalRevision!,
  };
  await assert.rejects(act({ ...current, provider: "claude" }), /changed/);
  await act(current);
  await assert.rejects(act(current), /saved access mode changed/);
  await restartAfter(0, options);
  const open = (provider: string, parentId: string | null = null) =>
    primary.request(newThread(root, { provider, parentId, draft: "Keep this draft" }));
  const saved = await open("codex");
  await t.waitFor(() => assert.equal(mode(saved), value), { timeout: 15000 });
  await thread(primary, saved).act({
    type: "setOption",
    configId: "mode",
    value: "plan",
  });
  await t.waitFor(() => assert.equal(mode(saved), "plan"));
  const child = await open("codex", saved);
  await t.waitFor(() => assert.equal(mode(child), "plan"), { timeout: 15000 });
  const other = await open("claude");
  await t.waitFor(() => assert.equal(latestChat(primary, other)?.status, "ready"), {
    timeout: 15000,
  });
  assert.notEqual(mode(other), value);
  await request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { approvals: { provider: "codex", value: "plan" } },
  });
  const override = await open("codex");
  await t.waitFor(() => assert.equal(mode(override), "plan"), {
    timeout: 15000,
  });
  await request({
    type: "setThreadDefaults",
    root,
    expected: { approvals: { provider: "codex", value: "plan" } },
    defaults: { approvals: { provider: "codex", value } },
  });
  const matching = await open("codex");
  await t.waitFor(() => assert.equal(mode(matching), value), { timeout: 15000 });
  const observer = await connect(matching);
  const consent = observer.views[0].preferences.accessDefaults.codex!;
  const clear = {
    type: "clearAccessDefault",
    provider: "codex",
    revision: consent.revision,
  } as const;
  await assert.rejects(observer.request({ ...clear, revision: "stale" }), /changed/);
  const hold = join(root, "hold-start");
  writeFileSync(hold, "");
  let delayed: string;
  try {
    delayed = await open("codex");
    await observer.request(clear);
    await assert.rejects(observer.request(clear), /changed/);
  } finally {
    unlinkSync(hold);
  }
  await t.waitFor(
    () => assert.match(latestChat(primary, delayed)?.defaultError ?? "", /confirm/i),
    {
      timeout: 15000,
    },
  );
  assert.equal(mode(delayed), "plan");
  assert.equal(
    trace().filter((row: { method: string }) => row.method === "session/prompt").length,
    0,
  );
  assert.equal(
    trace().filter(
      (row: { method: string; params: { value: string } }) =>
        row.method === "session/set_config_option" && row.params.value === value,
    ).length,
    3,
  );
});

test("approval defaults cannot silently give the agent more access", async (t) => {
  const { root, trace } = await prepare("v1-picker");
  const viewer = await connect();
  const local = await connect(undefined, true);
  await local.request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { approvals: { provider: "codex", value: "bypassPermissions" } },
  });
  const id = await viewer.request(newThread(root, { provider: "codex", draft: "Review this" }));
  await t.waitFor(() => assert.match(latestChat(viewer, id)?.defaultError ?? "", /confirm/i), {
    timeout: 15000,
  });
  const chat = latestChat(viewer, id)!;
  assert.equal(chat.options.find((o) => o.id === "mode")?.value, "plan");
  assert.ok(chat.defaultRevision);
  const { act } = thread(viewer, id);
  await assert.rejects(act({ type: "submit", text: "Review this" }));
  await assert.rejects(act({ type: "useAgentSettings", revision: "stale" }), /changed/);
  assert.ok(
    !trace().some((r) => r.method === "session/prompt" || r.method === "session/set_config_option"),
  );
  await act({ type: "useAgentSettings", revision: chat.defaultRevision });
  await t.waitFor(() => assert.equal(latestChat(viewer, id)?.defaultError, undefined));
  assert.equal((await connect(id)).views[0].threads[id]?.draft, "Review this");
});

test("the current model ID alone cannot confirm a removed model-only default", async (t) => {
  const { root, trace } = await prepare("v1-retired");
  await request({ type: "setProjectProvider", root, provider: "codex", model: "old" });
  const viewer = await connect();
  const id = await viewer.request(newThread(root, { draft: "Keep this draft" }));
  await t.waitFor(() => assert.equal(latestChat(viewer, id)?.status, "ready"), { timeout: 15000 });
  await t.waitFor(() => assert.ok(latestChat(viewer, id)?.options.length));
  const chat = latestChat(viewer, id)!;
  assert.match(chat.modelError ?? "", /model/i);
  await assert.rejects(thread(viewer, id).act({ type: "submit", text: "Keep this draft" }));
  assert.equal((await connect(id)).views[0].threads[id]?.draft, "Keep this draft");
  assert.ok(!trace().some((r) => r.method === "session/prompt"));
});
