import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  useServer,
  createRpcProfile,
  newThread,
  primary,
  request,
  connect,
  thread,
  profileDir,
  restartAfter,
} from "@tuki/testing/workspace-rpc";

useServer();

test("only opted-in, clean, finished work settles after an offline merge", async (t) => {
  using checkout = createRpcProfile();
  using tracked = createRpcProfile();
  const root = checkout.path;
  const trackedRoot = tracked.path;
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=demo@example.com",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "Start",
  );
  git("remote", "add", "origin", "git@github.com:example/project.git");
  git("switch", "-q", "-c", "topic");
  git(
    "-c",
    "user.name=Demo",
    "-c",
    "user.email=demo@example.com",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "Add paths",
  );
  writeFileSync(join(profileDir(), "head"), git("rev-parse", "HEAD").toString().trim());
  execFileSync("git", ["clone", "-q", "--local", root, trackedRoot], {
    windowsHide: true,
  });
  execFileSync(
    "git",
    ["-C", trackedRoot, "remote", "set-url", "origin", "git@github.com:example/project.git"],
    { windowsHide: true },
  );
  writeFileSync(join(trackedRoot, "notes.txt"), "Unfinished");
  await request({ type: "addRoot", root: trackedRoot });
  await request({ type: "addRoot", root });
  const threadId = (await connect()).views[0].selected;
  const viewer = await connect(threadId);
  const [other] = await viewer.request({
    type: "trackRepository",
    threadId,
    root,
    path: trackedRoot,
  });
  assert.ok(other);
  const create = async (draft: string, pull = "12", trackedId?: string) => {
    const id = await request(newThread(root, { provider: "claude", draft }));
    await request({
      type: "github",
      trackedId,
      threadId: id,
      repo: "example/project",
      action: {
        type: "link",
        kind: "pull",
        id: pull,
        mode: "linked",
        revision: null,
      },
    });
    return id;
  };
  // The scan reviews oldest first. Wait for the later eligible thread so a
  // skipped row cannot pass just because its review has not started yet.
  const elsewhere = await create("", "12", other.id);
  const old = await create("", "43");
  const local = await create("", "44");
  const clean = await create("");
  const draft = await create("Keep this");
  const never = await create("");
  await thread(primary, never).act({ type: "setNeverSettle", enabled: true });
  assert.ok(!primary.views[0].preferences?.settleClosedPulls);
  assert.ok(!primary.views[0].preferences?.settleIdleDays);
  await request({ type: "preferences", changes: { settleClosedPulls: true } });
  const marker = join(profileDir(), "pull-merged");
  await restartAfter(0, undefined, () => writeFileSync(marker, new Date().toISOString()));
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some((view) => view.threads?.[clean]?.organization?.type === "settled"),
      ),
    { timeout: 45000 },
  );
  const rows = (await connect()).views[0].threads;
  assert.equal(rows[clean]?.settledReason, "PR #12 merged");
  assert.ok(!rows[elsewhere]?.organization);
  assert.ok(!rows[old]?.organization);
  assert.ok(!rows[local]?.organization);
  assert.equal(rows[draft]?.draft, "Keep this");
  assert.ok(!rows[draft]?.organization);
  assert.equal(rows[never]?.neverSettle, true);
  assert.ok(!rows[never]?.organization);
  await request({ type: "preferences", changes: { settleClosedPulls: false } });
  await restartAfter(0);
  assert.equal((await connect()).views[0].threads[clean]?.settledReason, "PR #12 merged");
});

test("idle days use host time and leave new drafts and dirty checkouts active", async (t) => {
  using clean = createRpcProfile();
  using dirty = createRpcProfile();
  execFileSync("git", ["-C", dirty.path, "init", "-q", "-b", "main"], {
    windowsHide: true,
  });
  writeFileSync(join(dirty.path, "notes.txt"), "Keep working");
  const create = async (root: string, draft: string) => {
    await request({ type: "addRoot", root });
    const id = await request(newThread(root, { provider: "claude", draft: "Start" }));
    await thread(await connect(id), id).act({ type: "setDraft", draft });
    return id;
  };
  using woke = createRpcProfile();
  const resumed = await create(woke.path, "");
  const before = (await connect()).views[0];
  const projectId = before.projectFolders.find((f) => f.root === woke.path)!.id!;
  await request({
    type: "setProjectSnooze",
    projectId,
    revision: before.resourceRevision,
    change: { type: "snooze", until: null },
  });
  await request({
    type: "setProjectSnooze",
    projectId,
    revision: (await connect()).views[0].resourceRevision,
    change: { type: "wake" },
  });
  const changed = await create(dirty.path, "");
  const draft = await create(clean.path, "Still working");
  const idle = await create(clean.path, "");
  await request({ type: "preferences", changes: { settleIdleDays: 2 } });
  await assert.rejects(
    request({ type: "preferences", changes: { settleIdleDays: 3651 } }),
    /at most 3650 idle days/,
  );
  assert.equal((await connect()).views[0].preferences.settleIdleDays, 2);
  const path = join(profileDir(), "tuki.sqlite3");
  await restartAfter(0, undefined, () => {
    using db = new DatabaseSync(path);
    // The scan is oldest first. The dirty checkout must finish review before the clean row.
    const age = db.prepare(
      "UPDATE threads SET data=json_set(data,'$.updated',CAST(? AS INTEGER)) WHERE id=?",
    );
    const start = Date.now() - 3 * 86400000;
    age.run(start - 3, resumed);
    age.run(start - 2, changed);
    age.run(start - 1, draft);
    age.run(start, idle);
  });
  await t.waitFor(
    () =>
      assert.ok(primary.views.some((v) => v.threads?.[idle]?.settledReason === "Idle for 3 days")),
    { timeout: 20000 },
  );
  const rows = (await connect()).views[0].threads;
  assert.equal(rows[idle]?.organization?.type, "settled");
  assert.ok(rows[resumed] && !rows[resumed].organization);
  assert.ok(!rows[changed]?.organization);
  assert.ok(!rows[draft]?.organization);
});
