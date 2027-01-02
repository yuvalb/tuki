import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ThreadAction } from "@tuki/protocol";
import { test, type TestContext } from "node:test";
import {
  useServer,
  connect,
  latestChat,
  newThread,
  primary,
  requiredChat,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

const list = { type: "listSessions", cursor: null } as const;

function actions(listing: ReturnType<typeof requiredChat>["listing"]) {
  assert.ok(listing);
  const { requestId: listingId, sessions, cursor } = listing;
  assert.ok(sessions[0]);
  assert.ok(listingId);
  const target = { listingId, sessionId: sessions[0].sessionId };
  return {
    open: { type: "importSession", ...target },
    inspect: { type: "inspectSession", ...target },
    archive: { type: "archiveSession", ...target, archived: true },
    remove: { type: "deleteSession", ...target },
    close: { type: "closeListing", listingId },
    next: { type: "listSessions", listingId, cursor },
  } as const;
}

test("session writes require the current list and cannot affect an imported thread", async (t) => {
  const { selected: id, threads } = primary.views[0];
  const { act } = thread(primary, id);
  const chat = () => requiredChat(primary, id);
  const wait = (check: () => void) => t.waitFor(check, { timeout: 15_000 });
  const sessionId = "external";
  await act({ type: "connect" });
  await wait(() => assert.equal(chat().status, "ready"));
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, sessionId));
  const old = actions(chat().listing);
  const other = thread(await connect(id, true), id);
  for (const action of [old.inspect, old.open]) {
    await assert.rejects(act({ ...action, sessionId: "missing" }), /session list/);
  }
  await other.act(old.close);
  const stale = [old.inspect, old.open, old.remove, old.archive, old.close];
  for (const action of stale) {
    await assert.rejects(act(action), /session list/);
  }
  await wait(() => assert.ok(!chat().listing));

  // An identical ID on a different adapter is independent.
  const { workspace, provider } = threads[id]!;
  assert.equal(provider, "claude");
  await primary.request({
    type: "importThread",
    data: {
      thread: { id: crypto.randomUUID(), workspace, provider: "codex", sessionId, title: "Other" },
      entries: [],
      usage: [],
    },
  });
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.archived, false));
  const { open, inspect, archive } = actions(chat().listing);
  assert.notEqual(open.listingId, old.open.listingId);
  for (const action of stale) await assert.rejects(act(action), /session list/);
  await act(archive);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.archived, true));
  await act(inspect);
  await wait(() => assert.equal(chat().details?.sessionId, sessionId));
  await other.act(open);
  await wait(() => {
    assert.ok(!chat().listing);
    assert.ok(!chat().details);
  });
  await assert.rejects(act(open), /session list/);
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.archived, true));
  const current = actions(chat().listing);
  for (const action of [
    current.inspect,
    current.open,
    current.remove,
    current.archive,
    list,
    current.close,
  ]) {
    await assert.rejects(other.act(action), /Select this thread/);
  }
  await assert.rejects(act(current.remove), /local thread/);
  await wait(() => {
    const imported = other.client.views.at(-1)!.selected;
    assert.notEqual(imported, id);
    assert.equal(latestChat(other.client, imported)?.status, "ready");
  });
  const imported = other.client.views.at(-1)!.selected;
  const view = (await connect(imported)).views[0];
  const saved = view.threads[imported];
  const messages = view.entries.changed
    .map(([, e]) => e)
    .filter((e) => e.type === "user" || e.type === "agent");
  assert.deepEqual(
    messages.map((e) => e.text),
    ["Original question", "Original answer"],
  );
  assert.deepEqual(
    messages.map((e) => e.timeUnknown),
    [true, true],
  );
  assert.ok(saved);
  assert.equal(saved.title, "External session");
  assert.equal(saved.sessionId, sessionId);
  await assert.rejects(act({ ...current.archive, archived: false }), /local thread/);
  await act(current.close);
  await wait(() => assert.ok(!chat().listing));
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.archived, true));
  const state = (await connect(id)).views[0];
  assert.ok(state.chat.listing?.sessions[0]);
  assert.equal(state.chat.listing.sessions[0].sessionId, sessionId);
  assert.equal(state.chat.listing.sessions[0].archived, true);
  await act(actions(state.chat.listing).open);
  await wait(() => assert.equal(primary.views.at(-1)!.selected, imported));
  assert.ok(!(await connect(id)).views[0].chat.listing);
});

async function browse(t: TestContext, flag: string) {
  const { root } = await primary.request({ type: "projects" });
  const dataDir = join(root, flag);
  mkdirSync(dataDir);
  await restartAfter(0, { dataDir, codexFlag: flag });
  const id = primary.views[0].selected;
  const { act } = thread(primary, id);
  const chat = () => requiredChat(primary, id);
  const wait = (check: () => void) => t.waitFor(check, { timeout: 15_000 });
  await act({ type: "changeProvider", provider: "codex" });
  await wait(() => assert.equal(chat().status, "ready"));
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, "previous"));
  return { id, act, chat, wait, root, dataDir };
}

function changes(dir: string) {
  const file = join(dir, "changes.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

const change = (method: string, sessionId: string) => ({
  method: "session/" + method,
  params: { sessionId },
});
const notice = (message: string, since = 0) =>
  primary.views
    .slice(since)
    .some((v) =>
      v.entries?.changed.some(
        ([, entry]) => entry.type === "notice" && entry.text?.includes(message),
      ),
    );

async function independentList(
  id: string,
  root: string,
  wait: Awaited<ReturnType<typeof browse>>["wait"],
  draft = "Review sessions",
) {
  const web = await connect(id, true);
  const second = await web.request(newThread(root, { provider: "codex", draft }));
  assert.notEqual(second, id);
  await wait(() => assert.equal(web.views.at(-1)!.selected, second));
  const { act } = thread(web, second);
  const chat = () => requiredChat(web, second);
  await wait(() => assert.equal(chat()?.status, "ready"));
  await act(list);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, "previous"));
  async function reconnect() {
    const view = (await connect(second)).views[0];
    assert.equal(view.selected, second);
    return view.chat;
  }
  return { id: second, act, chat, web, reconnect };
}

function checkResume(dir: string, version: string) {
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "source.jsonl"), "utf8")), {
    version,
    method: "session/resume",
    sessionId: "previous",
    ...(version === "v2" ? { replayFrom: { type: "start" } } : {}),
  });
}

for (const version of ["v1", "v2"]) {
  test(`ACP ${version} opening a listed session respects private composer ownership`, async (t) => {
    const { id, act, chat, root, wait, dataDir } = await browse(t, "--manage-private-" + version);
    writeFileSync(join(dataDir, "prepare-listed"), "");
    const owner = await independentList(id, root, wait, "");
    const current = () => {
      const row = owner.web.views.findLast((v) => v.threads?.[owner.id])?.threads?.[owner.id];
      assert.ok(row);
      return row;
    };
    assert.equal(current().sessionId, "previous");
    assert.ok(current().transient);
    const { open } = actions(chat().listing);
    await assert.rejects(act(open), /another viewer/);
    assert.equal(primary.views.at(-1)!.selected, id);
    assert.equal(chat().listing?.requestId, open.listingId);
    assert.equal(owner.web.views.at(-1)!.selected, owner.id);
    await owner.act({ type: "setDraft", draft: "Now shared" });
    await wait(() => assert.ok(!current().transient));
    await act(open);
    await wait(() => assert.equal(primary.views.at(-1)!.selected, owner.id));
    assert.equal((await connect(owner.id)).views[0].threads[owner.id]?.draft, "Now shared");
  });

  for (const operation of ["fork", "import"]) {
    test(`ACP ${version} keeps the No Project folder on ${operation} from a blank chat`, async (t) => {
      const { root } = await primary.request({ type: "projects" });
      const dataDir = join(root, "scratch-" + operation + "-" + version);
      mkdirSync(dataDir);
      const fork = operation === "fork";
      const options = {
        dataDir,
        codexScript: fork ? "session-options.ts" : "capabilities.ts",
        codexFlag: fork ? version + "-pending" : "--manage-fork-" + version,
      };
      await restartAfter(0, options);
      const wait = (check: () => void) => t.waitFor(check, { timeout: 15_000 });
      const original = primary.views[0].selected;
      await primary.request({ type: "newScratch", provider: "codex", draft: "" });
      await wait(() => assert.notEqual(primary.views.at(-1)!.selected, original));
      const id = primary.views.at(-1)!.selected;
      const created = primary.views.findLast((v) => v.threads?.[id])?.threads?.[id];
      assert.ok(created);
      const { workspace, transient } = created;
      assert.equal(transient, true);
      const other = await connect(original, true);
      assert.equal(other.views[0].threads[id], undefined);
      assert.ok(!other.views[0].projects.includes(workspace));
      const { act } = thread(primary, id);
      const chat = () => requiredChat(primary, id);
      await wait(() => assert.equal(chat()?.status, "ready"));
      if (!fork) {
        mkdirSync(join(workspace, options.codexFlag));
        await act(list);
        await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, "previous"));
      }
      const action: ThreadAction = fork
        ? { type: "forkThread", cursorId: null }
        : actions(chat().listing).open;
      await assert.rejects(thread(other, id).act(action), /another viewer/);
      const db = new DatabaseSync(join(dataDir, "tuki.sqlite3"));
      try {
        db.exec(`PRAGMA busy_timeout=5000;
          CREATE TRIGGER reject_destination BEFORE INSERT ON threads
          WHEN json_extract(NEW.data, '$.pendingSession') IS NOT NULL
            OR json_extract(NEW.data, '$.sessionId') = 'previous'
          BEGIN SELECT RAISE(ABORT, 'destination write failed'); END;`);
        await assert.rejects(act(action), /destination write failed/);
        assert.equal(primary.views.at(-1)!.selected, id);
        assert.equal(db.prepare("SELECT id FROM threads WHERE id = ?").get(id), undefined);
        assert.equal(
          db.prepare("SELECT root FROM projects WHERE root = ?").get(workspace),
          undefined,
        );
        assert.ok(!(await other.request({ type: "projects" })).projects.includes(workspace));
        db.exec("DROP TRIGGER reject_destination");
      } finally {
        db.close();
      }
      await act(action);
      await wait(() => assert.notEqual(primary.views.at(-1)!.selected, id));
      const opened = primary.views.at(-1)!.selected;
      // The folder must survive selection even before the new agent finishes starting.
      assert.ok((await other.request({ type: "projects" })).projects.includes(workspace));
      await wait(() => assert.equal(latestChat(primary, opened)?.status, "ready"));
      if (fork) {
        const calls = readFileSync(join(workspace, "requests.jsonl"), "utf8").trim().split("\n");
        assert.deepEqual(
          calls.map((line) => {
            const { method, cwd, sessionId } = JSON.parse(line);
            return [method, cwd, sessionId];
          }),
          [
            ["session/new", workspace, undefined],
            ["session/fork", workspace, "fixture"],
          ],
        );
      } else {
        checkResume(join(workspace, options.codexFlag), version);
      }
      async function checkSaved() {
        const view = (await connect(opened, true)).views[0];
        assert.equal(view.selected, opened);
        const target = view.threads[opened];
        assert.ok(target);
        assert.equal(target.sessionId, fork ? "forked" : "previous");
        assert.equal(target.workspace, workspace);
        assert.ok(view.projects.includes(workspace), version + " must retain the session folder");
        assert.equal(view.projectFolders.find((f) => f.root === workspace)?.kind, "scratch");
        assert.ok(existsSync(workspace));
        if (fork) {
          assert.equal(target.parentId, id);
          assert.equal(view.threads[id]?.workspace, workspace);
        } else {
          assert.equal(view.threads[id], undefined);
        }
      }
      await checkSaved();
      await wait(() => assert.ok(other.views.some((v) => v.projects?.includes(workspace))));
      assert.equal(other.views.at(-1)!.selected, original);
      await restartAfter(0, options);
      await checkSaved();
    });
  }

  test(`ACP ${version} opens the source of pending forks and reuses a pending import`, async (t) => {
    const { id, act, chat, root, wait, dataDir } = await browse(t, "--manage-fork-" + version);
    const pending = [
      { type: "fork", sessionId: "previous" },
      { type: "forkAt", sessionId: "previous", cursorId: "checkpoint" },
      { type: "import", sessionId: "neighbor" },
    ];
    const ids: string[] = pending.map(() => crypto.randomUUID());
    for (const [index, pendingSession] of pending.entries()) {
      await primary.request({
        type: "importThread",
        data: {
          thread: {
            id: ids[index],
            workspace: root,
            provider: "codex",
            title: "Waiting " + index,
            pendingSession,
          },
          entries: [],
          usage: [],
        },
      });
    }
    const web = await connect(id, true);
    const { open, archive, remove } = actions(chat().listing);
    for (const action of [archive, remove]) {
      await assert.rejects(act(action), /local thread/);
      await assert.rejects(act({ ...action, sessionId: "neighbor" }), /local thread/);
    }
    await thread(web, id).act(open);
    await wait(() => assert.notEqual(web.views.at(-1)!.selected, id));
    const opened = web.views.at(-1)!.selected;
    assert.ok(!ids.includes(opened), "Open selected a pending fork instead of its source");
    await wait(() => assert.equal(latestChat(web, opened)?.status, "ready"));
    const saved = (await connect(opened)).views[0].threads;
    assert.equal(saved[opened]?.sessionId, "previous");
    assert.deepEqual(
      ids.map((key) => saved[key]?.pendingSession),
      pending,
    );
    await act(list);
    await wait(() => assert.ok(chat().listing && chat().listing?.requestId !== open.listingId));
    await act({ ...actions(chat().listing).open, sessionId: "neighbor" });
    await wait(() => assert.equal(primary.views.at(-1)!.selected, ids[2]));
    assert.equal(Object.keys((await connect(id)).views[0].threads).length, 5);
    checkResume(dataDir, version);
  });

  test(`ACP ${version} leaving a blank chat preserves an in-flight session deletion`, async (t) => {
    const { id, act, chat, root, wait, dataDir } = await browse(
      t,
      "--manage-pending-leave-" + version,
    );
    const blank = await independentList(id, root, wait, "");
    assert.ok(blank.web.views.some((v) => v.threads?.[blank.id]?.transient));
    const stale = actions(chat().listing);
    const writes = [change("delete", "previous")];
    try {
      await blank.act(actions(blank.chat().listing).remove);
      await wait(() => assert.deepEqual(changes(dataDir), writes));
      await thread(blank.web, id).act({ type: "selectThread" });
      await wait(() => assert.equal(blank.web.views.at(-1)!.selected, id));
      for (const action of [stale.open, stale.archive, stale.remove]) {
        await assert.rejects(
          act(action),
          /A session change is in progress/,
          version + " must wait for the deletion receipt",
        );
      }
    } finally {
      writeFileSync(join(dataDir, "release"), "");
    }
    await wait(() => assert.ok(existsSync(join(dataDir, "deleted"))));
    await wait(() =>
      assert.ok(!chat().listing?.sessions.some((row) => row.sessionId === "previous")),
    );
    for (const action of [stale.open, stale.archive, stale.remove]) {
      await assert.rejects(act(action), /session list/);
    }
    await act(list);
    await wait(() => {
      const page = chat().listing;
      assert.ok(page && page.requestId !== stale.open.listingId);
      assert.deepEqual(
        page.sessions.map((row) => [row.sessionId, row.archived]),
        [["neighbor", false]],
      );
    });
    await assert.rejects(blank.act({ type: "selectThread" }), /Unknown thread/);
    assert.deepEqual(changes(dataDir), writes);
  });

  test(`ACP ${version} blocks conflicting actions across threads during deletion`, async (t) => {
    const { id, act, chat, root, wait, dataDir } = await browse(
      t,
      "--manage-pending-delete-" + version,
    );
    const other = thread(await connect(id, true), id);
    const second = await independentList(id, root, wait);
    const closed = await independentList(id, root, wait);
    await closed.act(actions(closed.chat().listing).close);
    await wait(() => assert.ok(!closed.chat().listing));
    const firstPage = actions(chat().listing);
    const secondPage = actions(second.chat().listing);
    await second.act(secondPage.inspect);
    await wait(() => assert.equal(second.chat().details?.sessionId, "previous"));
    const writes = [change("delete", "previous")];
    try {
      await act(firstPage.remove);
      await wait(() => assert.deepEqual(changes(dataDir), writes));
      for (const action of [
        { type: "disconnect" },
        { type: "stop" },
        { type: "changeProvider", provider: "claude" },
        { type: "setArchived", archived: true },
        { type: "deleteThread" },
      ] satisfies ThreadAction[]) {
        await assert.rejects(
          other.act(action),
          /session change|Stop this turn|new thread|running side chats/i,
        );
      }
      for (const [viewer, page] of [
        [other, firstPage],
        [second, secondPage],
      ] as const) {
        for (const action of [page.open, page.remove, page.archive]) {
          await assert.rejects(viewer.act(action), /A session change is in progress/);
        }
      }
      await second.act({ ...secondPage.archive, sessionId: "neighbor" });
      await wait(() => assert.equal(second.chat().listing?.sessions[1]?.archived, true));
      assert.ok(!(await closed.reconnect()).listing);
      await assert.rejects(other.act(firstPage.open), /A session change is in progress/);
      writes.push(change("archive", "neighbor"));
      assert.deepEqual(changes(dataDir), writes);
    } finally {
      writeFileSync(join(dataDir, "release"), "");
    }
    for (const current of [chat, second.chat]) {
      await wait(() => {
        assert.ok(!current().listing?.sessions.some((s) => s.sessionId === "previous"));
        assert.ok(!current().details);
      });
    }
    for (const action of [secondPage.open, secondPage.archive, secondPage.remove]) {
      await assert.rejects(second.act(action), /session list/);
    }
    assert.ok(!(await closed.reconnect()).listing);
    await second.act(list);
    await wait(() => {
      const page = second.chat().listing;
      assert.ok(page && page.requestId !== secondPage.open.listingId);
      assert.deepEqual(
        page.sessions.map((s) => [s.sessionId, s.archived]),
        [["neighbor", true]],
      );
    });
    assert.deepEqual(changes(dataDir), writes);
  });

  for (const outcome of ["loss", "malformed"]) {
    test(`ACP ${version} invalidates old pages after a committed deletion with a ${outcome} response`, async (t) => {
      const { id, act, chat, root, wait, dataDir } = await browse(
        t,
        "--manage-pending-" + outcome + "-" + version,
      );
      const second = await independentList(id, root, wait);
      const stale = actions(second.chat().listing);
      await second.act(stale.inspect);
      await wait(() => assert.equal(second.chat().details?.sessionId, "previous"));
      const writes = [change("delete", "previous")];
      try {
        await act(actions(chat().listing).remove);
        await wait(() => assert.deepEqual(changes(dataDir), writes));
        await assert.rejects(second.act(stale.open), /A session change is in progress/);
      } finally {
        writeFileSync(join(dataDir, "release"), "");
      }
      if (outcome === "loss") await wait(() => assert.equal(chat().status, "idle"));
      else {
        await wait(() => assert.ok(notice("Could not confirm the session change")));
        assert.ok(!notice("private malformed response"));
      }
      assert.ok(existsSync(join(dataDir, "deleted")));
      for (const action of [stale.open, stale.archive, stale.remove]) {
        await assert.rejects(second.act(action), /session list/);
      }
      const snapshot = await second.reconnect();
      assert.ok(!snapshot.listing?.sessions.some((s) => s.sessionId === "previous"));
      assert.ok(!snapshot.details);
      await second.act(list);
      await wait(() => {
        const page = second.chat().listing;
        assert.ok(page && page.requestId !== stale.open.listingId);
        assert.deepEqual(
          page.sessions.map((s) => s.sessionId),
          ["neighbor"],
        );
      });
      assert.deepEqual(changes(dataDir), writes);
    });
  }
  test(`ACP ${version} releases only the failed change after queue rejection or agent denial`, async (t) => {
    const { id, act, chat, wait, dataDir } = await browse(t, "--manage-pending-archive-" + version);
    const { archive, inspect, remove, open } = actions(chat().listing);
    const other = thread(await connect(id, true), id);
    const denied = join(dataDir, "deny");
    writeFileSync(denied, "");
    const neighbor = { ...archive, sessionId: "neighbor" };
    const writes = [change("archive", "previous")];
    try {
      await act(archive);
      await wait(() => assert.deepEqual(changes(dataDir), writes));
      // Fill the adapter's four-command queue while it waits for the first change.
      for (let i = 0; i < 4; i++) await other.act({ ...inspect, sessionId: "neighbor" });
      // Each refusal must release its own reservation while the original is still held.
      for (let attempt = 0; attempt < 2; attempt++) {
        const since = primary.views.length;
        await other.act(neighbor);
        await wait(() => assert.ok(notice("Archive unavailable", since)));
      }
      for (const action of [open, remove, archive]) {
        await assert.rejects(other.act(action), /A session change is in progress/);
      }
      assert.deepEqual(changes(dataDir), writes);
    } finally {
      writeFileSync(join(dataDir, "release"), "");
    }
    await wait(() => assert.ok(notice("Could not confirm the session change")));
    await wait(() => assert.equal(chat().details?.sessionId, "neighbor"));
    assert.ok(!notice("private session error"));
    assert.deepEqual(
      chat().listing?.sessions.map((s) => s.archived),
      [false, false],
    );
    unlinkSync(denied);
    await act(neighbor);
    await wait(() => assert.equal(chat().listing?.sessions[1]?.archived, true));
    await other.act(archive);
    await wait(() => assert.equal(chat().listing?.sessions[0]?.archived, true));
    assert.deepEqual(changes(dataDir), [
      ...writes,
      change("archive", "neighbor"),
      change("archive", "previous"),
    ]);
  });

  test(`ACP ${version} rejects a late page after a newer list refresh fails`, async (t) => {
    const { id, act, chat, wait, root } = await browse(t, "--manage-list-race-" + version);
    const { inspect, open } = actions(chat().listing);
    const other = thread(await connect(id, true), id);
    await act(inspect);
    await wait(() => assert.equal(chat().details?.sessionId, "previous"));
    const started = join(root, "refresh-started-" + version);
    const release = join(root, "release-refresh-" + version);
    try {
      await act(list);
      await wait(() => assert.ok(existsSync(started)));
      await assert.rejects(other.act(inspect), /session list/);
      await other.act(list);
    } finally {
      writeFileSync(release, "");
    }
    await wait(() => assert.ok(notice("Could not refresh the session list")));
    for (const viewer of [thread(primary, id), other]) {
      await assert.rejects(viewer.act(open), /session list/);
      await assert.rejects(viewer.act(inspect), /session list/);
      await wait(() => {
        const current = requiredChat(viewer.client, id);
        assert.ok(!current.listing);
        assert.ok(!current.details);
      });
    }
    await act(list);
    await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, "previous"));
    await assert.rejects(other.act(inspect), /session list/);
    await other.act(actions(chat().listing).inspect);
    await wait(() => assert.equal(chat().details?.sessionId, "previous"));
  });
}

test("an ACP v1 listing-only agent rejects unavailable operations", async (t) => {
  const { id, act, chat } = await browse(t, "--listing-only");
  const listing = chat().listing;
  assert.ok(listing);
  const { canLoad, canResume, canInspect, canDelete, canArchive } = listing;
  assert.deepEqual(
    [canLoad, canResume, canInspect, canDelete, canArchive],
    [false, false, false, false, false],
  );
  const { open, inspect, archive, remove } = actions(chat().listing);
  await assert.rejects(act(open), /cannot open/);
  await assert.rejects(act(inspect), /cannot inspect/);
  for (const action of [archive, remove]) await assert.rejects(act(action), /cannot make/);
  assert.deepEqual(Object.keys((await connect(id)).views[0].threads), [id]);
  assert.equal(chat().listing?.sessions[0]?.sessionId, "previous");
});

test("only the next cursor issued for the current page can be followed", async (t) => {
  const { act, chat, wait } = await browse(t, "--manage-stale");
  const { next } = actions(chat().listing);
  assert.equal(next.cursor, "next");
  await assert.rejects(act({ ...next, cursor: "wrong" }), /session list/);
  await assert.rejects(act({ ...next, listingId: undefined }), /session list/);
  await act(next);
  await wait(() => assert.equal(chat().listing?.sessions[0]?.sessionId, "neighbor"));
  await assert.rejects(act(next), /session list/);
  assert.equal(chat().listing?.sessions[0]?.sessionId, "neighbor");
});
