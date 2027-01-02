import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { WorkEdit } from "@tuki/protocol";
import {
  connect,
  newThread,
  primary,
  profileDir,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

test("two viewers and a retry after restart keep one manual draft, including cleared text", async () => {
  const root = profileDir();
  const create = (draft: string) => primary.request(newThread(root, { provider: "claude", draft }));
  const ownerId = await create("Keep parent edits");
  const threadId = await create("Another selection");
  const scope = { threadId, root };
  const graph = () => primary.request({ type: "taskGraph", ...scope });
  const edit = async (edit: WorkEdit) =>
    primary.request({
      type: "editWork",
      ...scope,
      ownerId,
      revision: (await graph()).revision,
      edit,
    });
  const title = "Review orchard map";
  await edit({ action: "create", title });
  const { taskId } = (await graph()).tasks[0]!;
  const draft = async () =>
    ({
      type: "draftTask",
      ...scope,
      ownerId,
      taskId,
      revision: (await graph()).revision,
    }) as const;
  const stale = await draft();
  for (const status of ["completed", "cancelled"] as const) {
    await edit({ action: "update", taskId, status });
    await assert.rejects(primary.request(await draft()), /Reopen/);
  }
  await edit({ action: "update", taskId, status: "pending" });
  await assert.rejects(primary.request(stale), /changed/);
  await edit({ action: "create", title });
  const neighbor = (await graph()).tasks.find((x) => x.taskId !== taskId)!;
  const link = {
    type: "setTaskBlocker",
    ...scope,
    taskId,
    blockerId: neighbor.taskId,
    blocked: true,
    revision: (await graph()).revision,
  } as const;
  const other = await connect(threadId, true);
  await other.request(link);
  const updated = await graph();
  const rename = {
    type: "editWork",
    ...scope,
    ownerId,
    revision: link.revision,
    edit: { action: "rename", taskId, title: "Outdated map" },
  } as const;
  await assert.rejects(primary.request(rename), /Tasks changed/);
  await assert.rejects(primary.request({ ...link, blocked: false }), /Tasks changed/);
  await assert.rejects(
    primary.requestRaw({
      ...rename,
      revision: updated.revision,
      edit: { ...rename.edit, title: 0 },
    }),
    /Invalid workspace command/,
  );
  assert.deepEqual(await other.request({ type: "taskGraph", ...scope }), updated);
  const command = await draft();
  await assert.rejects(primary.request({ ...command, ownerId: threadId }), /manual task/);
  await assert.rejects(primary.request({ ...command, threadId: ownerId }), /changed/);
  await assert.rejects(primary.requestRaw({ ...command, taskId: null }));
  // A pre-existing child with the same text has no task identity.
  const legacy = await (
    await connect(ownerId)
  ).request(newThread(root, { provider: "claude", parentId: ownerId, draft: title }));
  const linked = async () =>
    Object.values((await connect(threadId)).views[0].threads).filter(
      (t) => t.manualTaskId === taskId,
    );
  {
    using db = new DatabaseSync(join(root, "tuki.sqlite3"));
    db.exec(`PRAGMA busy_timeout=5000;
    CREATE TRIGGER refuse_draft BEFORE INSERT ON threads WHEN json_extract(NEW.data,'$.manualTaskId') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'refuse draft'); END`);
    await assert.rejects(primary.request(command));
    db.exec("DROP TRIGGER refuse_draft");
    assert.deepEqual(await linked(), []);
  }
  const openDraft = async (viewer: typeof primary) => {
    const id = await viewer.request(command);
    assert.ok(
      viewer.views.some((view) => view.threads?.[id]?.manualTaskId === taskId),
      "Publish the child before the viewer can select it",
    );
    return id;
  };
  const [id, again] = await Promise.all([openDraft(primary), openDraft(other)]);
  assert.equal(again, id, "Both viewers must receive the same conversation");
  assert.notEqual(id, legacy);
  const [child] = await linked();
  assert.equal(child?.id, id);
  assert.equal(child.parentId, ownerId);
  assert.equal(child.draft, title);
  assert.equal((await linked()).length, 1);
  const { act } = thread(await connect(id), id);
  await act({ type: "setDraft", draft: "Keep these edits" });
  await edit({ action: "rename", taskId, title: "Review new map" });
  assert.equal(await other.request(await draft()), id);
  assert.equal((await linked())[0]?.draft, "Keep these edits");
  await act({ type: "setArchived", archived: true });
  await assert.rejects(primary.request(await draft()), /Restore the linked/);
  await act({ type: "setArchived", archived: false });
  await act({ type: "setDraft", draft: "" });
  await restartAfter(0);
  const viewer = await connect(threadId);
  const board = await viewer.request({ type: "taskGraph", ...scope });
  assert.equal(await viewer.request({ ...command, revision: board.revision }), id);
  const rows = await linked();
  assert.deepEqual(
    rows.map((row) => [row.id, row.draft]),
    [[id, ""]],
  );
  assert.equal(viewer.views[0].threads[ownerId]?.draft, "Keep parent edits");
  assert.equal(viewer.views[0].threads[legacy]?.draft, title);
  assert.equal(viewer.views[0].threads[legacy]?.manualTaskId, undefined);
  const item = board.tasks.find((t) => t.taskId === taskId);
  assert.equal(item?.stage, "pending");
  assert.deepEqual(item?.blockers, [neighbor.taskId]);
});
