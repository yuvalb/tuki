import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { useServer, connect, connectViewer, newThread, thread } from "@tuki/testing/workspace-rpc";
import { startPhoneHost } from "@tuki/testing/phone-host";

useServer();

test("a phone sees organization across reconnect without gaining snooze authority", async (t) => {
  const { desktop, phone, url, device, stop } = await startPhoneHost();
  t.after(stop);
  const id = desktop.views[0].selected;
  const owner = thread(desktop, id).act;
  await owner({ type: "setDraft", draft: "Plan the route" });
  await owner({ type: "pin", pinned: true });
  const snapshot = async () => {
    const viewer = await connect(id);
    const revision = viewer.views[0].threads[id]!.organizationRevision!;
    await viewer.close();
    return revision;
  };
  const state = { type: "snoozed", until: Date.now() + 3600000 } as const;
  await owner({ type: "setOrganization", revision: await snapshot(), state });
  const reopened = await connectViewer(new WebSocket(url, { origin: "capacitor://localhost" }), {
    version: 1,
    device,
  });
  t.after(() => reopened.close());
  const saved = reopened.views[0].threads[id]!;
  assert.equal(saved.pinned, true);
  assert.deepEqual(saved.organization, state);
  assert.equal(saved.organizationRevision, await snapshot());
  const latest = () => phone.views.findLast((v) => v.threads?.[id])?.threads?.[id];
  await t.waitFor(() => assert.deepEqual(latest()?.organization, state));
  assert.equal(latest()?.pinned, true);
  assert.equal(latest()?.organizationRevision, saved.organizationRevision);
  await assert.rejects(
    phone.request({ type: "threadImpact", threadId: id, archive: true }),
    /unavailable on a paired phone/,
  );
  const projectId = desktop.views[0].projectFolders.find((f) => f.primary && f.id)!.id!;
  const project = {
    type: "setProjectSnooze",
    projectId,
    revision: reopened.views[0].resourceRevision ?? desktop.views[0].resourceRevision,
    change: { type: "snooze", until: null },
  } as const;
  await assert.rejects(phone.request(project), /unavailable on a paired phone/);
  const host = await connect(id);
  await host.request({ ...project, revision: host.views[0].resourceRevision });
  await t.waitFor(() =>
    assert.deepEqual(phone.views.findLast((v) => v.projectSnoozes)?.projectSnoozes?.[projectId], {
      type: "snoozed",
      until: null,
    }),
  );
  const fresh = await connect(id);
  await fresh.request({
    ...project,
    revision: fresh.views[0].resourceRevision,
    change: { type: "wake" },
  });
  await t.waitFor(() =>
    assert.deepEqual(phone.views.findLast((v) => v.projectSnoozes)?.projectSnoozes, {}),
  );
  await host.close();
  await fresh.close();
  const mobile = thread(phone, id).act;
  const revision = await snapshot();
  await assert.rejects(mobile({ type: "pin", pinned: false }), /unavailable on a paired phone/);
  await assert.rejects(
    mobile({ type: "setOrganization", revision, state: { type: "active" } }),
    /paired phone/,
  );
  await assert.rejects(mobile({ type: "setOrganization", revision, state }), /unavailable/);
  const review = await phone.request({
    type: "threadImpact",
    threadId: id,
    settle: true,
  });
  await assert.rejects(
    mobile({
      type: "setOrganization",
      revision,
      state: { type: "settled" },
      review: review.settlement!.revision,
    }),
    /paired phone/,
  );
  assert.equal(await snapshot(), revision);
  await owner({
    type: "setOrganization",
    revision,
    state: { type: "settled" },
  });
  await t.waitFor(() => assert.equal(latest()?.organization?.type, "settled"));
  await owner({ type: "submit", text: "Plan the route" });
  await t.waitFor(() => assert.ok(desktop.views.some((v) => v.threads?.[id]?.completedTurn)), {
    timeout: 15000,
  });
  await t.waitFor(() => assert.equal(latest()?.organization, undefined));
  assert.equal(latest()?.pinned, true);
});

test("a companion can settle reviewed work, undo its own action and reopen without snooze access", async (t) => {
  const { desktop, phone, stop } = await startPhoneHost();
  t.after(stop);
  const id = desktop.views[0].selected;
  const act = thread(phone, id).act;
  const owner = thread(desktop, id).act;
  const latest = () => phone.views.findLast((v) => v.threads?.[id])!.threads![id]!;
  await owner({ type: "setDraft", draft: "Keep this note" });
  await t.waitFor(() => assert.equal(latest().draft, "Keep this note"));
  const inspect = async () =>
    (await phone.request({ type: "threadImpact", threadId: id, settle: true })).settlement!;
  const first = await inspect();
  assert.equal(first.needsReview, false);
  const revision = latest().organizationRevision!;
  const action = {
    type: "setOrganization",
    revision,
    state: { type: "settled" },
    undoId: crypto.randomUUID(),
  } as const;
  await assert.rejects(act(action), /unavailable/);
  await owner({ type: "setDraft", draft: "New note" });
  await assert.rejects(act({ ...action, review: first.revision }), /changed/i);
  const review = (await inspect()).revision;
  await act({ ...action, review });
  await t.waitFor(() => assert.equal(latest().organization?.type, "settled"));
  const settled = latest().organizationRevision!;
  const undo = { type: "undoThreadAction", undoId: action.undoId } as const;
  await assert.rejects(owner(undo), /no longer available/);
  await act(undo);
  await t.waitFor(() => assert.equal(latest().organization, undefined));
  await act({
    ...action,
    revision: latest().organizationRevision!,
    review: (await inspect()).revision,
  });
  await t.waitFor(() => assert.equal(latest().organization?.type, "settled"));
  await assert.rejects(
    act({
      type: "setOrganization",
      revision: settled,
      state: { type: "active" },
    }),
    /changed/i,
  );
  await act({
    type: "setOrganization",
    revision: latest().organizationRevision!,
    state: { type: "active" },
  });
  await t.waitFor(() => assert.equal(latest().organization, undefined));
  const fresh = await connect(id);
  t.after(() => fresh.close());
  assert.equal(fresh.views[0].threads[id]!.draft, "New note");
  assert.equal(fresh.views[0].threads[id]!.organization, undefined);
});

test("settlement checks unfinished work without exposing host evidence to phones", async (t) => {
  const { desktop, phone, stop, dir } = await startPhoneHost();
  t.after(stop);
  const root = join(dir, "checkout");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "topic", "--template=");
  git("remote", "add", "origin", "git@github.com:example/project.git");
  writeFileSync(join(root, "notes.txt"), "Unfinished");
  await desktop.request({ type: "addRoot", root });
  const threadId = await desktop.request(newThread(root, { draft: "Review changes" }));
  const scope = { threadId, root };
  const create = async (title: string) =>
    desktop.request({
      type: "editWork",
      ...scope,
      ownerId: threadId,
      revision: (await desktop.request({ type: "taskGraph", ...scope })).revision,
      edit: { action: "create", title },
    });
  await create("Private work item");
  const cmd = { type: "threadImpact", threadId, settle: true } as const;
  const local = await desktop.request(cmd);
  assert.ok(local.settlement);
  assert.ok(local.settlement.tasks.some((task) => task.title === "Private work item"));
  assert.ok(local.settlement.repositories.some((repo) => repo.threadId === threadId));
  assert.ok(local.settlement.pulls.some((pull) => pull.title === "Fix search"));
  const impact = await phone.request(cmd);
  assert.equal(impact.tasks + impact.unfinished + impact.remoteTasks, 0);
  const review = impact.settlement!;
  assert.ok(review.needsReview && review.unknown);
  assert.deepEqual(review.tasks, []);
  assert.deepEqual(review.repositories, []);
  assert.deepEqual(review.pulls, []);
  assert.doesNotMatch(JSON.stringify(impact), /Private work item|Fix search|example\/project/);
  const act = thread(phone, threadId).act;
  const action = {
    type: "setOrganization",
    state: { type: "settled" },
    revision: phone.views.findLast((v) => v.threads?.[threadId])!.threads![threadId]!
      .organizationRevision!,
  } as const;
  await create("New task");
  await assert.rejects(act({ ...action, review: review.revision }), /changed/i);
  await act({ ...action, review: (await phone.request(cmd)).settlement!.revision });
  await t.waitFor(() =>
    assert.equal(
      desktop.views.findLast((v) => v.threads?.[threadId])!.threads![threadId]!.organization?.type,
      "settled",
    ),
  );
});
