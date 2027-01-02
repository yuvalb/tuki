import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadAction, WorkspaceCommand } from "@tuki/protocol";
import {
  useServer,
  connect,
  latestChat,
  newThread,
  openThread,
  primary,
  restartAfter,
  thread,
  type RpcClient,
} from "@tuki/testing/workspace-rpc";

useServer();

test("rename checks the reviewed title before changing one of two matching threads", async () => {
  const { root } = await primary.request({ type: "projects" });
  const create = (draft: string) => primary.request(newThread(root, { provider: "claude", draft }));
  const id = await create("Map");
  const neighbor = await create("Legend");
  const reader = await connect(id);
  const { act, actRaw } = thread(reader, id);
  const expectedTitle = reader.views[0].threads[id]!.title;
  assert.equal(reader.views[0].threads[neighbor]!.title, expectedTitle);
  const rename = { type: "renameThread", expectedTitle, newTitle: "Green" } as const;
  await thread(primary, id).act(rename);
  await assert.rejects(
    act({ ...rename, newTitle: "Gold" }),
    /title changed/,
    "Reject a rename based on a superseded title",
  );
  await assert.rejects(actRaw({ type: "renameThread", title: "Legacy" }));
  await assert.rejects(actRaw({ type: "renameThread", newTitle: "Missing review" }));
  await restartAfter(Date.now());
  const { threads } = (await connect(id)).views[0];
  assert.equal(threads[id]?.title, "Green");
  assert.equal(threads[id]?.draft, "Map");
  assert.equal(threads[neighbor]?.title, expectedTitle);
  assert.equal(threads[neighbor]?.draft, "Legend");
});

test("a ready subthread with a background job stays active when its parent moves", async (t) => {
  const data = mkdtempDisposableSync(join(tmpdir(), "tuki-running-child-"));
  t.after(async () => {
    await restartAfter(0);
    data.remove();
  });
  const log = join(data.path, "trace");
  await restartAfter(0, { dataDir: data.path, codexScript: "own-suggestions.ts", codexFlag: log });
  const { root } = await primary.request({ type: "projects" });
  const parent = primary.views[0].selected;
  await thread(primary, parent).act({ type: "setDraft", draft: "Parent" });
  const owner = await connect(parent);
  const child = await primary.request(
    newThread(root, { provider: "codex", parentId: parent, draft: "Start" }),
  );
  const { act } = thread(primary, child);
  async function reply(text: string, background: number) {
    const start = primary.views.length;
    await act({ type: "submit", text });
    await t.waitFor(
      () => {
        assert.ok(
          primary.views
            .slice(start)
            .some((v) =>
              v.entries?.changed.some(
                ([, e]) => e.type === "agent" && e.text === `Received: ${text}`,
              ),
            ),
        );
        const chat = latestChat(primary, child);
        assert.equal(chat?.status, "ready");
        assert.equal(chat.workState?.background.length ?? 0, background);
      },
      { timeout: 15000 },
    );
  }
  writeFileSync(log + ".background", "");
  await reply("Start", 1);
  assert.equal((await connect(parent)).views[0].threads[child]?.backgroundWork, true);
  await thread(owner, parent).act({
    type: "setOrganization",
    revision: owner.views[0].threads[parent]!.organizationRevision!,
    state: { type: "settled" },
  });
  assert.equal((await connect(child)).views[0].threads[child]?.organization, undefined);
  await thread(owner, parent).act({ type: "setArchived", archived: true });
  const view = (await connect(child)).views[0];
  assert.ok(view.threads[parent]?.archived);
  assert.ok(view.threads[child] && !view.threads[child].archived);
  await assert.rejects(act({ type: "setArchived", archived: true }), /background work/);
  await assert.rejects(act({ type: "deleteThread" }), /background work/);
  rmSync(log + ".background");
  for (const kind of ["terminal", "tool"]) {
    await thread(owner, parent).act({ type: "setArchived", archived: false });
    const flag = log + "." + kind;
    writeFileSync(flag, "");
    await reply(`Run ${kind}`, 0);
    const running = (await connect(child)).views[0];
    assert.equal(running.threads[child]?.backgroundWork, true);
    assert.ok(
      running.entries.changed.some(
        ([, e]) =>
          e.type === "work" && e.kind === kind && !e.cancellable && e.status === "in_progress",
      ),
    );
    await thread(owner, parent).act({ type: "setArchived", archived: true });
    const active = (await connect(child)).views[0].threads;
    assert.ok(active[parent]?.archived);
    assert.ok(
      active[child] && !active[child].archived,
      `Keep a running ${kind} without a stop button`,
    );
    await assert.rejects(act({ type: "setArchived", archived: true }), /background work/);
    await reply(`Finish ${kind}`, 0);
    if (kind === "tool") {
      const entries = (await connect(child)).views[0].entries.changed.map(([, entry]) => entry);
      assert.ok(
        entries.some(
          (e) => e.type === "work" && e.kind === "tool" && e.status === "completed" && e.hasDiff,
        ),
      );
      const answer = entries.at(-1);
      assert.ok(answer?.type === "agent");
      assert.equal(answer.text, "Received: Finish tool");
      assert.equal(answer.editResult, undefined, "The edit belongs to the earlier turn");
    }
    assert.equal((await connect(parent)).views[0].threads[child]?.backgroundWork, undefined);
    rmSync(flag);
  }
  await act({ type: "setArchived", archived: true });
  assert.ok((await connect()).views[0].threads[child]?.archived);
});

test("an idle thread with a new exchange needs a new review even with an empty draft", async (t) => {
  const editor = await connect();
  const { root } = await editor.request({ type: "projects" });
  const threadId = await editor.request(newThread(root, { provider: "claude", draft: "Trail" }));
  const { act } = thread(editor, threadId);
  async function send(text: string) {
    const start = editor.views.length;
    await act({ type: "submit", text });
    await t.waitFor(
      () => {
        assert.ok(
          editor.views
            .slice(start)
            .some((v) =>
              v.entries?.changed.some(
                ([, entry]) => entry.type === "agent" && entry.text === "Received: " + text,
              ),
            ),
        );
        assert.equal(latestChat(editor, threadId)?.status, "ready");
      },
      { timeout: 15000 },
    );
  }
  await send("Trail");
  const reviewer = await connect();
  const inspect = (archive: boolean) =>
    reviewer.request({ type: "threadImpact", threadId, archive });
  const deletion = await inspect(false);
  const archive = await inspect(true);
  await send("New route");
  for (const action of [
    { type: "setArchived", archived: true, review: archive.review },
    { type: "deleteThread", review: deletion.review },
  ] as const) {
    await assert.rejects(reviewer.request({ type: "thread", threadId, action }), /review/i);
  }
  const view = (await connect(threadId)).views[0];
  assert.equal(view.threads[threadId]?.draft, "");
  assert.ok(!view.threads[threadId]?.archived);
  assert.ok(
    view.entries.changed.some(
      ([, entry]) => entry.type === "agent" && entry.text === "Received: New route",
    ),
  );
});

test("removal requires the original review of this thread, action, attachments and side chats", async () => {
  const editor = await connect();
  const { root } = await editor.request({ type: "projects" });
  const id = await editor.request(newThread(root, { draft: "Trail notes" }));
  const edit = thread(editor, id);
  const other = await connect(id);
  const neighbor = await other.request(newThread(root, { draft: "Neighbor" }));
  const inspect = async (archive = false) => {
    const { review } = await other.request({
      type: "threadImpact",
      threadId: id,
      archive,
    });
    assert.ok(review);
    return review;
  };
  const remove = (review?: string, threadId = id) =>
    other.request({
      type: "thread",
      threadId,
      action: { type: "deleteThread", review },
    });
  const archive = (review?: string) =>
    other.request({
      type: "thread",
      threadId: id,
      action: { type: "setArchived", archived: true, review },
    });
  await assert.rejects(remove(), /review/i);
  await assert.rejects(archive(), /review/i);
  const original = await inspect();
  await assert.rejects(archive(original), /review/i);
  await assert.rejects(remove(original, neighbor), /review/i);
  const image = { mimeType: "text/plain", name: "trail.txt", data: "YQ==" };
  await edit.act({ type: "attachImages", images: [image] });
  await assert.rejects(remove(original), /review/i);
  const attached = await inspect();
  const first = (await connect(id)).views[0].outbox.images[0]!;
  await edit.act({ type: "removeImage", id: first.id });
  await edit.act({ type: "attachImages", images: [image] });
  await assert.rejects(remove(attached), /review/i);
  const unchanged = await inspect();
  const side = await editor.request({
    type: "newSideChat",
    parentId: id,
    command: null,
    draft: "Side",
  });
  await assert.rejects(remove(unchanged), /review/i);
  const beforeSideEdit = await inspect(true);
  await editor.request({ type: "watchThread", threadId: side });
  await thread(editor, side).act({ type: "setDraft", draft: "Keep the map" });
  await assert.rejects(archive(beforeSideEdit), /review/i);
  const reviewed = await inspect(true);
  const beforeArchive = await inspect();
  await thread(other, neighbor).act({ type: "setDraft", draft: "Other route" });
  await archive(reviewed);
  await archive(reviewed);
  const rows = (await connect(neighbor)).views[0].threads;
  assert.equal(rows[side]?.archived, true);
  assert.equal(rows[neighbor]?.draft, "Other route");
  await edit.act({ type: "setArchived", archived: false });
  await assert.rejects(archive(reviewed), /review/i);
  await assert.rejects(remove(beforeArchive), /review/i);
  const restored = (await connect(id)).views[0];
  assert.equal(restored.threads[side]?.draft, "Keep the map");
  assert.equal(restored.threads[id]?.draft, "Trail notes");
  assert.equal(restored.outbox.images[0]?.data, image.data);
  await remove(await inspect());
  const remaining = (await connect(neighbor)).views[0].threads;
  assert.equal(remaining[id], undefined);
  assert.equal(remaining[side], undefined);
  assert.equal(remaining[neighbor]?.draft, "Other route");
});

test("a second viewer cannot reuse a settlement after the task list changes", async () => {
  const editor = await connect();
  const { root } = await editor.request({ type: "projects" });
  const threadId = await editor.request(
    newThread(root, { provider: "claude", draft: "Review routes" }),
  );
  const observer = await connect(threadId);
  const scope = { threadId, root };
  const inspect = async () => {
    const { settlement } = await observer.request({ type: "threadImpact", threadId, settle: true });
    assert.ok(settlement);
    return settlement;
  };
  const settle = (review: string) =>
    thread(observer, threadId).act({
      type: "setOrganization",
      revision: observer.views[0].threads[threadId]!.organizationRevision!,
      review,
      state: { type: "settled" },
    });
  const add = async (title: string) =>
    editor.request({
      type: "editWork",
      ...scope,
      ownerId: threadId,
      revision: (await editor.request({ type: "taskGraph", ...scope })).revision,
      edit: { action: "create", title },
    });
  const original = await inspect();
  const { review } = await observer.request({
    type: "threadImpact",
    threadId,
    archive: true,
  });
  assert.deepEqual(original.repositories, []);
  await add("Check the route");
  await assert.rejects(
    observer.request({
      type: "thread",
      threadId,
      action: { type: "setArchived", archived: true, review },
    }),
    /review/i,
  );
  await assert.rejects(settle(original.revision), /review/i);
  const first = await inspect();
  assert.deepEqual(first.tasks, [{ threadId, title: "Check the route" }]);
  await add("Review the map");
  await assert.rejects(settle(first.revision), /review/i);
  await settle((await inspect()).revision);
  const saved = (await connect(threadId)).views[0].threads[threadId]!;
  assert.equal(saved.organization?.type, "settled");
  assert.equal(saved.draft, "Review routes");
});

test("finished descendants follow only their parent's own organization changes", async (t) => {
  const viewer = await connect();
  const { root } = await viewer.request({ type: "projects" });
  async function create(parentId: string | null, text: string) {
    const id = await viewer.request(newThread(root, { provider: "claude", parentId, draft: text }));
    if (text !== "Draft") {
      await thread(viewer, id).act({ type: "submit", text });
      await t.waitFor(
        () => {
          const latest = viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id];
          assert.ok(text === "approval" ? latest?.waiting : latest?.hasLocalTurn && !latest.busy);
        },
        { timeout: 15000 },
      );
    }
    return id;
  }
  const parent = await create(null, "Main");
  const child = await create(parent, "Finished");
  const grandchild = await create(child, "Also finished");
  const { review } = await viewer.request({
    type: "threadImpact",
    threadId: parent,
    archive: true,
  });
  await thread(viewer, grandchild).act({
    type: "setDraft",
    draft: "Keep this child active",
  });
  await assert.rejects(
    viewer.request({
      type: "thread",
      threadId: parent,
      action: { type: "setArchived", archived: true, review },
    }),
    /review/i,
  );
  assert.ok(!(await connect(parent)).views[0].threads[parent]?.archived);
  await thread(viewer, grandchild).act({ type: "setDraft", draft: "" });
  const withSide = await create(parent, "Finished in the main chat");
  const side = await viewer.request({
    type: "newSideChat",
    parentId: withSide,
    draft: "Still writing",
    command: null,
  });
  const linked = await create(parent, "Reopen me");
  const pending = await create(parent, "Needs more work");
  const scope = { root, threadId: pending };
  await viewer.request({
    type: "editWork",
    ...scope,
    ownerId: pending,
    revision: (await viewer.request({ type: "taskGraph", ...scope })).revision,
    edit: { action: "create", title: "Still pending" },
  });
  const waiting = await create(parent, "approval");
  const draft = await create(parent, "Draft");
  const read = async () => (await connect(parent)).views[0].threads;
  async function organize(id: string, state: import("@tuki/protocol").ThreadOrganization) {
    const owner = await connect(id);
    await thread(owner, id).act({
      type: "setOrganization",
      state,
      revision: owner.views[0].threads[id]!.organizationRevision!,
    });
  }
  await organize(parent, { type: "settled" });
  const settled = await read();
  assert.equal(
    settled[child]?.organization?.type,
    "settled",
    "Settle the finished child with its parent",
  );
  assert.equal(settled[grandchild]?.organization?.type, "settled");
  assert.ok(settled[waiting]?.waiting && !settled[waiting]?.organization);
  assert.equal(settled[draft]?.organization, undefined);
  assert.equal(settled[withSide]?.organization, undefined, "Keep the side draft accessible");
  assert.equal(settled[pending]?.organization, undefined, "Keep unfinished work visible");
  await thread(viewer, waiting).act({ type: "stop" });
  await organize(child, { type: "active" });
  await organize(child, { type: "snoozed", until: Date.now() + 900000 });
  await restartAfter(0);
  await organize(parent, { type: "active" });
  assert.equal((await read())[child]?.organization?.type, "snoozed");
  await organize(child, { type: "active" });
  const snooze = { type: "snoozed", until: Date.now() + 900000 } as const;
  await organize(parent, snooze);
  assert.deepEqual((await read())[child]?.organization, snooze);
  assert.equal((await read())[withSide]?.organization, undefined);
  await organize(parent, { type: "active" });
  assert.equal((await read())[child]?.organization, undefined);
  const archive = async (id: string, archived: boolean) =>
    thread(await connect(id), id).act({ type: "setArchived", archived });
  const reminder = { type: "snoozed", until: Date.now() + 2000 } as const;
  await organize(linked, reminder);
  await organize(parent, { type: "settled" });
  await archive(parent, true);
  const watching = await connect(linked);
  const archived = watching.views[0].threads;
  assert.ok(archived[parent]?.archived && archived[child]?.archived);
  assert.ok(!archived[linked]?.archived, "Keep a separate reminder outside the archive");
  assert.deepEqual(archived[linked]?.organization, reminder);
  await t.waitFor(
    () => {
      const awake = watching.views.findLast((v) => v.threads?.[linked])?.threads?.[linked];
      assert.ok(awake && !awake.organization && !awake.archived);
    },
    { timeout: 6000 },
  );
  assert.ok((await read())[parent]?.archived);
  await archive(parent, false);
  await organize(parent, { type: "active" });
  await archive(parent, true);
  const hidden = await read();
  assert.ok(hidden[child]?.archived && hidden[grandchild]?.archived);
  assert.ok(!hidden[draft]?.archived && !hidden[pending]?.archived);
  assert.ok(!hidden[withSide]?.archived && !hidden[side]?.archived);
  const editing = await connect(withSide);
  await editing.request({ type: "watchThread", threadId: side });
  await t.waitFor(() => assert.ok(editing.views.some((v) => v.side?.selected === side)));
  assert.equal(editing.views[0].threads[side]?.draft, "Still writing");
  assert.ok(hidden[linked]?.archived);
  await archive(child, false);
  await archive(child, true);
  await restartAfter(0);
  await archive(parent, false);
  const restored = await read();
  assert.equal(restored[child]?.archived, true);
  assert.ok(!restored[linked]?.archived);
  await organize(parent, { type: "settled" });
  const observer = await connect(parent);
  assert.equal(observer.views[0].threads[linked]?.organization?.type, "settled");
  await thread(observer, parent).act({ type: "submit", text: "Resume" });
  await t.waitFor(
    () =>
      assert.equal(
        observer.views.findLast((v) => v.threads?.[linked])?.threads?.[linked]?.organization,
        undefined,
      ),
    { timeout: 5000 },
  );
});

test("returning a child answer replaces the parent's suggested prompt layout", async (t) => {
  const client = await connect();
  const { root } = await client.request({ type: "projects" });
  const parent = await openThread(t, client, root, { provider: "claude" });
  await thread(client, parent).act({ type: "submit", text: "suggest" });
  const viewer = await connect(parent, true);
  const { act } = thread(viewer, parent);
  await t.waitFor(
    () => {
      assert.equal(latestChat(viewer, parent)?.status, "ready");
      assert.ok(latestChat(viewer, parent)?.suggestions?.length);
    },
    { timeout: 15000 },
  );
  const suggestion = latestChat(viewer, parent)?.suggestions?.[0];
  assert.ok(suggestion);
  await act({ type: "useSuggestion", id: suggestion.id });
  assert.ok((await connect(parent)).views[0].chat.suggestedDraftId);
  const child = await openThread(t, client, root, { provider: "claude", parentId: parent });
  await thread(client, child).act({ type: "submit", text: "Child result" });
  const received = (c: RpcClient, id: string, text: string) =>
    c.views.some(
      (v) =>
        v.selected === id &&
        v.entries?.changed.some(([, e]) => e.type === "agent" && e.text === text),
    );
  await t.waitFor(
    () => {
      assert.ok(received(client, child, "Received: Child result"));
      assert.equal(latestChat(client, child)?.status, "ready");
    },
    { timeout: 15000 },
  );
  const { threads } = (await connect(parent)).views[0];
  const target = threads[parent]!;
  await act({
    type: "returnToParent",
    childId: child,
    answerRevision: threads[child]!.answerRevision!,
    draftRevision: target.draftRevision!,
    reviewed: {
      draft: target.draft,
      provider: target.provider,
      files: [],
      attachmentIds: [],
    },
  });
  const snapshot = (await connect(parent)).views[0];
  const { draft } = snapshot.threads[parent]!;
  assert.match(draft, /^Suggested next step\n\nFrom .+\nReceived: Child result$/);
  assert.equal(snapshot.chat.suggestedDraftId, undefined);
  await act({ type: "submit", text: draft });
  await t.waitFor(() => assert.ok(received(viewer, parent, "Received: " + draft)), {
    timeout: 15000,
  });
});

test("two viewers revoking browser access leave it disabled", async () => {
  const threadId = primary.views[0].selected;
  const set = (client: RpcClient, enabled: boolean) =>
    client.request({ type: "thread", threadId, action: { type: "setBrowserAccess", enabled } });
  await assert.rejects(
    primary.requestRaw({ type: "thread", threadId, action: { type: "setBrowserAccess" } }),
    /Invalid workspace command/,
  );
  await set(primary, true);
  const second = await connect(threadId);
  assert.equal(second.views[0].chat.browserAccess, true);
  await Promise.all([set(primary, false), set(second, false)]);
  assert.equal((await connect(threadId)).views[0].chat.browserAccess, false);
});

test("a starter from a stale window cannot send over another viewer's draft", async () => {
  const threadId = primary.views[0].selected;
  const stale = await connect(threadId, true);
  const owner = thread(primary, threadId);
  const { act } = thread(stale, threadId);
  const provider = stale.views[0].threads[threadId]!.provider;
  const submit = { type: "submit", text: "Start a quiz", starterProvider: provider } as const;
  await assert.rejects(act({ ...submit, starterProvider: "other" }), /thread changed/);
  await owner.act({ type: "setDraft", draft: "Keep this draft" });
  await assert.rejects(act(submit), /thread changed/);
  const fresh = (await connect(threadId)).views[0];
  assert.equal(fresh.threads[threadId]?.draft, "Keep this draft");
  assert.deepEqual(fresh.outbox.queue, []);
  assert.equal(fresh.entries.length, 0);
  await owner.act({ type: "setDraft", draft: "" });
});

test("removing an attachment from a stale view preserves a newer attachment", async () => {
  const threadId = primary.views[0].selected;
  const act = (client: RpcClient, action: ThreadAction) =>
    client.request({ type: "thread", threadId, action });
  const image = { mimeType: "image/png", data: "QQ==", name: "diagram.png" };
  for (const name of ["../image.png", "folder\\file", "", ".", "a\u202eb", "x".repeat(256)]) {
    await assert.rejects(
      act(primary, { type: "attachImages", images: [{ ...image, name }] }),
      /Invalid attachment name/,
    );
  }
  await act(primary, { type: "attachImages", images: [image] });
  const stale = await connect(threadId);
  await act(primary, { type: "attachImages", images: [image] });
  const old = stale.views[0].outbox.images[0];
  assert.ok(old);
  assert.equal(old.name, image.name);
  const remove: ThreadAction = { type: "removeImage", id: old.id };
  const submit: ThreadAction = { type: "submit", text: "stale", attachmentIds: [old.id] };
  await assert.rejects(act(stale, submit), /Attachments changed/);
  const { images } = (await connect(threadId)).views[0].outbox;
  const reversed = images.map((item) => item.id).reverse();
  await assert.rejects(act(primary, { ...submit, attachmentIds: reversed }), /Attachments changed/);
  await act(stale, remove);
  await assert.rejects(act(primary, remove), /already removed/);
  const state = (await connect(threadId)).views[0];
  assert.equal(state.threads[threadId]?.hasAttachments, true);
  assert.equal(state.outbox.images.length, 1);
  assert.ok(state.outbox.images[0]);
  assert.notEqual(state.outbox.images[0].id, old.id);
  assert.equal(state.outbox.images[0].data, image.data);
  assert.equal(state.outbox.images[0].name, image.name);
  assert.deepEqual(state.outbox.queue, []);
  assert.equal(state.entries.length, 0);
  await act(primary, { type: "removeImage", id: state.outbox.images[0].id });
  assert.equal((await connect(threadId)).views[0].threads[threadId]?.hasAttachments, undefined);
});

test("a rejected screenshot pair leaves every attachment and the draft intact", async (t) => {
  const viewer = await connect();
  const { root } = await viewer.request({ type: "projects" });
  const draft = "Keep the original color.";
  const id = await openThread(t, viewer, root, { provider: "claude", draft });
  const { act } = thread(viewer, id);
  const pair = ["Before.png", "After.png"].map((name) => ({
    name,
    mimeType: "image/png",
    data: "YQ==",
  }));
  const other = thread(await connect(id), id);
  await other.act({
    type: "attachImages",
    images: [{ mimeType: "text/plain", data: "eA==", name: "notes.txt" }],
  });
  const first = (await connect(id)).views[0].outbox.images;
  await assert.rejects(
    act({ type: "attachImages", expectedProvider: "codex", images: pair }),
    /agent changed/,
  );
  await assert.rejects(
    act({
      type: "attachImages",
      images: pair.map((image) => ({
        ...image,
        data: "A".repeat(6 * 1024 * 1024),
      })),
    }),
    /9 MiB/,
  );
  assert.deepEqual((await connect(id)).views[0].outbox.images, first);
  await other.act({
    type: "attachImages",
    images: [...pair, ...pair, ...pair],
  });
  const existing = (await connect(id)).views[0].outbox.images;
  assert.equal(existing.length, 7);
  await assert.rejects(act({ type: "attachImages", images: pair }), /eight files/);
  const fresh = (await connect(id)).views[0];
  assert.deepEqual(fresh.outbox.images, existing);
  assert.equal(fresh.threads[id]!.draft, draft);
  assert.equal(fresh.entries.length, 0);
  assert.deepEqual(fresh.outbox.queue, []);
});

test("remembered models are checked against the new session before selection", async (t) => {
  const threadId = primary.views[0].selected;
  const viewer = await connect(threadId);
  const choose = (model: string, from = "claude") =>
    primary.request({
      type: "thread",
      threadId,
      action: { type: "selectModel", from, provider: "claude", model, handoff: false },
    });
  await assert.rejects(choose("other", "codex"), /current provider/);
  await choose("removed");
  await t.waitFor(
    () =>
      assert.match(latestChat(viewer, threadId)?.modelError ?? "", /Could not select that model/),
    { timeout: 15000 },
  );
  assert.equal(latestChat(viewer, threadId)?.pendingModel, undefined);
  assert.ok(
    viewer.views.every(
      (view) =>
        !view.entries?.changed.some(
          ([, entry]) => "text" in entry && entry.text?.includes("Could not select that model"),
        ),
    ),
  );
  const active = () => latestChat(viewer, threadId)?.options.find((o) => o.id === "model")?.value;
  assert.equal(active(), "demo");
  await assert.rejects(choose("removed"), /available model/);
  await choose("other");
  await t.waitFor(() => assert.equal(active(), "other"), { timeout: 15000 });
  assert.equal(latestChat(viewer, threadId)?.modelError, undefined);
  assert.equal(
    latestChat(await connect(threadId), threadId)?.options.find((o) => o.id === "model")?.value,
    "other",
  );
});

test("two viewers archiving the same conversation leave it archived", async () => {
  const threadId = primary.views[0].selected;
  const second = await connect(threadId);
  const archive: WorkspaceCommand = {
    type: "thread",
    threadId,
    action: {
      type: "setArchived",
      archived: true,
      review: (await primary.request({ type: "threadImpact", threadId, archive: true })).review,
    },
  };
  await assert.rejects(
    primary.requestRaw({ ...archive, action: { type: "setArchived" } }),
    /Invalid workspace command/,
  );
  await Promise.all([primary.request(archive), second.request(archive)]);
  assert.equal((await connect()).views[0].threads[threadId]?.archived, true);
});
test("blank composers are private until typed in and do not survive a restart", async (t) => {
  const { root } = await primary.request({ type: "projects" });
  async function create() {
    const index = primary.views.length;
    const id = await primary.request(newThread(root, { provider: "claude" }));
    await t.waitFor(() =>
      assert.ok(
        primary.views.slice(index).some((v) => v.selected === id && v.threads?.[id]?.transient),
      ),
    );
    return id;
  }
  const blank = await create();
  const draft = await create();
  assert.notEqual(blank, draft);
  const observer = (await connect()).views[0];
  assert.equal(observer.threads[blank], undefined);
  assert.equal(observer.threads[draft], undefined);
  const duplicate = await connect(draft);
  assert.notEqual(duplicate.views[0].selected, draft);
  await assert.rejects(
    duplicate.request({ type: "watchThread", threadId: draft }),
    /another viewer/,
  );
  await assert.rejects(
    duplicate.request({
      type: "thread",
      threadId: draft,
      action: { type: "setDraft", draft: "wrong tab" },
    }),
    /another viewer/,
  );
  await assert.rejects(
    duplicate.request(newThread(root, { provider: "claude", parentId: draft })),
    /another viewer/,
  );
  await assert.rejects(
    duplicate.request({ type: "newSideChat", parentId: draft, draft: "", command: null }),
    /another viewer/,
  );
  assert.equal((await connect()).views[0].threads[draft], undefined);
  await primary.close();
  const reconnected = await connect(draft);
  assert.equal(reconnected.views[0].selected, draft);
  await reconnected.request({
    type: "thread",
    threadId: draft,
    action: { type: "setDraft", draft: "Keep this" },
  });
  assert.equal((await connect()).views[0].threads[draft]?.draft, "Keep this");
  await restartAfter(0);
  assert.equal(primary.views[0].threads[blank], undefined);
  assert.equal(primary.views[0].threads[draft]?.draft, "Keep this");
});

test("organization survives restart, wakes on new work and signals a completed turn to another viewer", async (t) => {
  const id = primary.views.at(-1)!.selected;
  const { act } = thread(primary, id);
  await act({ type: "setDraft", draft: "organize" });
  const other = await connect(id, true);
  const summary = (viewer: RpcClient) =>
    viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id];
  const initial = summary(other)!.organizationRevision!;
  await act({ type: "setOrganization", revision: initial, state: { type: "settled" } });
  await assert.rejects(
    thread(other, id).act({
      type: "setOrganization",
      revision: initial,
      state: { type: "active" },
    }),
    /changed/,
  );
  await t.waitFor(() => assert.equal(summary(other)?.organization?.type, "settled"));
  await restartAfter(Date.now());
  const reopened = await connect(id);
  assert.equal(summary(reopened)?.organization?.type, "settled");
  const viewer = await connect();
  const run = thread(reopened, id).act;
  const revision = summary(reopened)!.organizationRevision!;
  await assert.rejects(
    reopened.requestRaw({
      type: "thread",
      threadId: id,
      action: { type: "setOrganization", revision, state: { type: "snoozed" } },
    }),
    /Invalid/,
  );
  await assert.rejects(
    run({ type: "setOrganization", revision, state: { type: "snoozed", until: Date.now() - 1 } }),
    /future/,
  );
  const until = Date.now() + 1600;
  await run({ type: "setOrganization", revision, state: { type: "snoozed", until } });
  await t.waitFor(() =>
    assert.deepEqual(summary(viewer)?.organization, { type: "snoozed", until }),
  );
  await t.waitFor(() => assert.equal(summary(viewer)?.organization, undefined), { timeout: 5000 });
  assert.equal(summary(viewer)?.wokeAt, until);
  await run({
    type: "setOrganization",
    revision: summary(viewer)!.organizationRevision!,
    state: { type: "settled" },
  });
  await run({ type: "submit", text: "organize" });
  await t.waitFor(() => assert.ok(summary(viewer)?.completedTurn), { timeout: 15000 });
  assert.equal(summary(viewer)?.organization, undefined);
  const completed = summary(viewer)?.completedTurn;
  await run({ type: "setDraft", draft: "later" });
  assert.equal(summary(await connect(id))?.completedTurn, completed);
});

test("Undo restores the exact snooze and refuses another viewer's later edit", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request(newThread(root, { provider: "claude", draft: "Keep this" }));
  const { act } = thread(primary, id);
  const read = async () => (await connect(id)).views[0].threads[id]!;
  const until = Date.now() + 3600000;
  const snooze = { type: "snoozed", until } as const;
  await act({
    type: "setOrganization",
    revision: (await read()).organizationRevision!,
    state: snooze,
    undoId: "snooze",
  });
  const settle = async (undoId: string) => {
    const { settlement } = await primary.request({
      type: "threadImpact",
      threadId: id,
      settle: true,
    });
    await act({
      type: "setOrganization",
      revision: (await read()).organizationRevision!,
      state: { type: "settled" },
      review: settlement!.revision,
      undoId,
    });
    assert.equal((await read()).organization?.type, "settled");
  };
  await settle("first");
  const other = thread(await connect(id), id);
  await assert.rejects(
    other.act({ type: "undoThreadAction", undoId: "first" }),
    /no longer available/,
  );
  await act({ type: "undoThreadAction", undoId: "first" });
  assert.deepEqual((await read()).organization, snooze);
  await settle("second");
  await other.act({ type: "setDraft", draft: "Newer" });
  await assert.rejects(act({ type: "undoThreadAction", undoId: "second" }), /changed/);
  await act({
    type: "attachImages",
    images: [{ mimeType: "image/png", data: "QQ==", name: "map.png" }],
  });
  const original = (await connect(id)).views[0].outbox.images;
  assert.equal(original.length, 1);
  const row = await read();
  assert.equal(row.draft, "Newer");
  assert.equal(row.organization?.type, "settled");
  await act({
    type: "discardDraft",
    undoId: "draft",
    draftRevision: row.draftRevision!,
    reviewed: {
      draft: "Newer",
      provider: row.provider,
      files: row.draftFiles ?? [],
      attachmentIds: original.map((image) => image.id),
    },
  });
  assert.equal((await read()).draft, "");
  assert.deepEqual((await connect(id)).views[0].outbox.images, []);
  await act({ type: "undoThreadAction", undoId: "draft" });
  const restored = (await connect(id)).views[0];
  assert.deepEqual(restored.outbox.images, original);
  assert.deepEqual(restored.threads[id]?.draftFiles, row.draftFiles);
  assert.equal((await read()).draft, "Newer");
  await act({ type: "pin", pinned: true, undoId: "pin" });
  assert.ok((await read()).pinned);
  await act({ type: "undoThreadAction", undoId: "pin" });
  assert.ok(!(await read()).pinned);
  await act({ type: "setArchived", archived: true, undoId: "archive" });
  assert.ok((await read()).archived);
  await act({ type: "undoThreadAction", undoId: "archive" });
  assert.ok(!(await read()).archived);
  await restartAfter(Date.now());
  assert.equal((await read()).draft, "Newer");
  assert.deepEqual((await connect(id)).views[0].outbox.images, original);
});

test("manual unread survives passive visibility and stale bulk reads", async () => {
  const { root } = await primary.request({ type: "projects" });
  const id = await primary.request(newThread(root, { provider: "claude", draft: "Read later" }));
  const { act } = thread(primary, id);
  const read = async () => (await connect()).views[0].threads[id]!;
  await act({ type: "setUnread", unread: true });
  await primary.request({ type: "visibleThreads", main: id, side: null });
  const original = await read();
  assert.equal(original.unread, true);
  assert.ok(original.unreadRevision);
  await act({
    type: "setUnread",
    unread: false,
    revision: original.unreadRevision,
  });
  assert.equal((await read()).unread, false);
  await act({ type: "setUnread", unread: true });
  await primary.request({
    type: "markAllRead",
    revisions: { [id]: original.unreadRevision },
  });
  const next = await read();
  assert.equal(next.unread, true);
  await primary.request({
    type: "markAllRead",
    revisions: { [id]: next.unreadRevision! },
  });
  assert.equal((await read()).unread, false);
});
