import { test } from "node:test";
import assert from "node:assert/strict";
import {
  connect,
  latestChat,
  newThread,
  primary,
  restartAfter,
  thread,
  useServer,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

test("an approved ACP v1 terminal publishes before release and stops independently", async (t) => {
  const id = primary.views[0].selected;
  const other = await connect(id);
  const { act } = thread(primary, id);
  await act({ type: "submit", text: "Run hosted checks" });
  await t.waitFor(() => assert.ok(latestChat(primary, id)?.permissions[0]), { timeout: 15000 });
  const requestId = latestChat(primary, id)!.permissions[0]!.requestId;
  await act({ type: "respond", requestId, optionId: "once" });
  const job = (v: RpcClient) => v.views.findLast((f) => f.activity)?.activity?.[0];
  await t.waitFor(
    () => {
      for (const v of [primary, other]) {
        assert.equal(job(v)?.kind, "hosted");
        assert.match(job(v)?.output ?? "", /First result/);
        assert.equal(latestChat(v, id)?.status, "working");
      }
    },
    { timeout: 5000 },
  );
  await thread(other, id).act({ type: "stopWork", run: job(other)!.run });
  await t.waitFor(
    () => {
      for (const v of [primary, other]) {
        assert.equal(job(v), undefined);
        assert.equal(latestChat(v, id)?.status, "ready");
        assert.ok(
          v.views.some((f) =>
            f.entries?.changed.some(
              ([, e]) =>
                e.type === "tool" && e.status === "failed" && e.detail.includes("First result"),
            ),
          ),
        );
      }
    },
    { timeout: 5000 },
  );
});

test("a slow terminal Stop reply leaves the neighboring subagent responsive", async (t) => {
  await restartAfter(0, { codexFlag: "--slow-stop" });
  const { root } = await primary.request({ type: "projects" });
  const text = "Run live checks";
  const id = await primary.request(newThread(root, { provider: "codex", draft: text }));
  const other = await connect(id);
  const list = () => other.views.findLast((v) => v.selected === id && v.activity)?.activity ?? [];
  const { act } = thread(primary, id);
  await act({ type: "submit", text });
  await t.waitFor(() => assert.ok(list().some((j) => j.background && j.kind === "terminal")), {
    timeout: 15000,
  });
  const run = list().find((j) => j.kind === "terminal")!.run;
  await act({ type: "stopWork", run });
  await t.waitFor(() => assert.ok(list().some((j) => j.output.endsWith("while command stops"))), {
    timeout: 4000,
  });
  await thread(other, id).act({
    type: "stopWork",
    run: list().find((j) => j.kind === "subagent")!.run,
  });
  await t.waitFor(() => assert.deepEqual(list(), []), { timeout: 4000 });
});

test("two viewers follow bounded output and stop only the reviewed execution", async (t) => {
  await restartAfter(0, { codexFlag: "--live" });
  const { root } = await primary.request({ type: "projects" });
  const text = "Run live checks";
  const id = await primary.request(newThread(root, { provider: "codex", draft: text }));
  const second = await connect(id);
  const current = (client: RpcClient) =>
    client.views.findLast((v) => v.selected === id && v.activity)?.activity ?? [];
  const { act, actRaw } = thread(primary, id);
  await act({ type: "submit", text });
  const viewers = [primary, second];
  await t.waitFor(
    () => {
      for (const viewer of viewers) {
        const list = current(viewer);
        assert.equal(list.length, 2, "Both executions must survive the foreground turn");
        assert.equal(list.find((j) => j.kind === "subagent")?.output, "Reviewing changes");
        assert.ok(list.every((j) => j.background && j.cancellable));
        assert.ok(list.find((j) => j.kind === "terminal")?.truncated);
      }
    },
    { timeout: 15000 },
  );
  const terminal = current(primary).find((j) => j.kind === "terminal")!;
  const child = current(second).find((j) => j.kind === "subagent")!;
  assert.equal(terminal.title, "npm test");
  assert.ok(Buffer.byteLength(terminal.output) <= 8192);
  assert.match(terminal.output, /Test \d+ passed/);
  const fresh = await connect(id);
  assert.equal(current(fresh).find((j) => j.run === terminal.run)?.startedAt, terminal.startedAt);
  await assert.rejects(actRaw({ type: "stopWork", run: "missing" }), /no longer/);
  await assert.rejects(actRaw({ type: "stopWork" }));
  await assert.rejects(actRaw({ type: "cancelChild", sessionId: "review" }), /Refresh/);
  await thread(second, id).act({ type: "stopWork", run: child.run });
  await act({ type: "setDraft", draft: "Keep typing" });
  await t.waitFor(
    () => {
      for (const viewer of [...viewers, fresh]) {
        const jobs = current(viewer);
        assert.equal(jobs.length, 1);
        assert.equal(jobs[0]?.run, terminal.run);
        assert.notEqual(
          jobs[0]?.output,
          terminal.output,
          "The neighboring command still prints lines",
        );
      }
    },
    { timeout: 5000 },
  );
  const mark = second.views.length;
  await assert.rejects(act({ type: "stopWork", run: child.run }), /no longer/);
  await t.waitFor(() => assert.ok(second.views.slice(mark).some((v) => v.activity?.[0]?.output)), {
    timeout: 1000,
  });
  for (const v of second.views.slice(mark).filter((v) => v.activity)) {
    assert.equal(v.entries, undefined, "An output tick must not resend the growing transcript row");
    assert.equal(v.outbox, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(v.activity)) < 10000);
  }
  await act({ type: "stopWork", run: terminal.run });
  await t.waitFor(
    () => {
      for (const viewer of viewers) {
        assert.deepEqual(current(viewer), []);
        const entry = viewer.views
          .flatMap((v) => v.entries?.changed ?? [])
          .map(([, e]) => e)
          .findLast((e) => e.type === "work");
        assert.ok(entry?.type === "work" && entry.status === "Exit code 9");
        assert.ok(
          entry.text.length > 8192 && entry.text.includes("Test 1 passed"),
          "Final output includes the start",
        );
      }
    },
    { timeout: 5000 },
  );
  await restartAfter(0);
  const saved = (await connect(id)).views[0];
  assert.equal(saved.threads[id]?.draft, "Keep typing");
  assert.deepEqual(saved.activity, []);
  assert.ok(
    saved.entries.changed.some(([, e]) => e.type === "work" && e.text.includes("Test 1 passed")),
  );
});
