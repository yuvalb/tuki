import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  useServer,
  connect,
  latestChat,
  requiredChat,
  newThread,
  primary,
  request,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

async function prepare(t: TestContext, version: string, codexFlag: string) {
  const { root } = await request({ type: "projects" });
  const dataDir = join(root, version + codexFlag);
  mkdirSync(dataDir);
  const log = join(dataDir, "providers.log");
  process.env.TUKI_TEST_PROVIDER_LOG = log;
  process.env.TUKI_TEST_PROVIDER_ACP = version;
  await restartAfter(0, { dataDir, codexFlag });
  const id = primary.views[0].selected;
  const { act } = thread(primary, id);
  const chat = () => requiredChat(primary, id);
  await act({ type: "changeProvider", provider: "codex" });
  await t.waitFor(() => assert.equal(chat().status, "ready"), { timeout: 15000 });
  const web = await connect(id, true);
  const sessionId = web.views[0].threads[id]?.sessionId;
  assert.ok(sessionId);
  const list = {
    type: "manageProviders" as const,
    provider: "codex",
    sessionId,
    action: "list",
    data: null,
  };
  await act(list);
  await t.waitFor(() => assert.ok(chat().providers));
  assert.equal(JSON.parse(chat().providers!)[0]._meta["test/version"], version);
  const write = {
    ...list,
    action: "set",
    revision: chat().providersRevision!,
    data: JSON.stringify({
      providerId: "local",
      apiType: "openai",
      baseUrl: "https://example.org/v1",
      headers: { Authorization: "Bearer fixture", "X-Route": "team" },
      _meta: { "test/revision": 3 },
    }),
  };
  const operations = () => readFileSync(log, "utf8").trim().split("\n");
  return { id, root, act, web, chat, list, write, operations, log };
}

for (const version of ["v1", "v2"]) {
  test(
    version + " binds provider changes to one live review across viewers and reconnects",
    async (t) => {
      const { id, root, act, web, chat, list, write, operations } = await prepare(
        t,
        version,
        "--negotiate",
      );
      const other = thread(web, id).act;
      await assert.rejects(other({ ...write, provider: "claude" }), /connected agent/);
      await assert.rejects(other({ ...list, sessionId: "stale" }), /connected agent/);
      await assert.rejects(other({ ...write, revision: undefined }), /Refresh Model providers/);
      await web.request(newThread(root, { provider: "claude" }));
      await assert.rejects(other(write), /connected agent/);
      await other({ type: "selectThread" });
      await t.waitFor(() => assert.equal(requiredChat(web, id).providersRevision, write.revision));
      assert.ok(write.revision);
      const results = await Promise.allSettled([act(write), other(write)]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.match(
        results.find((r) => r.status === "rejected")!.reason.message,
        /Refresh Model providers/,
      );
      await t.waitFor(() => assert.ok(JSON.parse(chat().providers!)[1].current));
      const revision = chat().providersRevision;
      assert.ok(revision);
      assert.notEqual(revision, write.revision);
      await assert.rejects(other(write), /Refresh Model providers/);
      const disable = { ...list, action: "disable", data: "local", revision };
      // The command replies can arrive before the primary viewer's disconnect update.
      const delayed = { views: primary.views.slice() };
      await act({ type: "disconnect" });
      await assert.rejects(other(disable), /connected agent/);
      const start = primary.views.length;
      await act({ type: "connect" });
      const freshChat = (viewer: typeof delayed) =>
        latestChat({ views: viewer.views.slice(start) }, id);
      assert.equal(latestChat(delayed, id)?.status, "ready");
      assert.equal(freshChat(delayed), undefined);
      await t.waitFor(() => assert.equal(freshChat(primary)?.status, "ready"), { timeout: 15000 });
      assert.equal((await connect(id)).views[0].threads[id]?.sessionId, list.sessionId);
      await assert.rejects(other(disable), /Refresh Model providers/);
      await other(list);
      await t.waitFor(() =>
        assert.ok(chat().providersRevision && chat().providersRevision !== revision),
      );
      await assert.rejects(other(disable), /Refresh Model providers/);
      assert.equal(JSON.parse(chat().providers!)[1].current, undefined);
      assert.deepEqual(operations(), [
        "providers/list",
        "providers/set",
        "providers/list",
        "providers/list",
      ]);
    },
  );

  test(version + " ignores a superseded provider list when the latest refresh fails", async (t) => {
    const { id, act, web, chat, list, write, operations, log } = await prepare(
      t,
      version,
      "--provider-guard",
    );
    await act(list);
    await t.waitFor(() => assert.equal(operations().length, 2));
    try {
      await thread(web, id).act(list);
      await assert.rejects(act(write), /Refresh Model providers/);
    } finally {
      writeFileSync(log + ".release", "");
    }
    await t.waitFor(() =>
      assert.ok(
        primary.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) =>
              e.type === "notice" && e.text.includes("Could not refresh the provider list"),
          ),
        ),
      ),
    );
    assert.equal(chat().providersRevision, null);
    await assert.rejects(act(write), /Refresh Model providers/);
    await act(list);
    await t.waitFor(() => assert.ok(chat().providersRevision));
    assert.notEqual(chat().providersRevision, write.revision);
    assert.deepEqual(operations(), Array(4).fill("providers/list"));
    assert.doesNotMatch(JSON.stringify(primary.views), /Bearer fixture/);
  });
}
