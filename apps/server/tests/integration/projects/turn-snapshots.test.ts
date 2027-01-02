import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { CheckpointAction, TurnSummary } from "@tuki/protocol";
import {
  connect,
  newThread,
  primary,
  profileDir,
  request,
  requiredChat,
  restartAfter,
  thread,
  useServer,
} from "@tuki/testing/workspace-rpc";

useServer();

async function garden(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-garden-"));
  t.after(async () => {
    // Release the scripted agent's working directory before Windows cleanup.
    await restartAfter(0);
    dir.remove();
  });
  const root = join(dir.path, "checkout");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      windowsHide: true,
      encoding: "utf8",
    });
  const write = (name: string, body: string) => writeFileSync(join(root, name), body);
  const read = (name: string) =>
    existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8") : null;
  git("init", "-q", "-b", "main");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", join(dir.path, "disabled"));
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Example");
  git("config", "user.email", "example@example.org");
  write("garden.txt", "Mint");
  write("routes.txt", "Lake\n");
  write("old.txt", "Old\r\n");
  write(".gitignore", "ignored.txt\n");
  git("add", ".");
  git("commit", "-qm", "Garden");
  await request({ type: "addRoot", root });
  const threadId = (await connect()).views[0].selected;
  const { act } = thread(primary, threadId);
  await act({ type: "selectThread" });
  const command = <A extends CheckpointAction>(action: A) =>
    ({ type: "codeCheckpoints", threadId, root, action }) as const;
  const send = async (text: string) => {
    const start = primary.views.length;
    await act({ type: "submit", text });
    let summary: TurnSummary | undefined;
    await t.waitFor(
      () => {
        const changes = primary.views
          .slice(start)
          .filter((v) => v.selected === threadId)
          .flatMap((v) => v.entries?.changed ?? []);
        summary = changes.find(
          ([, e]) =>
            e.type === "agent" && e.text.includes("Finished the garden command.") && e.turnChanges,
        )?.[1].turnChanges;
        assert.ok(summary, "missing shell turn snapshot");
        assert.equal(requiredChat(primary, threadId).status, "ready");
      },
      { timeout: 30000 },
    );
    return summary!;
  };
  const state = () => [
    git("rev-parse", "HEAD"),
    git("branch", "--list"),
    git("stash", "list"),
    git("ls-files", "--stage"),
  ];
  return { git, write, read, threadId, root, command, send, state };
}

test("a shell-only turn excludes pre-existing edits and stays frozen across a later pull", async (t) => {
  const { git, write, read, command, send, state, root } = await garden(t);
  git("switch", "-qc", "upstream");
  write("incoming.txt", "From remote");
  git("add", "incoming.txt");
  git("commit", "-qm", "Incoming");
  git("switch", "-q", "main");
  write("mine.txt", "Staged");
  git("add", "mine.txt");
  write("mine.txt", "My newer draft");
  const before = state();
  const index = readFileSync(join(root, ".git", "index"));
  const turn = await send("Run garden update");
  assert.equal(turn.files, 1);
  assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
  assert.deepEqual(state(), before);
  assert.equal(git("status", "--porcelain"), " M garden.txt\nAM mine.txt\n");
  git("pull", "--ff-only", "--no-rebase", ".", "upstream");
  assert.equal(read("incoming.txt"), "From remote");
  const current = state();
  const { changes } = await request(command({ type: "turn", id: turn.id }));
  assert.deepEqual(changes, [{ path: "garden.txt", created: false, deleted: false }]);
  const diff = await request(command({ type: "compare", id: turn.id, path: "garden.txt" }));
  assert.deepEqual([diff.before, diff.after], ["Mint", "Rosemary"]);
  await assert.rejects(request(command({ type: "compare", id: turn.id, path: "mine.txt" })));
  await assert.rejects(
    request(
      command({
        type: "reviewFiles",
        id: turn.id,
        paths: ["garden.txt"],
        undo: false,
      }),
    ),
    /changed/,
  );
  assert.equal(read("mine.txt"), "My newer draft");
  assert.deepEqual(state(), current);
});

test("restore a reviewed subset or all shell edits and undo after server restart", async (t) => {
  const { write, read, command, send, state, threadId } = await garden(t);
  write("garden.txt", "Personal\r\nnotes");
  const before = state();
  const { id, files, incomplete } = await send("Run garden cleanup");
  assert.equal(files, 3);
  assert.equal(incomplete, true);
  const other = await connect(threadId, true);
  const list = await other.request(command({ type: "turn", id }));
  const paths = list.changes.map((c) => c.path);
  assert.deepEqual(paths, ["garden.txt", "new.txt", "old.txt"]);
  const review = (paths: string[], undo = false) =>
    command({ type: "reviewFiles", id, paths, undo });
  const apply = (preview: string) => command({ type: "applyFiles", id, preview });
  const contents = () => paths.map(read);
  const after = ["Rosemary", "New", null];
  assert.deepEqual(contents(), after);
  await assert.rejects(request(review([])));
  await assert.rejects(request(review(["new.txt", "new.txt"])));
  await assert.rejects(request(review(["ignored.txt"])));
  await assert.rejects(
    primary.requestRaw({
      ...review(paths),
      action: { ...review(paths).action, before: "forged" },
    }),
    /Invalid workspace command/,
  );
  const single = await request(review(["garden.txt"]));
  await assert.rejects(
    other.request(apply(single.preview)),
    /changed/,
    "Reject a different viewer's preview",
  );
  await request(apply(single.preview));
  assert.deepEqual(contents(), ["Personal\r\nnotes", "New", null]);
  await assert.rejects(request(apply(single.preview)));
  await request(apply((await request(review(["garden.txt"], true))).preview));
  assert.deepEqual(contents(), after);
  const stale = await request(review(paths));
  write("new.txt", "Updated elsewhere");
  await assert.rejects(request(apply(stale.preview)), /changed/);
  assert.deepEqual(contents(), ["Rosemary", "Updated elsewhere", null]);
  write("new.txt", "New");
  const all = await request(review(paths));
  assert.deepEqual(
    all.files.map((f) => [f.path, f.before, f.after]),
    [
      ["garden.txt", "Rosemary", "Personal\r\nnotes"],
      ["new.txt", "New", null],
      ["old.txt", null, "Old\r\n"],
    ],
  );
  await request(apply(all.preview));
  assert.deepEqual(contents(), ["Personal\r\nnotes", null, "Old\r\n"]);
  assert.equal(read("ignored.txt"), "Skipped");
  assert.deepEqual(state(), before);
  await restartAfter(0);
  const reopened = await connect(threadId);
  assert.equal(
    await reopened.request(command({ type: "recovery" })),
    id,
    "Keep the restore journal across a restart",
  );
  assert.deepEqual((await reopened.request(command({ type: "turn", id }))).undo, paths);
  const undo = await reopened.request(review(paths, true));
  await reopened.request(apply(undo.preview));
  assert.deepEqual(contents(), after);
  assert.deepEqual(state(), before);
  assert.deepEqual((await reopened.request(command({ type: "turn", id }))).undo, []);
});

test("a live neighbor blocks restore and a changed ignore rule never grants file ownership", async (t) => {
  const { send, command, read, write, root, threadId } = await garden(t);
  write("ignored.txt", "Pre-existing private notes");
  write(".gitignore", "ignored.txt\ndraft.txt\n");
  const { id } = await send("Change garden exclusions");
  const list = await request(command({ type: "turn", id }));
  assert.deepEqual(
    list.changes.map((c) => c.path),
    [".gitignore", "draft.txt", "garden.txt"],
  );
  const paths = [".gitignore", "draft.txt"];
  for (const undo of [false, true]) {
    const { preview } = await request(command({ type: "reviewFiles", id, paths, undo }));
    await request(command({ type: "applyFiles", id, preview }));
    assert.equal(read("draft.txt"), undo ? "Agent draft" : null);
    assert.equal(read("ignored.txt"), "Pre-existing private notes");
  }
  const owner = await connect(threadId, true);
  const preview = command({ type: "reviewFiles", id, paths: ["garden.txt"], undo: false });
  const token = (await owner.request(preview)).preview;
  const neighbor = await primary.request(newThread(root, { provider: "claude" }));
  const { act } = thread(primary, neighbor);
  await act({ type: "submit", text: "edit tracked file" });
  await t.waitFor(() => assert.ok(requiredChat(primary, neighbor).permissions.length), {
    timeout: 30000,
  });
  const permission = requiredChat(primary, neighbor).permissions[0]!;
  try {
    await assert.rejects(owner.request(preview), /using this folder/);
    await assert.rejects(
      owner.request(command({ type: "applyFiles", id, preview: token })),
      /using this folder/,
    );
    assert.equal(read("garden.txt"), "Rosemary");
    assert.equal(read("ignored.txt"), "Pre-existing private notes");
  } finally {
    await act({ type: "respond", requestId: permission.requestId, optionId: null });
  }
});

test("an unborn branch requires every preview page and recovers interrupted restores", async (t) => {
  const { git, command, send, read, write, threadId } = await garden(t);
  git("switch", "--orphan", "fresh");
  const { id, files } = await send("Label garden beds");
  assert.equal(files, 25);
  const paths = (await request(command({ type: "turn", id }))).changes.map((c) => c.path);
  const first = await request(command({ type: "reviewFiles", id, paths, undo: false }));
  assert.equal(first.remaining, 1);
  const apply = (preview: string) => command({ type: "applyFiles", id, preview });
  await assert.rejects(request(apply(first.preview)), /changed/);
  const last = await request(command({ type: "nextFiles", id, preview: first.preview }));
  assert.equal(last.remaining, 0);
  assert.deepEqual(
    [...first.files, ...last.files].map((f) => f.path),
    paths,
  );
  await assert.rejects(request(apply(first.preview)), /changed/);
  await request(apply(last.preview));
  assert.ok(paths.every((name) => read(name) === null));
  // Simulate a crash with one publication still outstanding.
  const db = new DatabaseSync(join(profileDir(), "turns", "history.sqlite3"));
  try {
    assert.equal(db.prepare("UPDATE turns SET interrupted=1 WHERE id=?").run(id).changes, 1);
  } finally {
    db.close();
  }
  write(paths[0]!, "Mint");
  await restartAfter(0);
  const reopened = await connect(threadId);
  const recovery = await reopened.request(command({ type: "reviewFiles", id, paths, undo: true }));
  assert.equal(recovery.remaining, 0);
  assert.deepEqual(
    recovery.files.map((f) => f.path),
    paths.slice(1),
  );
  await reopened.request(apply(recovery.preview));
  assert.ok(paths.every((name) => read(name) === "Mint"));
  assert.equal(await reopened.request(command({ type: "recovery" })), null);
});
