import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  rmSync,
  rmdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ProjectContext,
  ThreadAction,
  WorktreeBase,
  WorktreeList,
  WorktreeTarget,
  WorkspaceCommand,
} from "@tuki/protocol";
import {
  useServer,
  primary,
  profileDir,
  connect,
  latestChat,
  request,
  restartAfter,
  thread,
  type Snapshot,
  type View,
} from "@tuki/testing/workspace-rpc";

useServer();

test("an incomplete Git scan cannot authorize checkout removal", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  const list = () => viewer.request({ type: "worktrees", ...source });
  const branch = "feature/incomplete";
  const id = await request({
    type: "createWorktree",
    ...source,
    base: baseFor(await list()),
    branch,
    mode: "child",
  });
  const child = await connect(id);
  const path = savedThread(child.views[0], id).workspace;
  const changes = () => child.request({ type: "query", root: path, query: { type: "changes" } });
  const impact = async () =>
    (await viewer.request({ type: "threadImpact", threadId: id })).checkout;
  // A single overlong component cannot be opened even with long paths enabled.
  const warn = () => git("config", "core.excludesFile", join(root, "x".repeat(310)));
  warn();
  assert.equal((await impact())?.dirty, null, "Never report an incomplete scan as clean");
  await assert.rejects(changes(), /could not check all files/i);
  git("config", "--unset", "core.excludesFile");
  assert.equal((await impact())?.dirty, false);
  await act(id, { type: "deleteThread" });
  const target = checkoutFor(await list(), branch);
  assert.ok(!target.removalBlocker);
  warn();
  assert.match(checkoutFor(await list(), branch).removalBlocker ?? "", /could not check/i);
  await assert.rejects(
    viewer.request({ type: "removeWorktree", ...source, target }),
    /could not check/i,
  );
  assert.equal(readFileSync(join(path, "tracked"), "utf8"), "base");
  assert.equal(checkoutFor(await list(), branch).path, path);
});

test(
  "Windows Git sees deep untracked files before checkout removal",
  { skip: process.platform !== "win32" },
  async (t) => {
    const { root } = repository(t);
    const source = await open(root);
    const viewer = await connect(source.threadId);
    const list = () => viewer.request({ type: "worktrees", ...source });
    const branch = "feature/deep";
    const id = await request({
      type: "createWorktree",
      ...source,
      base: baseFor(await list()),
      branch,
      mode: "child",
    });
    const child = await connect(id);
    const path = savedThread(child.views[0], id).workspace;
    const relative = [...Array<string>(5).fill("a".repeat(64)), "draft.txt"].join("/");
    const file = join(path, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "Keep");
    const page = await child.request({
      type: "query",
      root: path,
      query: { type: "changes" },
    });
    assert.ok(page.type === "changes");
    assert.deepEqual(page.changes, [{ path: relative, revision: "untracked", status: "?" }]);
    assert.equal(
      (await viewer.request({ type: "threadImpact", threadId: id })).checkout?.dirty,
      true,
    );
    await act(id, { type: "deleteThread" });
    const target = checkoutFor(await list(), branch);
    assert.match(target.removalBlocker ?? "", /untracked/i);
    await assert.rejects(
      viewer.request({ type: "removeWorktree", ...source, target }),
      /untracked/i,
    );
    assert.equal(readFileSync(file, "utf8"), "Keep");
    assert.equal(readFileSync(join(path, "tracked"), "utf8"), "base");
    assert.equal(checkoutFor(await list(), branch).path, path);
  },
);

test("checkout removal explains the live blocker before any removal request", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId, true);
  const list = () => viewer.request({ type: "worktrees", ...source });
  const branch = "feature/routes";
  const id = await request({
    type: "createWorktree",
    ...source,
    base: baseFor(await list()),
    branch,
    mode: "child",
  });
  const row = async () => checkoutFor(await list(), branch);
  const path = (await row()).path;
  assert.match(
    (await row()).removalBlocker ?? "",
    /thread/i,
    "Identify the linked thread before removal",
  );
  assert.equal((await connect(id)).views[0].threads[id]?.worktreeBranch, branch);
  git("-C", path, "branch", "-m", "feature/renamed");
  await act(id, { type: "selectThread" });
  await t.waitFor(() =>
    assert.equal(
      viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.worktreeBranch,
      "feature/renamed",
    ),
  );
  await act(id, { type: "deleteThread" });
  const renamed = async () => checkoutFor(await list(), "feature/renamed");
  const clean = await renamed();
  assert.ok(!clean.removalBlocker);
  writeFileSync(join(path, "note.txt"), "Keep this note");
  const dirty = await renamed();
  assert.match(dirty.removalBlocker ?? "", /uncommitted|untracked/i, "Warn before removal");
  await assert.rejects(
    viewer.request({ type: "removeWorktree", ...source, target: clean }),
    /untracked/,
  );
  assert.equal(readFileSync(join(path, "note.txt"), "utf8"), "Keep this note");
});

for (const risk of ["assume-unchanged", "skip-worktree", "merge", "cherry-pick"]) {
  test(`checkout removal refuses a clean status during ${risk}`, async (t) => {
    const { root, git } = repository(t);
    const source = await open(root);
    const viewer = await connect(source.threadId);
    const list = () => viewer.request({ type: "worktrees", ...source });
    const branch = "feature/protected";
    const base = baseFor(await list());
    const id = await request({ type: "createWorktree", ...source, branch, base, mode: "child" });
    const row = async () => checkoutFor(await list(), branch);
    const { path } = await row();
    const tracked = join(path, "tracked");
    const local = (...args: string[]) => git("-C", path, ...args);
    const operation = risk === "merge" || risk === "cherry-pick";
    if (operation) {
      writeFileSync(join(root, "tracked"), "theirs");
      git("commit", "-qam", "Incoming change");
      writeFileSync(tracked, "ours");
      local("commit", "-qam", "Local change");
    }
    await act(id, { type: "deleteThread" });
    const target = await row();
    assert.ok(!target.removalBlocker);
    if (operation) {
      assert.throws(() => local(risk, "main"));
      local("checkout", "--ours", "--", "tracked");
      local("add", "tracked");
    } else {
      local("update-index", "--" + risk, "tracked");
      writeFileSync(tracked, "hidden edit");
    }
    assert.equal(local("status", "--porcelain"), "");
    const marker = risk === "merge" ? "MERGE_HEAD" : "CHERRY_PICK_HEAD";
    const reason = operation ? /Git operation/i : /index flags/i;
    const preview = await row();
    const remove = { type: "removeWorktree", ...source, target } satisfies WorkspaceCommand;
    await assert.rejects(viewer.request(remove), reason, "Recheck before removing the checkout");
    assert.match(preview.removalBlocker ?? "", reason, "Explain the blocker before confirmation");
    assert.equal(readFileSync(tracked, "utf8"), operation ? "ours" : "hidden edit");
    assert.equal((await row()).managed, true);
    assert.equal(local("rev-parse", "HEAD"), target.head);
    if (operation) {
      assert.equal(local("rev-parse", marker), git("rev-parse", "main"));
      local(risk, "--abort");
    } else {
      local("update-index", "--no-" + risk, "tracked");
      local("restore", "tracked");
    }
    assert.ok(!(await row()).removalBlocker);
    await viewer.request(remove);
    assert.ok(!existsSync(path));
    assert.equal(git("rev-parse", branch), target.head);
  });
}

test("a checkout used at startup explains why removal must wait for restart", async (t) => {
  const options = await checkoutProfile(t);
  const { root } = repository(t);
  const source = await open(root);
  const list = { type: "worktrees", ...source } as const;
  const branch = "feature/startup";
  const id = await request({
    type: "createWorktree",
    ...source,
    base: baseFor(await request(list)),
    branch,
    mode: "child",
  });
  const workspace = savedThread((await connect(id)).views[0], id).workspace;
  await restartAfter(0, { ...options, workspace });
  await act(source.threadId, { type: "selectThread" });
  await act(id, { type: "deleteThread" });
  const row = checkoutFor(await request(list), branch);
  assert.match(row.removalBlocker ?? "", /restart Tuki/i);
  const remove = { type: "removeWorktree", ...source, target: row } as const;
  await assert.rejects(request(remove), /restart Tuki/i);
  assert.equal(readFileSync(join(workspace, "tracked"), "utf8"), "base");
  await restartAfter(0, options);
  const other = await connect(source.threadId);
  const ready = await removableAfterRestart(() => other.request(list), branch);
  await other.request({ ...remove, target: ready });
  assert.ok(!existsSync(workspace));
});

test("settling checks the actual checkout and refuses stale or missing reviews", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId, true);
  const base = baseFor(await viewer.request({ type: "worktrees", ...source }));
  const threadId = await request({
    type: "createWorktree",
    ...source,
    base,
    branch: "feature/review",
    mode: "child",
  });
  const read = async () => savedThread((await connect(threadId)).views[0], threadId);
  const { workspace: path, organizationRevision } = await read();
  const inspect = async () => {
    const { settlement } = await viewer.request({ type: "threadImpact", threadId, settle: true });
    assert.ok(settlement, "Return the settlement review for the requested checkout");
    return settlement;
  };
  const settle = (review?: string) =>
    act(threadId, {
      type: "setOrganization",
      revision: organizationRevision!,
      state: { type: "settled" },
      review,
    });
  writeFileSync(join(path, "cache"), "ignored");
  const clean = await inspect();
  assert.equal(clean.needsReview, false);
  git("remote", "add", "origin", join(root, "..", "mirror.git"));
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const synced = await inspect();
  assert.equal(synced.needsReview, false);
  git("commit", "--allow-empty", "-qm", "Another branch tip");
  git("-C", path, "merge", "--no-ff", "--no-commit", "main");
  assert.equal(git("-C", path, "status", "--porcelain"), "");
  const pending = await inspect();
  assert.equal(pending.repositories[0]?.dirty, true);
  assert.equal(pending.needsReview, true);
  await assert.rejects(settle(synced.revision), /review/i);
  git("-C", path, "merge", "--abort");
  assert.throws(() => git("-C", path, "cherry-pick", "main"));
  assert.equal(git("-C", path, "rev-parse", "CHERRY_PICK_HEAD"), git("rev-parse", "main"));
  assert.equal(git("-C", path, "status", "--porcelain"), "");
  assert.equal((await inspect()).repositories[0]?.dirty, true);
  await assert.rejects(settle(synced.revision), /review/i);
  git("-C", path, "cherry-pick", "--abort");
  git("update-ref", "-d", "refs/remotes/origin/main");
  assert.match((await inspect()).unavailable ?? "", /remote base/);
  git("remote", "rename", "origin", "upstream");
  git("update-ref", "refs/remotes/upstream/trunk", "HEAD");
  git("symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/trunk");
  assert.equal((await inspect()).needsReview, false);
  git("remote", "remove", "upstream");
  for (const flag of ["assume-unchanged", "skip-worktree"]) {
    git("-C", path, "update-index", "--" + flag, "tracked");
    writeFileSync(join(path, "tracked"), "hidden edit");
    assert.equal(git("-C", path, "status", "--porcelain"), "");
    const hidden = await inspect();
    assert.equal(hidden.repositories[0]?.dirty, null);
    assert.equal(hidden.repositories[0]?.ahead, 0);
    assert.equal(hidden.needsReview, true);
    await assert.rejects(settle(clean.revision), /review/i);
    assert.equal((await read()).organization, undefined);
    assert.equal(readFileSync(join(path, "tracked"), "utf8"), "hidden edit");
    git("-C", path, "update-index", "--no-" + flag, "tracked");
    git("-C", path, "restore", "tracked");
  }
  const marker = join(path, ".git");
  const metadata = readFileSync(marker);
  unlinkSync(marker);
  try {
    const unavailable = await inspect();
    assert.equal(unavailable.repositories[0]?.dirty, null);
    assert.ok(unavailable.needsReview);
  } finally {
    writeFileSync(marker, metadata);
  }
  git("-C", path, "commit", "--allow-empty", "-qm", "Only on this branch");
  const ahead = await inspect();
  assert.deepEqual(ahead.repositories, [{ threadId, dirty: false, ahead: 1, target: "main" }]);
  assert.equal(ahead.needsReview, true);
  await assert.rejects(settle(), /review/i);
  await assert.rejects(settle(clean.revision), /review/i);
  writeFileSync(join(path, "draft.md"), "Keep me");
  await assert.rejects(settle(ahead.revision), /review/i);
  assert.equal((await read()).organization, undefined);
  const dirty = await inspect();
  assert.equal(dirty.repositories[0]?.dirty, true);
  const head = git("-C", path, "rev-parse", "HEAD");
  await settle(dirty.revision);
  assert.equal((await read()).organization?.type, "settled");
  assert.equal(git("-C", path, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(path, "draft.md"), "utf8"), "Keep me");
  assert.equal(savedThread((await connect()).views[0], source.threadId).organization, undefined);
});

test("settling a subfolder checks for hidden edits across the checkout", async (t) => {
  const { root, git } = repository(t);
  const nested = join(root, "nested");
  mkdirSync(nested);
  const { threadId } = await open(nested);
  const inspect = async () =>
    (await request({ type: "threadImpact", threadId, settle: true })).settlement;
  assert.equal((await inspect())?.repositories[0]?.dirty, false);
  git("update-index", "--assume-unchanged", "tracked");
  writeFileSync(join(root, "tracked"), "hidden outside the project");
  assert.equal(git("-C", nested, "status", "--porcelain"), "");
  assert.equal((await inspect())?.repositories[0]?.dirty, null);
});

test("deleting a worktree thread reports local changes and keeps the checkout", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId, true);
  const base = baseFor(await viewer.request({ type: "worktrees", ...source }));
  const id = await request({
    type: "createWorktree",
    ...source,
    base,
    branch: "feature/keep",
    mode: "child",
  });
  const path = savedThread((await connect(id)).views[0], id).workspace;
  const inspect = () => viewer.request({ type: "threadImpact", threadId: id });
  const clean = await inspect();
  assert.equal(clean.checkout?.dirty, false);
  git("-C", path, "update-index", "--assume-unchanged", "tracked");
  assert.equal((await inspect()).checkout?.dirty, null);
  git("-C", path, "update-index", "--no-assume-unchanged", "tracked");
  writeFileSync(join(path, "draft.md"), "Preserve this draft");
  assert.equal((await inspect()).checkout?.dirty, true);
  await assert.rejects(act(id, { type: "deleteThread", review: clean.review }), /review/i);
  await act(id, { type: "deleteThread" });
  assert.equal(readFileSync(join(path, "draft.md"), "utf8"), "Preserve this draft");
  await assert.rejects(inspect());
});

test("removing a selection prefers another conversation in the same project", async (t) => {
  const { root } = repository(t);
  const source = await open(root);
  const client = await connect(source.threadId);
  for (const action of [
    { type: "deleteThread" },
    { type: "setArchived", archived: true },
  ] as const) {
    const id = await client.request({
      type: "newThread",
      root,
      provider: "claude",
      parentId: null,
      draft: "Remove this",
    });
    const other = await open(repository(t).root);
    await act(other.threadId, {
      type: "setDraft",
      draft: "Newer in another project",
    });
    await client.request({
      type: "thread",
      threadId: id,
      action: { type: "selectThread" },
    });
    await t.waitFor(() => assert.equal(client.views.at(-1)?.selected, id));
    const second = await connect(id, true);
    await thread(client, id).act(action);
    if (action.type === "deleteThread")
      await t.waitFor(() => assert.equal(second.views.at(-1)?.selected, source.threadId));
    await t.waitFor(() => assert.notEqual(client.views.at(-1)?.selected, id));
    assert.equal(
      client.views.at(-1)?.selected,
      source.threadId,
      "Keep the selection in this project",
    );
  }
});

function repository(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-checkouts-"));
  t.after(() => dir.remove());
  const root = join(dir.path, "test project");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "tuki@example.com");
  git("config", "core.hooksPath", join(dir.path, "disabled"));
  git("config", "commit.gpgSign", "false");
  git("config", "core.autocrlf", "false");
  writeFileSync(join(root, "tracked"), "base");
  writeFileSync(join(root, ".gitignore"), "cache\n");
  git("add", ".");
  git("commit", "-qm", "base");
  return { root, git };
}
const act = (threadId: string, action: ThreadAction) => thread(primary, threadId).act(action);
async function open(root: string) {
  await request({ type: "addRoot", root });
  return selectFolder(root);
}

async function selectFolder(root: string) {
  const { threads } = (await connect()).views[0];
  const matches = Object.values(threads).filter((row) => row.workspace === root);
  assert.equal(matches.length, 1, "Expected one initial thread in the test folder");
  const threadId = matches[0]!.id;
  await act(threadId, { type: "selectThread" });
  return { root, threadId };
}

function folder(snapshot: View, root: string) {
  assert.ok(snapshot.projectFolders);
  const rows = snapshot.projectFolders.filter((row) => row.root === root);
  assert.equal(rows.length, 1);
  assert.ok(rows[0]);
  return rows[0];
}

function savedThread(snapshot: Snapshot, id: string) {
  const value = snapshot.threads[id];
  assert.ok(value, "expected thread in the saved workspace");
  return value;
}

function baseFor(list: { bases: WorktreeBase[] }, name = "refs/heads/main") {
  const base = list.bases.find((b) => b.name === name);
  assert.ok(base, `missing worktree base ${name}`);
  return base;
}

function checkoutFor(list: WorktreeList, branch: string) {
  const checkout = list.checkouts.find((row) => row.branch === branch);
  assert.ok(checkout, `missing checkout for ${branch}`);
  return checkout;
}

async function checkoutProfile(t: TestContext) {
  // Startup reads every saved branch in turn. Keep earlier projects out of this scan.
  const options = { dataDir: join(profileDir(), randomUUID()) };
  await restartAfter(0, options);
  t.after(() => restartAfter(0));
  return options;
}

async function removableAfterRestart(list: () => Promise<WorktreeList>, branch: string) {
  // Git can still hold the checkout as its working directory on Windows.
  // Await each read directly so a late reply cannot restart polling after teardown.
  let row = checkoutFor(await list(), branch);
  const deadline = Date.now() + 1000;
  while (
    process.platform === "win32" &&
    row.removalBlocker?.startsWith("Close files and programs") &&
    Date.now() < deadline
  ) {
    await delay(50);
    row = checkoutFor(await list(), branch);
  }
  assert.equal(row.inUse, false);
  assert.equal(row.removalBlocker, undefined);
  return row;
}

async function assertManagedCheckout(snapshot: Snapshot, source: string, checkout: string) {
  const owner = folder(snapshot, source);
  assert.ok(owner.id);
  assert.deepEqual(folder(snapshot, checkout), {
    id: owner.id,
    name: owner.name,
    root: checkout,
    primary: false,
    kind: "worktree",
  });
  const profile = (await request({ type: "projects" })).root;
  assert.equal(
    realpathSync.native(dirname(checkout)),
    realpathSync.native(join(profile, "managed", "worktrees", owner.id)),
  );
}

async function agent(t: TestContext, threadId: string) {
  const client = await connect(threadId);
  const { act, call, access } = thread(client, threadId);
  await act({ type: "connect" });
  const grant = () => latestChat(client, threadId)?.workspaceTools;
  await t.waitFor(() => assert.ok(grant()), { timeout: 15000 });
  // Writes are refused until the connection reports its settings.
  await t.waitFor(() => assert.ok(latestChat(client, threadId)?.options.length), {
    timeout: 15000,
  });
  return {
    client,
    call: (name: string, args?: object) => call(t, name, args),
    grant: async (enabled: boolean) => {
      const current = grant();
      assert.ok(current);
      await access(enabled, current.revision);
      await t.waitFor(() => assert.equal(grant()?.enabled, enabled));
    },
  };
}

test("isolated child uses reviewed commit and cwd, stale and unsafe removals fail", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const other = await connect(source.threadId);
  const projectId = folder(other.views[0], root).id;
  assert.ok(projectId);
  await request({ type: "preferences", changes: { labContexts: true, labScheduledTasks: true } });
  const context = {
    type: "projectContext",
    threadId: source.threadId,
    projectId,
  } satisfies WorkspaceCommand;
  const saved: ProjectContext = await other.request({
    ...context,
    type: "saveProjectContext",
    revision: (await other.request(context)).revision,
    instructions: "Include a short test summary.",
    memory: "Prefer a small sample.",
    notes: "Private planning note.",
  });
  const list = (): Promise<WorktreeList> => request({ type: "worktrees", ...source });
  const first = await list();
  assert.equal(first.checkouts.length, 1);
  const base = baseFor(first);
  assert.equal(base.commit, git("rev-parse", "HEAD"));
  const create = {
    type: "createWorktree",
    ...source,
    branch: "feature/try",
    base,
    mode: "child",
  } satisfies WorkspaceCommand;
  await assert.rejects(request({ ...create, branch: "--force" }));
  git("commit", "--allow-empty", "-qm", "advance");
  await assert.rejects(request(create), /changed/);
  create.base = baseFor(await list(), base.name);
  writeFileSync(join(root, "tracked"), "uncommitted");
  await act(source.threadId, { type: "setDraft", draft: "preserve this" });
  const id: string = await request(create);
  const child = await connect(id);
  const meta = savedThread(child.views[0], id);
  await assertManagedCheckout(child.views[0], root, meta.workspace);
  await t.waitFor(() =>
    assert.deepEqual(
      other.views.findLast((view) => view.projectFolders)?.projectFolders,
      child.views[0].projectFolders,
    ),
  );
  assert.equal(meta.parentId, source.threadId);
  assert.equal(meta.draft, "");
  assert.notEqual(meta.workspace, root);
  assert.equal(readFileSync(join(meta.workspace, "tracked"), "utf8"), "base");
  assert.equal(readFileSync(join(root, "tracked"), "utf8"), "uncommitted");
  assert.equal(child.views[0].threads[source.threadId]?.draft, "preserve this");
  await assert.rejects(other.request(create), /branch/i);
  assert.ok(other.views.every((v) => v.selected === source.threadId));
  const checkout = checkoutFor(
    await other.request({ type: "worktrees", ...source }),
    create.branch,
  );
  assert.ok(checkout.managed && checkout.inUse);
  const remove = { type: "removeWorktree", ...source, target: checkout } satisfies WorkspaceCommand;
  await assert.rejects(other.request(remove), /thread|use/i);
  await act(id, { type: "submit", text: "show checkout" });
  await t.waitFor(
    () =>
      assert.ok(
        child.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && resolve(e.text) === resolve(meta.workspace),
          ),
        ),
      ),
    { timeout: 15000 },
  );
  await t.waitFor(() =>
    assert.ok(
      child.views.some(
        (v) => v.threads?.[id]?.busy === false && v.threads[id].title === "show checkout",
      ),
    ),
  );
  writeFileSync(join(meta.workspace, "trail.md"), "Uncommitted");
  const family = await other.request({
    type: "threadImpact",
    threadId: source.threadId,
    settle: true,
  });
  assert.equal(
    family.settlement?.repositories.find((row) => row.threadId === id)?.dirty,
    true,
    "Review a finished child checkout before moving its parent",
  );
  unlinkSync(join(meta.workspace, "trail.md"));
  git("remote", "add", "origin", "git@github.com:example/project.git");
  const parent = savedThread((await connect(source.threadId)).views[0], source.threadId);
  const reviewed = await other.request({
    type: "threadImpact",
    threadId: source.threadId,
    settle: true,
  });
  assert.ok(reviewed.settlement && !reviewed.settlement.unknown);
  const hold = join(profileDir(), "hold-github-read");
  const started = join(profileDir(), "reading-github");
  const firstRoot = root < meta.workspace ? root : meta.workspace;
  const laterBranch = firstRoot === root ? create.branch : "main";
  writeFileSync(
    hold,
    "pulls?state=open&per_page=100&head=example%3A" + encodeURIComponent(laterBranch),
  );
  try {
    const refused = assert.rejects(
      thread(other, source.threadId).act({
        type: "setOrganization",
        state: { type: "settled" },
        review: reviewed.settlement.revision,
        revision: parent.organizationRevision!,
      }),
      /review/i,
    );
    await t.waitFor(() => assert.ok(existsSync(started)), { timeout: 10000 });
    writeFileSync(join(firstRoot, "later.md"), "New work");
    unlinkSync(hold);
    await refused;
    const current = (await connect(source.threadId)).views[0];
    assert.equal(current.threads[source.threadId]?.organization, undefined);
    assert.equal(current.threads[id]?.organization, undefined);
  } finally {
    if (existsSync(hold)) unlinkSync(hold);
    if (existsSync(started)) unlinkSync(started);
    rmSync(join(firstRoot, "later.md"), { force: true });
    git("remote", "remove", "origin");
  }
  assert.deepEqual(await child.request({ ...context, threadId: id }), { ...saved, applied: true });
  for (const text of [saved.instructions, saved.memory, saved.notes]) {
    assert.ok(!JSON.stringify(child.views).includes(text));
    assert.ok(!JSON.stringify(other.views).includes(text));
  }
  await act(id, { type: "deleteThread" });
  await act(source.threadId, { type: "selectThread" });
  assert.ok(first.checkouts[0]);
  await assert.rejects(request({ ...remove, target: first.checkouts[0] }));
  const schedule = await request({
    type: "createSchedule",
    spec: {
      root: meta.workspace,
      provider: "claude",
      name: "Review this checkout",
      prompt: "Review changes",
      timing: { type: "interval", minutes: 60 },
    },
  });
  await assert.rejects(request(remove), /schedules/);
  await request({ type: "deleteSchedule", id: schedule.id, revision: schedule.revision });
  writeFileSync(join(meta.workspace, "cache"), "preserve ignored files");
  await assert.rejects(request(remove), /ignored/);
  rmSync(join(meta.workspace, "cache"));
  await request(remove);
  assert.deepEqual(await other.request(context), saved);
  await t.waitFor(() => {
    const view = other.views.findLast((v) => v.projectFolders);
    assert.ok(view?.projectFolders);
    assert.ok(!view.projectFolders.some((f) => f.root === meta.workspace));
    assert.deepEqual(folder(view, root), folder(child.views[0], root));
  });
  await assert.rejects(other.request(remove), /changed|missing/);
  assert.equal((await list()).checkouts.length, 1);
  assert.equal(git("rev-parse", "feature/try"), create.base.commit);
});

test("Git refusal keeps a registered checkout available for retry", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  const list = { type: "worktrees", ...source } satisfies WorkspaceCommand;
  const base = baseFor(await viewer.request(list));
  const branch = "feature/retry";
  const id = await request({ type: "createWorktree", ...source, branch, base, mode: "child" });
  const target = checkoutFor(await viewer.request(list), branch);
  await act(id, { type: "deleteThread" });
  const remove = { type: "removeWorktree", ...source, target } satisfies WorkspaceCommand;
  // Git refuses to remove a checkout with submodule metadata even when status is clean.
  const modules = join(git("-C", target.path, "rev-parse", "--absolute-git-dir"), "modules");
  mkdirSync(modules);
  assert.match(checkoutFor(await viewer.request(list), branch).removalBlocker ?? "", /submodule/i);
  assert.equal(git("-C", target.path, "status", "--porcelain"), "");
  const failure = await viewer.request(remove).catch((error: unknown) => error);
  assert.ok(failure instanceof Error);
  await restartAfter(0);
  const next = await connect(source.threadId);
  assert.ok(
    checkoutFor(await next.request(list), branch).managed,
    "Keep a registered worktree after Git refuses removal",
  );
  assert.ok(folder(next.views[0], target.path));
  assert.equal(readFileSync(join(target.path, "tracked"), "utf8"), "base");
  assert.equal(git("rev-parse", branch), base.commit);
  assert.match(failure.message, /Git failed/);
  rmdirSync(modules);
  await next.request(remove);
  assert.ok(!existsSync(target.path), "Remove the checkout on retry");
  assert.equal(git("rev-parse", branch), base.commit);
});

async function withLockedFile(locked: string, check: () => Promise<void>) {
  // Let Git read the file for status, but deny deletion until the reader closes.
  const reader = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      '$ErrorActionPreference = "Stop"; $f = [IO.File]::OpenRead($env:TEST_FILE); [Console]::WriteLine("ready"); [Console]::ReadLine() | Out-Null; $f.Dispose()',
    ],
    { env: { ...process.env, TEST_FILE: locked }, windowsHide: true },
  );
  const closed = once(reader, "close");
  try {
    const [ready] = await Promise.race([once(reader.stdout, "data"), closed]);
    assert.equal(String(ready).trim(), "ready");
    await check();
  } finally {
    reader.stdin.end("\n");
    await closed;
  }
}

test(
  "a locked file keeps a managed checkout intact and removable after restart",
  { skip: process.platform !== "win32" && "Windows file sharing rules" },
  async (t) => {
    const options = await checkoutProfile(t);
    const { root, git } = repository(t);
    mkdirSync(join(root, "nested"));
    writeFileSync(join(root, "nested/locked"), "keep");
    git("add", "nested/locked");
    git("commit", "-qm", "nested file");
    const source = await open(root);
    const viewer = await connect(source.threadId);
    const list = { type: "worktrees", ...source } satisfies WorkspaceCommand;
    const base = baseFor(await viewer.request(list));
    const branch = "feature/locked";
    const id = await request({ type: "createWorktree", ...source, branch, base, mode: "child" });
    const target = checkoutFor(await viewer.request(list), branch);
    await act(id, { type: "deleteThread" });
    const remove = { type: "removeWorktree", ...source, target } satisfies WorkspaceCommand;
    const locked = join(target.path, "nested/locked");
    await withLockedFile(locked, async () => {
      const failure = await viewer.request(remove).catch((error: unknown) => error);
      assert.ok(failure instanceof Error);
      assert.ok(
        git("worktree", "list", "--porcelain").includes("branch refs/heads/" + branch),
        "A locked file must keep the Git registration",
      );
      assert.equal(readFileSync(locked, "utf8"), "keep");
      assert.equal(readFileSync(join(target.path, "tracked"), "utf8"), "base");
      assert.equal(git("-C", target.path, "status", "--porcelain"), "");
      const blocked = checkoutFor(await viewer.request(list), branch);
      assert.ok(blocked.managed);
      assert.match(blocked.removalBlocker ?? "", /close.*try again/i);
      assert.match(failure.message, /close.*try again/i);
    });
    await restartAfter(0, options);
    const reopened = await connect(source.threadId);
    const next = await removableAfterRestart(() => reopened.request(list), branch);
    assert.ok(next.managed);
    assert.equal(next.path, target.path);
    await reopened.request(remove);
    assert.equal(existsSync(target.path), false);
    assert.equal(git("rev-parse", branch), base.commit);
    assert.equal((await reopened.request(list)).checkouts.length, 1);
    const after = (await connect(source.threadId)).views[0];
    assert.ok(after.projectFolders);
    assert.ok(!after.projectFolders.some((f) => f.root === target.path));
    assert.ok(folder(after, root));
  },
);

for (const file of ["index", "gitdir"]) {
  test(
    "Git failing to delete the worktree " + file + " does not leave a broken project",
    { skip: process.platform !== "win32" && "Windows file sharing rules" },
    async (t) => {
      const { root, git } = repository(t);
      const source = await open(root);
      const viewer = await connect(source.threadId);
      const list = { type: "worktrees", ...source } satisfies WorkspaceCommand;
      const base = baseFor(await viewer.request(list));
      const branch = "feature/partial-" + file;
      const id = await request({ type: "createWorktree", ...source, branch, base, mode: "child" });
      const target = checkoutFor(await viewer.request(list), branch);
      await act(id, { type: "deleteThread" });
      const other = await connect(source.threadId);
      assert.ok(folder(other.views[0], target.path));
      // Git deletes the checkout before it removes the administrative files outside it.
      const admin = git("-C", target.path, "rev-parse", "--absolute-git-dir");
      await withLockedFile(join(admin, file), async () => {
        await assert.rejects(
          viewer.request({ type: "removeWorktree", ...source, target }),
          /could not finish removing/i,
        );
        assert.equal(existsSync(target.path), false);
        assert.ok(existsSync(join(admin, file)));
        assert.equal(git("rev-parse", branch), base.commit);
        await t.waitFor(() => {
          const changed = other.views.findLast((view) => view.projectFolders);
          assert.ok(changed?.projectFolders);
          assert.ok(!changed.projectFolders.some((f) => f.root === target.path));
          assert.ok(folder(changed, root));
        });
      });
      await restartAfter(0);
      const reopened = await connect(source.threadId);
      assert.ok(reopened.views[0].projectFolders);
      assert.ok(!reopened.views[0].projectFolders.some((f) => f.root === target.path));
      assert.ok(
        !(await reopened.request(list)).checkouts.some(
          (row) => row.path === target.path && row.managed,
        ),
      );
    },
  );
}

test("an active project registered through an alias prevents worktree removal", async (t) => {
  const { root } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  const list = (): Promise<WorktreeList> => viewer.request({ type: "worktrees", ...source });
  const base = baseFor(await list());
  const id: string = await request({
    type: "createWorktree",
    ...source,
    branch: "feature/alias",
    base,
    mode: "child",
  });
  const target = checkoutFor(await list(), "feature/alias");
  await act(id, { type: "deleteThread" });
  // New registrations cannot point into the managed home. A previously
  // registered folder can still be redirected to a checkout after opening.
  const alias = join(root, "..", "alias");
  const previous = join(root, "..", "previous");
  mkdirSync(previous);
  symlinkSync(previous, alias, "junction");
  await request({ type: "addRoot", root: alias });
  unlinkSync(alias);
  symlinkSync(target.path, alias, "junction");
  assert.equal(realpathSync.native(alias), realpathSync.native(target.path));
  await assert.rejects(viewer.request({ type: "removeWorktree", ...source, target }), /in use/);
  assert.ok(existsSync(join(target.path, "tracked")));
  assert.equal((await list()).checkouts.find((c) => c.path === target.path)?.inUse, true);
});

test("a legacy checkout with another linked folder cannot be removed from disk", async (t) => {
  const { root } = repository(t);
  const source = await open(root);
  const { bases }: WorktreeList = await request({ type: "worktrees", ...source });
  assert.ok(bases[0]);
  const id: string = await request({
    type: "createWorktree",
    ...source,
    mode: "child",
    base: bases[0],
    branch: "legacy",
  });
  const checkout = savedThread((await connect(id)).views[0], id).workspace;
  // Simulate a previous version that recorded ownership and no project identity.
  const profile = (await request({ type: "projects" })).root;
  const db = new DatabaseSync(join(profile, "tuki.sqlite3"));
  try {
    assert.equal(db.prepare("DELETE FROM project_folders WHERE root=?").run(checkout).changes, 1);
  } finally {
    db.close();
  }
  await restartAfter(0);
  const child = await connect(id);
  const project = folder(child.views[0], checkout);
  assert.ok(project.primary);
  assert.ok(project.id);
  assert.notEqual(project.id, folder(child.views[0], root).id);
  const linked = join(root, "..", "linked");
  mkdirSync(linked);
  await child.request({ type: "preferences", changes: { labContexts: true } });
  await child.request({ type: "linkFolder", threadId: id, projectId: project.id, root: linked });
  await act(id, { type: "deleteThread" });
  const parent = await connect(source.threadId);
  const list: WorktreeList = await parent.request({ type: "worktrees", ...source });
  const target = list.checkouts.find((row) => row.path === checkout);
  assert.ok(target?.inUse && target.managed);
  await assert.rejects(parent.request({ type: "removeWorktree", ...source, target }), /in use/i);
  assert.equal(readFileSync(join(checkout, "tracked"), "utf8"), "base");
  assert.ok(existsSync(linked));
});

for (const via of ["Link folder", "project tool", "thread import"]) {
  test(`an existing worktree registered by ${via} shows its branch without a restart`, async (t) => {
    const { root, git } = repository(t);
    const { threadId } = await open(root);
    const observer = await connect(threadId);
    const checkout = join(root, "..", "topic");
    git("worktree", "add", "-q", "-b", "topic", checkout);
    if (via === "Link folder") {
      const projectId = folder(observer.views[0], root).id;
      assert.ok(projectId);
      await request({ type: "preferences", changes: { labContexts: true } });
      await request({ type: "linkFolder", threadId, projectId, root: checkout });
    } else if (via === "project tool") {
      const { grant, call } = await agent(t, threadId);
      await grant(true);
      assert.equal((await call("tuki_project_create", { root: checkout })).root, checkout);
    } else {
      await request({
        type: "importThread",
        data: {
          thread: {
            id: crypto.randomUUID(),
            workspace: checkout,
            provider: "codex",
            title: "Imported",
          },
          entries: [],
          usage: [],
        },
      });
    }
    const id = await request({
      type: "newThread",
      root: checkout,
      provider: null,
      parentId: null,
      draft: "Review",
    });
    await t.waitFor(
      () =>
        assert.equal(
          observer.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.worktreeBranch,
          "topic",
        ),
      { timeout: 10000 },
    );
  });
}

test("opening a checkout cannot take ownership from a removed project", async (t) => {
  const { root, git } = repository(t);
  await request({ type: "addRoot", root });
  const path = join(root, "..", "saved");
  git("worktree", "add", "-q", "-b", "saved", path);
  const alias = [path, "..", basename(path)].join(sep);
  const previous = await open(alias);
  const source = await selectFolder(root);
  const viewer = await connect(source.threadId);
  assert.equal(viewer.views[0].selected, source.threadId);
  assert.notEqual(source.threadId, previous.threadId);
  const before = checkoutFor(await viewer.request({ type: "worktrees", ...source }), "saved");
  const projectId = folder(viewer.views[0], alias).id;
  assert.ok(projectId);
  await viewer.request({
    type: "removeProject",
    projectId,
    revision: viewer.views[0].resourceRevision,
  });
  const target = checkoutFor(await viewer.request({ type: "worktrees", ...source }), "saved");
  assert.equal(target.path, before.path);
  await assert.rejects(viewer.request({ type: "openWorktree", ...source, target }), /changed/);
  git("-C", path, "branch", "-m", "renamed");
  await restartAfter(0);
  const other = await connect(source.threadId, true);
  // A folder picker can return the physical path instead of the saved alias.
  await request({ type: "addRoot", root: path });
  await t.waitFor(() =>
    assert.equal(
      other.views.findLast((v) => v.threads?.[previous.threadId])?.threads?.[previous.threadId]
        ?.worktreeBranch,
      "renamed",
    ),
  );
  const restored = (await connect(previous.threadId)).views[0];
  assert.equal(folder(restored, alias).id, projectId);
  assert.equal(restored.threads[previous.threadId]?.workspace, alias);
  assert.ok(!restored.projects.includes(path));
});

test("the main checkout opened from a linked folder keeps its branch after restart", async (t) => {
  const options = await checkoutProfile(t);
  const { root, git } = repository(t);
  const linked = join(root, "..", "linked");
  git("worktree", "add", "-q", "-b", "linked", linked);
  const source = await open(linked);
  const viewer = await connect(source.threadId, true);
  const target = checkoutFor(await viewer.request({ type: "worktrees", ...source }), "main");
  await viewer.request({ type: "openWorktree", ...source, target });
  const id = await t.waitFor(() => {
    const opened = viewer.views.findLast(
      (v) => v.selected && v.selected !== source.threadId,
    )?.selected;
    assert.ok(opened);
    return opened;
  });
  assert.equal((await connect(id)).views[0].threads[id]?.worktreeBranch, "main");
  await restartAfter(0, options);
  const reopened = await connect(source.threadId, true);
  await t.waitFor(() =>
    assert.equal(
      reopened.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.worktreeBranch,
      "main",
    ),
  );
});

test("opening a checkout preserves an existing project, or joins its source without taking ownership", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  const registered = join(root, "..", "registered");
  const foreign = join(root, "..", "foreign");
  git("worktree", "add", "-q", "-b", "registered", registered);
  git("worktree", "add", "-q", "-b", "foreign", foreign);
  const alias = [registered, "..", basename(registered)].join(sep);
  await open(alias);
  const before = (await connect(source.threadId)).views[0];
  const owner = folder(before, root);
  const existing = folder(before, alias);
  assert.notEqual(existing.id, owner.id);
  const checkouts: WorktreeList = await viewer.request({ type: "worktrees", ...source });
  const openTarget = async (branch: string) => {
    const start = viewer.views.length;
    await viewer.request({
      type: "openWorktree",
      ...source,
      target: checkoutFor(checkouts, branch),
    });
    await t.waitFor(() =>
      assert.ok(viewer.views.slice(start).some((view) => view.selected !== source.threadId)),
    );
    const last = viewer.views.at(-1);
    assert.ok(last);
    return last.selected;
  };
  const attached = await openTarget("registered");
  const stillBound = (await connect(attached)).views[0];
  assert.equal(stillBound.threads[attached]?.workspace, alias);
  assert.equal(stillBound.threads[attached]?.worktreeBranch, "registered");
  assert.equal(
    (await viewer.request({ type: "threadImpact", threadId: attached })).checkout?.dirty,
    false,
  );
  assert.deepEqual(stillBound.projectFolders, before.projectFolders);
  await viewer.request({
    type: "thread",
    threadId: source.threadId,
    action: { type: "selectThread" },
  });
  git("-C", registered, "branch", "-m", "renamed");
  await viewer.request({ type: "worktrees", ...source });
  await t.waitFor(() =>
    assert.equal(
      viewer.views.findLast((v) => v.threads?.[attached])?.threads?.[attached]?.worktreeBranch,
      "renamed",
    ),
  );
  const joined = await openTarget("foreign");
  await restartAfter(0);
  const reopened = await connect(source.threadId, true);
  const snapshot = reopened.views[0];
  const checkout = savedThread(snapshot, joined).workspace;
  // Wait for both asynchronous branch reads before testing removal. A running
  // Git process can still hold its working folder open on Windows.
  await t.waitFor(
    () => {
      for (const [id, branch] of [
        [attached, "renamed"],
        [joined, "foreign"],
      ] as const) {
        assert.equal(
          reopened.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.worktreeBranch,
          branch,
        );
      }
    },
    { timeout: 10000 },
  );
  assert.equal(realpathSync.native(checkout), realpathSync.native(foreign));
  assert.deepEqual(folder(snapshot, alias), existing);
  assert.deepEqual(folder(snapshot, checkout), {
    ...owner,
    root: checkout,
    primary: false,
    kind: "worktree",
  });
  const list = await reopened.request({ type: "worktrees", ...source });
  const target = checkoutFor(list, "foreign");
  assert.equal(target.managed, false);
  await act(joined, { type: "deleteThread" });
  await assert.rejects(reopened.request({ type: "removeWorktree", ...source, target }), /changed/i);
  assert.ok(existsSync(join(foreign, "tracked")));
});

test("delegation requires review before its draft can run in a worktree", async (t) => {
  const { root } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  await act(source.threadId, { type: "submit", text: "delegate isolated" });
  const proposal = () =>
    viewer.views.flatMap((v) => Object.values(v.threads ?? {})).find((s) => s?.worktreeProposal);
  const child = await t.waitFor(
    () => {
      const proposed = proposal();
      assert.ok(proposed);
      return proposed;
    },
    { timeout: 15000 },
  );
  assert.ok(child.worktreeProposal);
  assert.equal(child.worktreeProposal.branch, "review/changes");
  assert.equal(child.draft, "Check project files");
  await act(child.id, { type: "selectThread" });
  await assert.rejects(act(child.id, { type: "submit", text: child.draft }), /worktree/i);
  const args = { root, threadId: child.id };
  const { bases }: WorktreeList = await request({ type: "worktrees", ...args });
  assert.ok(bases[0]);
  const command = {
    type: "createWorktree",
    ...args,
    mode: "moveDraft",
    base: bases[0],
    branch: child.worktreeProposal.branch,
  } satisfies WorkspaceCommand;
  assert.equal(await request(command), child.id);
  const after = (await connect(child.id)).views[0];
  const moved = savedThread(after, child.id);
  await assertManagedCheckout(after, root, moved.workspace);
  assert.notEqual(moved.workspace, root);
  assert.equal(moved.draft, child.draft);
  assert.ok(!moved.worktreeProposal);
  assert.equal(after.entries.length, 0);
  await assert.rejects(request(command), /changed/);
});

test("worktree tools stay in scope and a text handoff opens without sending", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const { client: viewer, call, grant } = await agent(t, source.threadId);
  await grant(false);
  assert.match((await call("worktree_list")).error, /workspace tools/i);
  await grant(true);
  assert.match((await call("worktree_status", { root: "/" })).error, /invalid arguments/i);
  const status: { checkout: WorktreeTarget; dirty: boolean } = await call("worktree_status");
  assert.equal(status.checkout.branch, "main");
  assert.equal(status.dirty, false);
  const list: {
    bases: WorktreeBase[];
    checkouts: { checkout: WorktreeTarget }[];
  } = await call("worktree_list");
  assert.equal(list.checkouts.length, 1);
  const base = baseFor(list, "refs/remotes/origin/main");
  assert.equal(base.commit, git("rev-parse", "HEAD"));
  const child: string = await request({
    type: "createWorktree",
    ...source,
    branch: "review/new",
    base,
    mode: "continue",
  });
  const next = (await connect(child)).views[0];
  const handoff = savedThread(next, child);
  assert.equal(handoff.sessionId, undefined);
  assert.match(handoff.draft, /user: tuki:.*worktree_list[\s\S]*agent:/);
  assert.equal(next.entries.length, 0);
  const target = checkoutFor(await viewer.request({ type: "worktrees", ...source }), "review/new");
  await assert.rejects(
    viewer.request({
      type: "openWorktree",
      ...source,
      target: { ...target, head: "0".repeat(40) },
    }),
    /changed/,
  );
  await viewer.request({ type: "openWorktree", ...source, target });
  await t.waitFor(() =>
    assert.ok(
      viewer.views.some(
        (v) => v.selected !== source.threadId && v.threads?.[v.selected]?.workspace === target.path,
      ),
    ),
  );
  await act(source.threadId, { type: "disconnect" });
});

const immediate = {
  start: true,
  title: "Isolated worker",
  task: "show checkout",
  isolation: "worktree",
  branch: "feature/sandbox",
  base: "main",
};

test("No Project refuses viewer, proposed and immediate agent worktrees", async (t) => {
  const client = await connect();
  const previous = client.views[0].selected;
  await client.request({ type: "newScratch", provider: "claude", draft: "" });
  const threadId = await t.waitFor(() => {
    const last = client.views.at(-1);
    assert.ok(last);
    assert.notEqual(last.selected, previous);
    return last.selected;
  });
  assert.equal((await connect(threadId)).views[0].threads[threadId], undefined);
  await client.request({
    type: "thread",
    threadId,
    action: { type: "setDraft", draft: "Check isolation" },
  });
  const snapshot = (await connect(threadId)).views[0];
  const root = savedThread(snapshot, threadId).workspace;
  assert.equal(folder(snapshot, root).id, null);
  await assert.rejects(client.request({ type: "worktrees", root, threadId }), /into a project/i);
  const { call, grant } = await agent(t, threadId);
  await grant(true);
  assert.deepEqual((await call("orchestrator_capabilities")).isolation, ["shared"]);
  assert.match((await call("worktree_status")).error, /into a project/i);
  assert.match(
    (await call("delegate_task", { ...immediate, start: false })).error,
    /into a project/i,
  );
  assert.match((await call("delegate_task", immediate)).error, /into a project/i);
  const current = (await connect(threadId)).views[0];
  assert.ok(!Object.values(current.threads).some((t) => t.parentId === threadId));
  assert.deepEqual(current.projectFolders, snapshot.projectFolders);
  await act(threadId, { type: "disconnect" });
});

test("an isolated agent cannot launch from a repository subfolder", async (t) => {
  const { root, git } = repository(t);
  const nested = join(root, "nested");
  mkdirSync(nested);
  const source = await open(nested);
  const { call, grant } = await agent(t, source.threadId);
  await grant(true);
  assert.match((await call("delegate_task", immediate)).error, /repository root/);
  assert.equal(git("branch", "--list", immediate.branch), "");
  assert.equal((await request({ type: "worktrees", ...source })).checkouts.length, 1);
});

test("a granted agent can launch, follow up, and cancel only its own isolated tasks", async (t) => {
  const { root, git } = repository(t);
  // Git reports a normalized path even when a project was registered through an alias.
  const alias = [root, "..", basename(root)].join(sep);
  const source = await open(alias);
  const { call, grant } = await agent(t, source.threadId);
  await grant(false);
  assert.match((await call("delegate_task", immediate)).error, /workspace tools/i);
  await grant(true);
  assert.match((await call("delegate_task", { ...immediate, base: "HEAD~1" })).error, /changed/);
  assert.match((await call("delegate_task", { ...immediate, branch: "--force" })).error, /branch/i);
  assert.equal(git("branch", "--list", immediate.branch), "");
  git("switch", "-q", "-c", "development");
  writeFileSync(join(root, "tracked"), "newer commit");
  git("commit", "-qam", "update");
  const child = await call("delegate_task", immediate);
  assert.ok(child.taskId, JSON.stringify(child));
  const { taskId, threadId, workspace, branch } = child;
  assert.equal(branch, immediate.branch);
  assert.notEqual(workspace, root);
  assert.equal(readFileSync(join(workspace, "tracked"), "utf8"), "base");
  assert.equal(git("rev-parse", branch), git("rev-parse", "main"));
  const done = await call("task_wait", { taskId });
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(resolve(done.result), resolve(workspace));
  const viewer = await connect(threadId);
  const snapshot = viewer.views[0];
  await assertManagedCheckout(snapshot, alias, workspace);
  const worker = savedThread(snapshot, threadId);
  assert.equal(worker.parentId, source.threadId);
  assert.equal(snapshot.threads[source.threadId]?.workspace, alias);
  assert.equal(worker.workspace, workspace);
  assert.equal(snapshot.chat.workspaceTools?.enabled, false);
  const list: WorktreeList = await request({ type: "worktrees", ...source });
  assert.ok(list.checkouts.some((r) => r.path === workspace && r.managed && r.inUse));
  assert.ok((await call("tuki_thread_read", { threadId })).error);
  await request({ type: "preferences", changes: { agentMessages: "automatic" } });
  const next = await call("tuki_thread_send", { threadId, message: "approval" });
  assert.ok(next.taskId, JSON.stringify(next));
  await t.waitFor(() => assert.ok(viewer.views.some((v) => v.chat?.permissions.length)));
  const runs = (await request({ type: "taskGraph", ...source })).tasks.filter(
    (run) => run.childId === threadId,
  );
  assert.deepEqual(
    runs.map((run) => [run.taskId, run.parentId, run.status]),
    [
      [next.taskId, source.threadId, "waiting"],
      [taskId, source.threadId, "completed"],
    ],
    "the original project includes both receipts from the isolated checkout",
  );
  assert.deepEqual(
    (await viewer.request({ type: "taskGraph", root: workspace, threadId })).tasks
      .filter((run) => run.childId === threadId)
      .map((run) => ({ ...run, waitedMs: undefined })),
    runs.map((run) => ({ ...run, waitedMs: undefined })),
  );
  assert.equal((await call("task_status", { taskId })).result, done.result);
  assert.ok((await call("task_cancel", { taskId })).error);
  const other = await connect(source.threadId);
  await other.request({
    type: "newThread",
    root: alias,
    provider: "claude",
    draft: "Independent task",
    parentId: null,
  });
  const strangerId = await t.waitFor(() => {
    const last = other.views.at(-1);
    assert.ok(last);
    assert.notEqual(last.selected, source.threadId);
    return last.selected;
  });
  const stranger = await agent(t, strangerId);
  await stranger.grant(true);
  const owned = await call("tuki_tasks", { action: "list" });
  assert.ok(owned.tasks.some((task: { taskId: string }) => task.taskId === next.taskId));
  const unrelated = await stranger.call("tuki_tasks", { action: "list" });
  assert.ok(Array.isArray(unrelated.tasks));
  assert.ok(!JSON.stringify(unrelated.tasks).includes(threadId));
  assert.ok((await stranger.call("task_status", { taskId })).error);
  assert.ok((await stranger.call("task_cancel", { taskId: next.taskId })).error);
  await call("task_cancel", { taskId: next.taskId });
  assert.equal((await call("task_wait", { taskId: next.taskId })).status, "cancelled");
  assert.ok((await stranger.call("tuki_thread_send", { threadId, message: "not mine" })).error);
  const project = await call("tuki_project_update", {
    root: workspace,
    title: "Checkout",
    icon: "C",
    provider: "codex",
  });
  assert.equal(project.title, "Checkout");
  assert.equal(project.icon, "C");
  const appearances = (await connect()).views[0].preferences.projectAppearances;
  assert.ok(appearances?.[source.root]);
  assert.equal(appearances[workspace], undefined);
  assert.equal(project.provider, "codex");
  await act(threadId, { type: "deleteThread" });
  await act(source.threadId, { type: "selectThread" });
  assert.match((await call("tuki_project_delete", { root: workspace })).error, /managed/i);
  const target = list.checkouts.find((row) => row.path === workspace);
  assert.ok(target);
  await request({ type: "removeWorktree", ...source, target });
  const prefs = (await connect()).views[0].preferences;
  for (const key of ["projectTitles", "projectIcons", "overrides"] as const) {
    assert.equal(prefs[key]?.[workspace], undefined);
  }
});

function pauseCheckout({ root, git }: ReturnType<typeof repository>) {
  // A local filter pauses the real checkout after Git has created the branch.
  const waiting = join(root, "..", "waiting");
  const release = join(root, "..", "release");
  const gate = join(root, "..", "gate.cjs");
  writeFileSync(
    gate,
    [
      'const fs = require("node:fs");',
      'const { join } = require("node:path");',
      'fs.writeFileSync(join(__dirname, "waiting"), "");',
      "const deadline = Date.now() + 10000;",
      'while (!fs.existsSync(join(__dirname, "release")) && Date.now() < deadline) {',
      "  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);",
      "}",
      "process.stdin.pipe(process.stdout);",
    ].join("\n"),
  );
  writeFileSync(join(root, ".gitattributes"), "tracked filter=gate\n");
  git("add", ".gitattributes");
  git("commit", "-qm", "gate");
  git(
    "config",
    "filter.gate.smudge",
    `node '${gate.replaceAll("\\", "/").replaceAll("'", "'\\''")}'`,
  );
  git("config", "filter.gate.clean", "cat");
  git("config", "filter.gate.required", "true");
  return { waiting, release };
}

test("revoking a grant during checkout rolls back the new branch and worktree", async (t) => {
  const { root, git } = repository(t);
  const { waiting, release } = pauseCheckout({ root, git });
  const source = await open(root);
  const { call, grant } = await agent(t, source.threadId);
  await grant(true);
  const result = call("delegate_task", immediate);
  try {
    await t.waitFor(() => assert.ok(existsSync(waiting)), { timeout: 10000 });
    await grant(false);
  } finally {
    writeFileSync(release, "");
  }
  assert.match((await result).error, /workspace tools/i);
  assert.equal(git("branch", "--list", immediate.branch), "");
  const list = await request({ type: "worktrees", ...source });
  assert.equal(list.checkouts.length, 1);
  const snapshot = (await connect(source.threadId)).views[0];
  assert.ok(!Object.values(snapshot.threads).some((v) => v?.parentId === source.threadId));
});

test("a first-message worktree reviews ignored files, rejects a stale plan and keeps the original draft", async (t) => {
  const { root, git } = repository(t);
  const folder = join(dirname(root), "checkouts");
  mkdirSync(folder);
  writeFileSync(join(root, ".gitignore"), ".env\ncache/\n");
  writeFileSync(join(root, ".env"), "DEMO=example");
  writeFileSync(join(root, "untracked"), "do not copy");
  writeFileSync(join(root, ".worktreeinclude"), "../outside\n.env\n");
  git("add", ".gitignore");
  git("commit", "-qm", "ignore local settings");
  await open(root);
  const defaults = {
    checkout: "worktree",
    branchPrefix: "feature/",
    worktreeFolder: folder,
  } as const;
  await request({ type: "setThreadDefaults", root, expected: {}, defaults });
  await assert.rejects(
    request({ type: "setThreadDefaults", root, expected: {}, defaults: {} }),
    /changed/i,
  );
  const draft = "Build the map";
  const threadId = await request({
    type: "newThread",
    root,
    draft,
    provider: null,
    parentId: null,
  });
  const snapshot = (await connect(threadId)).views[0];
  const current = savedThread(snapshot, threadId);
  assert.equal(current.newWorktree, true);
  const command = {
    type: "prepareDraftWorktree",
    root,
    threadId,
    draftRevision: current.draftRevision!,
  } as const;
  await assert.rejects(request(command), /relative patterns/);
  assert.equal(git("worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  const outside = join(dirname(root), "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "secret"), "outside");
  linkSync(join(outside, "secret"), join(root, "linked"));
  symlinkSync(outside, join(root, "redirect"), process.platform === "win32" ? "junction" : "dir");
  writeFileSync(join(root, ".gitignore"), ".env\ncache/\nlinked\nredirect\n");
  writeFileSync(
    join(root, ".worktreeinclude"),
    ".env\ntracked\nuntracked\ncache/**\nlinked\nredirect/**\n",
  );
  const review = await request(command);
  assert.equal(review.state, "review");
  assert.deepEqual(review.files, [".env"]);
  assert.match(review.branch, /^feature\/build-the-map-/);
  assert.ok(!JSON.stringify(review).includes("DEMO="));
  const accepted = {
    ...command,
    branch: review.branch,
    review: review.revision,
  };
  mkdirSync(join(root, "cache"));
  writeFileSync(join(root, "cache", "local"), "local");
  await assert.rejects(request(accepted), /changed/i);
  const fresh = await request(command);
  assert.equal(fresh.state, "review");
  assert.deepEqual(fresh.files, [".env", "cache/local"]);
  const result = await request({
    ...command,
    branch: fresh.branch,
    review: fresh.revision,
  });
  assert.deepEqual(result, { state: "ready", branch: fresh.branch });
  const moved = savedThread((await connect(threadId)).views[0], threadId);
  assert.equal(dirname(moved.workspace), folder);
  assert.equal(moved.draft, draft);
  assert.equal(moved.newWorktree, undefined);
  assert.equal(readFileSync(join(moved.workspace, ".env"), "utf8"), "DEMO=example");
  assert.equal(readFileSync(join(moved.workspace, "cache", "local"), "utf8"), "local");
  assert.equal(existsSync(join(moved.workspace, "untracked")), false);
  assert.equal(existsSync(join(moved.workspace, "linked")), false);
  assert.equal(existsSync(join(moved.workspace, "redirect")), false);
  await assert.rejects(request(accepted), /changed|review|project/i);
  assert.equal(git("branch", "--show-current"), "main");
});

test("a stored upload follows a draft into a new worktree and survives restart", async (t) => {
  const { root } = repository(t);
  await open(root);
  await request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { checkout: "worktree" },
  });
  const draft = "Inspect uploaded file";
  const id = await request({ type: "newThread", root, draft, provider: null, parentId: null });
  const uploadId = randomUUID();
  const name = "rainfall.xlsx";
  const chunk = 1024 * 1024;
  const size = 2 * chunk;
  for (const offset of [0, chunk]) {
    await act(id, {
      type: "uploadChunk",
      uploadId,
      name,
      size,
      offset,
      data: Buffer.alloc(chunk, offset === 0 ? 42 : 43).toString("base64"),
    });
  }
  await act(id, {
    type: "attachImages",
    images: [
      { name, data: "", mimeType: "application/octet-stream", stored: { id: uploadId, size } },
    ],
  });
  const before = (await connect(id)).views[0];
  const attachmentIds = before.outbox.images.map((file) => file.id);
  assert.equal(attachmentIds.length, 1);
  const result = await request({
    type: "prepareDraftWorktree",
    threadId: id,
    root,
    draftRevision: savedThread(before, id).draftRevision!,
  });
  assert.equal(result.state, "ready");
  await restartAfter(0);
  const viewer = await connect(id);
  const moved = savedThread(viewer.views[0], id);
  assert.notEqual(moved.workspace, root);
  assert.equal(moved.draft, draft);
  assert.deepEqual(
    viewer.views[0].outbox.images.map((file) => file.id),
    attachmentIds,
  );
  await thread(viewer, id).act({ type: "submit", text: draft, attachmentIds });
  await t.waitFor(
    () =>
      assert.ok(
        viewer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text.includes(`Opened .xlsx ${size} 42 43`),
          ),
        ),
      ),
    { timeout: 30000 },
  );
});

test("a new checkout initializes nested submodules over the configured Git transport", async (t) => {
  const outer = repository(t);
  const middle = repository(t);
  const leaf = repository(t);
  // Serve the fixture repositories locally through Git's SSH command. The
  // real checkout still enforces its protocol allowlist on every recursion.
  const home = dirname(outer.root);
  const script = join(home, "fixture-ssh");
  const quote = (path: string) => "'" + path.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'";
  writeFileSync(
    script,
    [
      'case "$*" in',
      "  *example.invalid*middle*) exec git upload-pack " + quote(middle.root) + " ;;",
      "  *example.invalid*leaf*) exec git upload-pack " + quote(leaf.root) + " ;;",
      "  *) exit 1 ;;",
      "esac",
    ].join("\n"),
  );
  outer.git("config", "--file", join(home, ".gitconfig"), "core.sshCommand", "sh " + quote(script));
  outer.git("config", "--file", join(home, ".gitconfig"), "ssh.variant", "ssh");
  for (const [parent, child, name] of [
    [middle, leaf, "leaf"],
    [outer, middle, "middle"],
  ] as const) {
    parent.git(
      "update-index",
      "--add",
      "--cacheinfo",
      "160000",
      child.git("rev-parse", "HEAD"),
      name,
    );
    parent.git("config", "-f", ".gitmodules", "submodule." + name + ".path", name);
    parent.git(
      "config",
      "-f",
      ".gitmodules",
      "submodule." + name + ".url",
      "ssh://example.invalid/" + name,
    );
    parent.git("add", ".gitmodules");
    parent.git("commit", "-qm", "add module");
  }
  await restartAfter(0, { contextHome: home });
  t.after(() => restartAfter(0));
  const root = outer.root;
  await open(root);
  await request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { checkout: "worktree", submodules: true },
  });
  const threadId = await request({
    type: "newThread",
    root,
    draft: "Build the tree",
    provider: null,
    parentId: null,
  });
  const current = savedThread((await connect(threadId)).views[0], threadId);
  const result = await request({
    type: "prepareDraftWorktree",
    root,
    threadId,
    draftRevision: current.draftRevision!,
  });
  assert.equal(result.state, "ready");
  const moved = savedThread((await connect(threadId)).views[0], threadId);
  assert.equal(readFileSync(join(moved.workspace, "middle", "leaf", "tracked"), "utf8"), "base");
});

test("an explicit draft model survives a move without a saved effort", async (t) => {
  const repo = repository(t);
  const { root } = repo;
  const { waiting, release } = pauseCheckout(repo);
  await open(root);
  const viewer = await connect();
  const threadId = await viewer.request({
    type: "newThread",
    root,
    provider: "claude",
    draft: "Review the map",
    parentId: null,
  });
  const selected = () => latestChat(viewer, threadId)?.options.find((o) => o.id === "model")?.value;
  await t.waitFor(() => assert.equal(selected(), "demo"), { timeout: 15000 });
  await thread(viewer, threadId).act({ type: "setOption", configId: "model", value: "other" });
  await t.waitFor(() => assert.equal(selected(), "other"), { timeout: 15000 });
  const draft = savedThread((await connect(threadId)).views[0], threadId);
  const other = await connect(threadId);
  const preparing = viewer.request({
    type: "prepareDraftWorktree",
    threadId,
    root,
    draftRevision: draft.draftRevision!,
  });
  try {
    await t.waitFor(() => assert.ok(existsSync(waiting)), { timeout: 15000 });
    await assert.rejects(
      thread(other, threadId).act({
        type: "submit",
        text: "Review the map",
        expectedModel: "other",
      }),
      /worktree/i,
    );
  } finally {
    writeFileSync(release, "");
  }
  assert.equal((await preparing).state, "ready");
  const moved = await connect(threadId);
  assert.notEqual(savedThread(moved.views[0], threadId).workspace, root);
  await t.waitFor(
    () =>
      assert.equal(
        latestChat(moved, threadId)?.options.find((o) => o.id === "model")?.value,
        "other",
      ),
    { timeout: 15000 },
  );
});

test("restoring branch search leaves a primary checkout movable", async (t) => {
  const { root } = repository(t);
  const { threadId } = await open(root);
  await restartAfter(0);
  const restored = await connect(threadId);
  assert.equal(savedThread(restored.views[0], threadId).workspace, root);
  const moved = join(dirname(root), "moved project");
  renameSync(root, moved);
  assert.equal(readFileSync(join(moved, "tracked"), "utf8"), "base");
});

test("This project finds a primary checkout by its current branch", async (t) => {
  const { root, git } = repository(t);
  git("branch", "-m", "feature/river-path");
  const source = await open(root);
  const viewer = await connect(source.threadId);
  t.after(() => viewer.close());
  const search = (query: string) =>
    viewer.request({ type: "searchThreads", ...source, scope: "project", query });
  const check = (excerpt: string) =>
    t.waitFor(
      async () =>
        assert.deepEqual((await search(excerpt)).hits, [
          { threadId: source.threadId, source: { kind: "branch" }, excerpt },
        ]),
      { timeout: 15000 },
    );
  await check("feature/river-path");
  git("branch", "-m", "feature/lake-path");
  await act(source.threadId, { type: "selectThread" });
  await check("feature/lake-path");
  assert.deepEqual((await search("river-path")).hits, []);
  assert.equal(savedThread(viewer.views[0], source.threadId).worktreeBranch, undefined);
});

test("This project finds a linked checkout by its current branch", async (t) => {
  const { root, git } = repository(t);
  const source = await open(root);
  const viewer = await connect(source.threadId);
  t.after(() => viewer.close());
  const branch = "feature/west-path";
  const id = await request({
    type: "createWorktree",
    ...source,
    base: baseFor(await viewer.request({ type: "worktrees", ...source })),
    branch,
    mode: "child",
  });
  const search = (query: string) =>
    viewer.request({ type: "searchThreads", ...source, scope: "project", query });
  const match = (excerpt: string) => [{ threadId: id, source: { kind: "branch" }, excerpt }];
  assert.deepEqual((await search("WEST-PATH")).hits, match(branch));
  const path = savedThread((await connect(id)).views[0], id).workspace;
  git("-C", path, "branch", "-m", "feature/east-path");
  await act(id, { type: "selectThread" });
  await t.waitFor(
    () =>
      assert.equal(
        viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.worktreeBranch,
        "feature/east-path",
      ),
    { timeout: 15000 },
  );
  assert.deepEqual((await search("east-path")).hits, match("feature/east-path"));
  assert.deepEqual((await search("west-path")).hits, []);
});
