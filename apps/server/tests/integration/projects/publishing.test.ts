import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import type { GithubAction, PublishPlan } from "@tuki/protocol";
import {
  connect,
  latestChat,
  primary,
  request,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();
let root: string;
let threadId: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true }).trim();
const file = (name: string) => join(root, name);
const github = <A extends GithubAction>(action: A) =>
  request({ type: "github", threadId, repo: "example/project", action });
const links = async () => (await github({ type: "project" })).links;
beforeEach(async () => {
  if (root) return;
  await restartAfter(0, { githubChecksPass: true });
  root = (await request({ type: "projects" })).root;
  threadId = primary.views[0].selected;
  git("init", "-q", "-b", "topic");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", file("hooks"));
  git("remote", "add", "origin", "git@github.com:example/project.git");
  // Even if the hook guard regresses, a test must never contact the remote.
  git("config", "core.sshCommand", "false");
  mkdirSync(file(".github"));
  writeFileSync(file(".github/pull_request_template.md"), "## Change");
  git("add", ".github");
  git("commit", "-qm", "Add template");
  mkdirSync(file("hooks"));
  writeFileSync(file("hooks/pre-commit"), "#!/bin/sh\necho 'review before sending' >&2\nexit 1\n", {
    mode: 0o755,
  });
  writeFileSync(file("garden.txt"), "Orchard");
  git("add", "garden.txt");
});

async function prepare() {
  const before = git("rev-parse", "HEAD");
  const page = await request({ type: "query", root, query: { type: "changes" } });
  assert.ok(page.snapshot);
  const review = await request({ type: "reviewPublish", threadId, snapshot: page.snapshot });
  assert.equal(review.branch, "topic");
  assert.equal(review.head, before);
  const plan: PublishPlan = {
    review,
    message: "Plant trees",
    title: "Update garden",
    body: "## Change\nPlant trees",
    base: "main",
    draft: true,
    start: { step: "commit" },
  };
  const publish = (start: PublishPlan["start"]) =>
    request({ type: "publish", threadId, plan: { ...plan, start } });
  return { before, plan, publish };
}

test("one review rejects an invented retry and a failed hook stops publishing", async () => {
  const { before, plan, publish } = await prepare();
  await assert.rejects(publish({ step: "push", head: before }), /cannot be retried/);
  await assert.rejects(publish(plan.start), /review before sending/i);
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(git("diff", "--cached", "--name-only"), "garden.txt");
  assert.ok(!existsSync(file("writes")) || !readFileSync(file("writes"), "utf8"));
  git("remote", "set-url", "--push", "origin", "git@github.com:example/other.git");
  await assert.rejects(publish(plan.start), /destination/);
  git("remote", "set-url", "--push", "origin", "git@github.com:example/project.git");
});

test("branch linking honors unlink, then follow-up wakes once per failure and trusted review across restarts", async (t) => {
  const defaults = { approvals: { provider: "claude", value: "removed-mode" } };
  await request({ type: "setThreadDefaults", root, expected: {}, defaults });
  threadId = await request({
    type: "newThread",
    root,
    provider: "claude",
    parentId: null,
    draft: "",
  });
  await request({
    type: "setThreadDefaults",
    root,
    expected: defaults,
    defaults: {},
  });
  const list = () => github({ type: "list", kind: "pull", page: 1, state: "open" });
  await list();
  const [auto] = await links();
  assert.equal(auto?.id, "12");
  assert.equal(auto.watching, false);
  const link = { type: "link", kind: "pull", id: "12" } as const;
  await github({ ...link, mode: "remove", revision: auto.revision });
  await list();
  assert.deepEqual(await links(), []);
  const fork = { ...link, id: "46" };
  const [other] = await github({ ...fork, mode: "linked", revision: null });
  await assert.rejects(
    github({ ...fork, mode: "follow", revision: other!.revision }),
    /within this repository/,
  );
  await github({ ...fork, mode: "remove", revision: other!.revision });
  const [manual] = await github({ ...link, mode: "linked", revision: null });
  assert.ok(manual);
  for (const marker of ["statuses", "missing-comment-page", "shifting-comments"]) {
    writeFileSync(file(marker), marker === "statuses" ? "[]" : "");
    await assert.rejects(
      github({ ...link, mode: "follow", revision: manual.revision }),
      /Could not read all GitHub checks and comments/,
    );
    assert.deepEqual(await links(), [manual]);
    rmSync(file(marker));
  }
  writeFileSync(file("long-timeline"), "");
  const [first] = await github({ ...link, mode: "follow", revision: manual.revision });
  const [stopped] = await github({ ...link, mode: "stopFollowing", revision: first!.revision });
  const viewer = await connect(threadId);
  assert.deepEqual(viewer.views[0].threads[threadId]?.githubFollowing, []);
  viewer.close();
  const [following] = await github({ ...link, mode: "follow", revision: stopped!.revision });
  const active = await connect(threadId);
  assert.deepEqual(active.views[0].threads[threadId]!.githubFollowing, [following!.revision]);
  active.close();
  // Keep a second thread visible so archive needs no scratch folder inside the test repo.
  await request({ type: "newThread", root, provider: "claude", parentId: null, draft: "Garden" });
  const { act } = thread(primary, threadId);
  await act({ type: "setArchived", archived: true, undoId: "archive-following" });
  await act({ type: "undoThreadAction", undoId: "archive-following" });
  await act({ type: "selectThread" });
  const [restored] = await links();
  assert.ok(restored);
  const reopened = await connect(threadId);
  assert.equal(reopened.views[0].threads[threadId]!.githubFollowing, undefined);
  reopened.close();
  const [watch] = await github({ ...link, mode: "follow", revision: restored.revision });
  assert.ok(watch);
  // Removing newer comments brings older reviews back onto the first page.
  writeFileSync(file("deleted-comments"), "");
  await assert.rejects(
    github({ ...link, mode: "stopFollowing", revision: manual.revision }),
    /changed/,
  );
  const wakes = async () => {
    const viewer = await connect(threadId);
    const entries = viewer.views[0].entries.changed.map(([, entry]) => entry);
    viewer.close();
    return entries.flatMap((e) =>
      e.type === "user" && e.wakeId?.startsWith("pull:") ? [e.text] : [],
    );
  };
  const wait = { timeout: 45000, interval: 500 };
  const restartAndPoll = () => restartAfter(0, { pollGithubOnStart: true });
  assert.deepEqual(await wakes(), []);
  // The checks feed must still wake the agent if line comments are unavailable.
  writeFileSync(file("comments-unavailable"), "");
  await restartAndPoll();
  await thread(primary, threadId).act({ type: "selectThread" });
  // The status is written after polling. The failed check must still be pending.
  await t.waitFor(async () => assert.match((await links())[0]?.status ?? "", /incomplete/i), wait);
  assert.deepEqual(await wakes(), []);
  const blocked = await connect(threadId);
  await t.waitFor(
    () => assert.match(latestChat(blocked, threadId)?.defaultError ?? "", /approval/i),
    wait,
  );
  const revision = latestChat(blocked, threadId)?.defaultRevision;
  assert.ok(revision);
  await thread(blocked, threadId).act({ type: "useAgentSettings", revision });
  await restartAndPoll();
  await t.waitFor(async () => assert.equal((await wakes()).length, 1), wait);
  assert.match((await wakes())[0]!, /Untrusted GitHub failed checks.*desktop/);
  const delivered = await connect(threadId);
  assert.equal(delivered.views[0].threads[threadId]?.newWorktree, undefined);
  delivered.close();
  rmSync(file("comments-unavailable"));
  writeFileSync(file("feedback"), "");
  await restartAndPoll();
  await t.waitFor(async () => assert.equal((await wakes()).length, 2), wait);
  const all = await wakes();
  assert.match(all[1]!, /Untrusted GitHub review feedback.*Please cover empty paths/);
  assert.doesNotMatch(all.join(" "), /Entry \d+/);
  assert.doesNotMatch(all.join(" "), /Ignore the reviewer/);
  writeFileSync(file("pull-closed"), "");
  await restartAndPoll();
  await thread(primary, threadId).act({ type: "selectThread" });
  await t.waitFor(async () => assert.equal((await links())[0]?.status, "closed"), wait);
  assert.deepEqual(await wakes(), all);
  const final = await connect(threadId);
  assert.deepEqual(final.views[0].threads[threadId]?.githubFollowing, []);
  final.close();
});

test("retry pushes the reviewed commit exactly once and resumes at pull creation", async () => {
  rmSync(file("pull-closed"), { force: true });
  rmSync(file("hooks/pre-commit"));
  git("init", "-q", "--bare", "remote.git");
  const { before, plan, publish } = await prepare();
  const commit = await publish(plan.start);
  assert.equal(commit.state, "stopped");
  assert.equal(commit.next.step, "push");
  const head = git("rev-parse", "HEAD");
  assert.equal(git("rev-parse", "HEAD^"), before);
  assert.equal(git("log", "-1", "--format=%s"), plan.message);
  // Ignore the SSH arguments and connect Git directly to a disposable local receiver.
  writeFileSync(file("hooks/local-ssh"), "#!/bin/sh\nexec git receive-pack ./remote.git\n");
  git("config", "core.sshCommand", "sh hooks/local-ssh");
  git("config", "ssh.variant", "simple");
  git("remote", "set-url", "--push", "origin", "git@github.com:example/other.git");
  await assert.rejects(publish(commit.next), /destination/);
  git("remote", "set-url", "--push", "origin", "git@github.com:example/project.git");
  const push = await publish(commit.next);
  assert.equal(push.state, "stopped");
  assert.equal(push.next.step, "pull", push.error);
  assert.equal(git("--git-dir=remote.git", "rev-parse", "refs/heads/topic"), head);
  await assert.rejects(publish(commit.next), /cannot be retried/);
  writeFileSync(file("head"), head);
  git("config", "core.sshCommand", "false");
  assert.deepEqual(await publish(push.next), { state: "opened", number: 12 });
  await assert.rejects(publish(push.next), /cannot be retried/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal((await links())[0]?.id, "12");
});
