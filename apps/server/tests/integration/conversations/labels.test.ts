import assert from "node:assert/strict";
import { test } from "node:test";
import type { LabelChange } from "@tuki/protocol";
import { createThread, phoneThreads, startPhoneHost } from "@tuki/testing/phone-host";
import {
  useServer,
  connect,
  primary,
  restartAfter,
  createRpcProfile,
} from "@tuki/testing/workspace-rpc";

useServer();
test("two viewers add labels independently, merge without duplicates and reject stale edits", async () => {
  const { root } = await primary.request({ type: "projects" });
  const create = (draft: string) =>
    primary.request({ type: "newThread", root, provider: "claude", draft, parentId: null });
  const first = await create("A"),
    second = await create("B");
  const observer = await connect(second);
  const apply = (change: LabelChange, client = primary) =>
    client.request({ type: "changeLabels", change });
  const catalog = async () => (await connect()).views[0].preferences.threadLabels;
  const make = (name: string) =>
    apply({ type: "create", name, color: "#ab72de", description: "", threadIds: [] });
  await make("CI");
  await make("Build checks");
  await assert.rejects(make(" ci "), /already exists/);
  const [ci, build] = await catalog();
  assert.ok(ci && build);
  const add = (threadIds: string[], id: string, client = primary) =>
    apply({ type: "assign", threadIds, add: [id], remove: [] }, client);
  await Promise.all([add([first, second], ci.id), add([first], build.id, observer)]);
  const before = (await connect()).views[0].threads;
  assert.deepEqual(new Set(before[first]?.labelIds), new Set([ci.id, build.id]));
  await assert.rejects(add([second, "missing"], build.id));
  assert.deepEqual((await connect()).views[0].threads[second]?.labelIds, [ci.id]);
  await apply({ type: "edit", ...ci, name: "Pipeline" });
  await assert.rejects(
    apply({ type: "delete", id: ci.id, revision: ci.revision }, observer),
    /changed/,
  );
  const updated = (await catalog())[0]!;
  await apply({
    type: "merge",
    id: updated.id,
    revision: updated.revision,
    into: build.id,
    intoRevision: build.revision,
  });
  await restartAfter(Date.now());
  assert.deepEqual(await catalog(), [build]);
  const after = (await connect()).views[0].threads;
  for (const id of [first, second]) assert.deepEqual(after[id]?.labelIds, [build.id]);
  await apply({ type: "delete", id: build.id, revision: build.revision });
  await assert.rejects(add([first], build.id));
  assert.deepEqual((await connect()).views[0].threads[first]?.labelIds, []);
});

test("a paired phone can edit only the selected thread and sees its assigned IDs", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const id = await createThread(t, desktop, "Mobile draft");
  const neighbor = await createThread(t, desktop, "Leave alone");
  await phone.request({ type: "thread", threadId: id, action: { type: "selectThread" } });
  const change = {
    type: "create",
    name: "Phone",
    color: "#9676ab",
    description: "",
    threadIds: [id],
  } as const;
  await desktop.request({ type: "changeLabels", change: { ...change, threadIds: [id] } });
  await t.waitFor(() => assert.ok(phoneThreads(phone)[id]?.labelIds?.length));
  const label = phoneThreads(phone)[id]!.labelIds![0]!;
  assert.equal(phone.views.findLast((v) => v.preferences)?.preferences?.threadLabels[0]?.id, label);
  const remove = (threadIds: string[]) =>
    phone.request({
      type: "changeLabels",
      change: { type: "assign", threadIds, remove: [label], add: [] },
    });
  await assert.rejects(remove([neighbor]), /unavailable/);
  await assert.rejects(remove([id, neighbor]), /unavailable/);
  await assert.rejects(
    phone.request({ type: "changeLabels", change: { ...change, threadIds: [] } }),
    /unavailable/,
  );
  await remove([id]);
  await t.waitFor(() => assert.deepEqual(phoneThreads(phone)[id]?.labelIds, []));
});

test("deleting a global label updates closed projects on reopen and restart", async () => {
  using folder = createRpcProfile();
  const root = folder.path;
  await primary.request({ type: "addRoot", root });
  const id = await primary.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "Keep draft",
    parentId: null,
  });
  await primary.request({
    type: "changeLabels",
    change: { type: "create", threadIds: [id], name: "Closed", color: "#da62ad", description: "" },
  });
  const view = (await connect(id)).views[0];
  const label = view.preferences.threadLabels.find((l) => l.name === "Closed")!;
  const projectId = view.projectFolders.find((f) => f.root === root)?.id;
  assert.ok(projectId);
  await primary.request({ type: "removeProject", projectId, revision: view.resourceRevision });
  await primary.request({
    type: "changeLabels",
    change: { type: "delete", id: label.id, revision: label.revision },
  });
  await primary.request({ type: "addRoot", root });
  assert.deepEqual((await connect(id)).views[0].threads[id]?.labelIds, []);
  await restartAfter(0);
  assert.deepEqual((await connect(id)).views[0].threads[id]?.labelIds, []);
});
