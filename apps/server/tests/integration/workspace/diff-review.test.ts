import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reviewPeer } from "@tuki/testing/paths";
import {
  connect,
  createRpcProfile,
  newThread,
  primary,
  restartAfter,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

test("two isolated reviewers save selected findings to a side chat and a draft moving to a worktree", async (t) => {
  const hold = mkdtempSync(join(tmpdir(), "tuki-review-"));
  process.env.TUKI_TEST_REVIEW_COMMAND = JSON.stringify([
    process.execPath,
    reviewPeer,
    "--hold-review",
    hold,
  ]);
  t.after(() => {
    delete process.env.TUKI_TEST_REVIEW_COMMAND;
  });
  await restartAfter(0);
  const initial = primary.views[0];
  const threadId = initial.selected;
  const project = initial.threads[threadId]!.workspace;
  const models = await primary.request({ type: "diffReviewers" });
  assert.deepEqual(Object.keys(models), ["Test assistant", "Test reviewer"]);
  const destination = await primary.request({
    type: "newSideChat",
    parentId: threadId,
    draft: "",
    command: null,
  });
  const input = {
    type: "reviewDiff",
    threadId,
    destination,
    project,
    reviewer: "Test assistant",
    model: "Standard",
    instructions: "Check the route",
    lines: [
      {
        file: "routes.ts",
        revision: "working",
        line: 7,
        side: "added" as const,
        text: "return routes[0];",
      },
    ],
  } as const;
  const request = { ...input, lines: [...input.lines] };
  await assert.rejects(
    primary.request({ ...request, project: project + "-other" }),
    /project changed/,
  );
  await assert.rejects(primary.request({ ...request, model: "other" }), /verified/);
  await assert.rejects(primary.request({ ...request, lines: [] }), /verify/);
  await assert.rejects(
    primary.requestRaw({
      ...request,
      lines: [{ ...input.lines[0], line: "7" }],
    }),
    /Invalid/,
  );
  for (const reviewer of Object.keys(models)) {
    const pending = primary.request({ ...request, reviewer });
    const [findings] = await Promise.all([
      pending,
      reviewer === "Test assistant" &&
        assert
          .rejects(
            primary.request({
              type: "suggestGit",
              threadId,
              revision: "staged",
              kind: "commit",
            }),
            /Wait for the current comparison or review/,
          )
          .finally(() => rmdirSync(hold)),
    ]);
    assert.deepEqual(findings, [
      {
        file: "routes.ts",
        revision: "working",
        line: 7,
        side: "added",
        severity: "high",
        finding: reviewer + " found a missing check.",
      },
    ]);
  }
  await restartAfter(0);
  const saved = await connect(destination);
  const transcript = JSON.stringify(saved.views[0]);
  for (const reviewer of Object.keys(models))
    assert.ok(transcript.includes(reviewer + " found a missing check."));
  assert.equal(
    (await connect(threadId)).views[0].threads[threadId]!.draft,
    initial.threads[threadId]!.draft,
  );

  // A saved report is a notice. The first send can still move this draft.
  using folder = createRpcProfile();
  const root = join(folder.path, "project");
  const worktreeFolder = join(folder.path, "checkouts");
  mkdirSync(root);
  mkdirSync(worktreeFolder);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--no-gpg-sign",
    "--allow-empty",
    "-qm",
    "Start",
  );
  await primary.request({ type: "addRoot", root });
  await primary.request({
    type: "setThreadDefaults",
    root,
    expected: {},
    defaults: { checkout: "worktree", worktreeFolder },
  });
  const draft = "Check the route";
  const id = await primary.request(newThread(root, { draft }));
  await primary.request({ ...request, project: root, threadId: id, destination: id });
  const before = (await connect(id)).views[0].threads[id]!;
  assert.equal(before.newWorktree, true);
  const moved = await primary.request({
    type: "prepareDraftWorktree",
    threadId: id,
    root,
    draftRevision: before.draftRevision!,
  });
  assert.equal(moved.state, "ready");
  await restartAfter(0);
  const after = (await connect(id)).views[0];
  assert.notEqual(after.threads[id]!.workspace, root);
  assert.equal(after.threads[id]!.draft, draft);
  assert.match(JSON.stringify(after.entries.changed), /Test assistant found a missing check/);
});
