import type { WorkspacePage } from "@tuki/client/shared/workspace";
import type { WorkspaceCommand } from "@tuki/protocol";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { test, type TestContext } from "node:test";
import { peersDir } from "@tuki/testing/paths";
import {
  useServer,
  type Snapshot,
  connect,
  primary,
  request,
  requiredChat,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

async function snapshot(id?: string) {
  const view = (await connect(id)).views[0];
  if (id !== undefined) assert.equal(view.selected, id);
  return view;
}

// A new viewer defaults to the most recently updated chat. A background
// agent can finish after creation, so follow the sender's selection instead.
async function createThread(t: TestContext, command: WorkspaceCommand) {
  const previous = primary.views.at(-1)!.selected;
  const before = primary.views.length;
  await request(command);
  const created = () =>
    primary.views.slice(before).find((v) => v.selected !== previous && v.threads?.[v.selected]);
  await t.waitFor(() => assert.ok(created(), "Sender selected a new thread"));
  const { selected, threads } = created()!;
  const summary = threads?.[selected];
  assert.ok(summary);
  assert.equal(summary.id, selected);
  if ("draft" in command) assert.equal(summary.draft, command.draft);
  return summary;
}

function folder(view: Snapshot) {
  const match = view.projectFolders.find((f) => f.root === view.threads[view.selected]?.workspace);
  assert.ok(match);
  return match;
}

function schedule(root: string) {
  return request({
    type: "createSchedule",
    spec: {
      root,
      name: "Review",
      provider: "claude",
      model: "plus",
      prompt: "Check",
      timing: { type: "interval", minutes: 30 },
    },
  });
}

function workflow(root: string) {
  return request({
    type: "createWorkflow",
    root,
    definition: {
      name: "Publish",
      steps: [{ id: "gate", run: { type: "approval", question: "Publish?" } }],
      trigger: { type: "schedule", timing: { type: "interval", minutes: 60 } },
    },
  });
}

test("removing a project keeps files and history but pauses automation until explicitly resumed", async (t) => {
  const { id } = await createThread(t, { type: "createProject", name: "Field notes", git: false });
  const view = await snapshot(id);
  const { root, id: projectId } = folder(view);
  assert.ok(projectId);
  const file = join(root, "notes.txt");
  writeFileSync(file, "Keep this note");
  await request({ type: "preferences", changes: { labWorkflows: true, labScheduledTasks: true } });
  const task = await schedule(root);
  const flow = await workflow(root);
  const enabled = await request({
    type: "setWorkflowEnabled",
    target: { root, id: flow.id, revision: flow.revision },
    enabled: true,
  });
  for (const item of [task, enabled]) {
    assert.equal(item.enabled, true);
    assert.ok(item.nextRunAt);
  }
  const viewer = await connect(id, true);
  const remove = {
    type: "removeProject",
    projectId,
    revision: viewer.views[0].resourceRevision,
  } as const;
  await thread(primary, id).act({ type: "submit", text: "approval" });
  await t.waitFor(() => assert.ok(viewer.views.some((v) => v.threads?.[id]?.waiting)), {
    timeout: 15000,
  });
  await assert.rejects(viewer.request(remove), /Finish or stop/);
  await thread(primary, id).act({ type: "stop" });
  await t.waitFor(() =>
    assert.equal(viewer.views.findLast((v) => v.threads?.[id])?.threads?.[id]?.busy, false),
  );
  await viewer.request(remove);
  await t.waitFor(() =>
    assert.ok(primary.views.some((v) => v.threads?.[id] === null && v.selected !== id)),
  );
  assert.ok(primary.views.find((v) => v.threads?.[id] === null)?.hiddenThreadIds?.includes(id));
  await restartAfter(0);
  const hidden = await snapshot();
  assert.ok(!hidden.projects.includes(root), "Keep removed project hidden across restart");
  assert.ok(hidden.hiddenThreadIds?.includes(id));
  assert.equal(hidden.threads[id], undefined);
  assert.ok(!hidden.schedules.some((s) => s.id === task.id));
  assert.ok(!hidden.workflows.some((w) => w.id === flow.id));
  assert.equal(readFileSync(file, "utf8"), "Keep this note");
  await assert.rejects(request({ type: "runSchedule", id: task.id, revision: task.revision }));
  const observer = await connect();
  await request({ type: "addRoot", root });
  await t.waitFor(() =>
    assert.ok(
      observer.views.some((v) => v.threads?.[id]),
      "Reopen publishes the restored thread",
    ),
  );
  const restored = await snapshot(id);
  const reopened = observer.views.find((v) => v.threads?.[id]);
  assert.ok(reopened?.hiddenThreadIds && !reopened.hiddenThreadIds.includes(id));
  assert.equal(folder(restored).id, projectId);
  const paused = restored.schedules.find((s) => s.id === task.id);
  assert.equal(paused?.spec.model, "plus");
  for (const item of [paused, restored.workflows.find((w) => w.id === flow.id)]) {
    assert.equal(item?.enabled, false);
    assert.equal(item.nextRunAt, null);
  }
  await assert.rejects(request(remove), /changed/);
  assert.ok((await snapshot()).projects.includes(root));
});

async function isolatedProfile(t: TestContext) {
  const data = mkdtempDisposableSync(join(tmpdir(), "tuki-removal-"));
  t.after(async () => {
    await restartAfter(0);
    data.remove();
  });
  await restartAfter(0, { dataDir: data.path });
  return data.path;
}

test("a moved project blocks terminals and sessions until the folder returns", async (t) => {
  await isolatedProfile(t);
  const { id, workspace: root } = await createThread(t, {
    type: "createProject",
    name: "Trail map",
    git: false,
  });
  const observer = await connect(id);
  const terminal = crypto.randomUUID();
  const open = {
    type: "newThread",
    root,
    provider: "claude",
    draft: "",
    parentId: null,
  } as const;
  const { act } = thread(primary, id);
  await act({ type: "setDraft", draft: "Keep my notes" });
  renameSync(root, root + "-moved");
  const missing = /project folder is unavailable/i;
  const attempts = [
    request({
      type: "terminal",
      command: { type: "open", id: terminal, root, cols: 80, rows: 24 },
    }),
    act({ type: "submit", text: "Keep my notes" }),
    act({ type: "connect" }),
    request({ type: "newSideChat", parentId: id, draft: "", command: null }),
    request({ type: "continueThread", parentId: id, provider: "claude" }),
    request({ type: "query", root, query: { type: "files", path: "" } }),
    request(open),
  ];
  const replies = await Promise.allSettled(attempts);
  assert.deepEqual(
    replies.map((r) => r.status),
    attempts.map(() => "rejected"),
  );
  for (const r of replies) if (r.status === "rejected") assert.match(String(r.reason), missing);
  assert.ok(!primary.terminals.some((packet) => packet.terminal === terminal));
  await t.waitFor(() =>
    assert.ok(observer.views.some((v) => v.unavailableFolders?.includes(root))),
  );
  const blocked = await snapshot(id);
  assert.equal(blocked.threads[id]?.draft, "Keep my notes");
  assert.deepEqual(blocked.entries.changed, []);
  assert.deepEqual(blocked.outbox.queue, []);
  assert.ok(!existsSync(root));
  renameSync(root + "-moved", root);
  await act({ type: "submit", text: "Keep my notes" });
  await t.waitFor(
    () =>
      assert.ok(
        observer.views.some((v) =>
          v.entries?.changed.some(
            ([, e]) => e.type === "agent" && e.text === "Received: Keep my notes",
          ),
        ),
      ),
    { timeout: 15000 },
  );
  assert.ok(
    !observer.views.findLast((v) => v.unavailableFolders)?.unavailableFolders?.includes(root),
  );
  assert.ok(await request(open));
});

test("a moved project pauses messages queued in a live session", async (t) => {
  await isolatedProfile(t);
  const { id, workspace: root } = await createThread(t, {
    type: "createProject",
    name: "Trail map",
    git: false,
  });
  writeFileSync(join(root, ".hold-body"), "");
  const { act } = thread(primary, id);
  await act({ type: "submit", text: "Stream a sample function" });
  const saw = (type: string, text: string) =>
    primary.views.some(
      (v) =>
        v.selected === id &&
        v.entries?.changed.some(
          ([, e]) => e.type === type && "text" in e && e.text?.includes(text),
        ),
    );
  await t.waitFor(() => assert.ok(saw("agent", "function example")), {
    timeout: 15000,
  });
  await act({ type: "submit", text: "Check the map" });
  renameSync(root, root + "-moved");
  await t.waitFor(() => assert.ok(saw("notice", "folder is unavailable")), {
    timeout: 15000,
  });
  const saved = await snapshot(id);
  assert.equal(saved.chat.paused, true);
  assert.deepEqual(
    saved.outbox.queue.map((q) => q.text),
    ["Check the map"],
  );
  assert.ok(!saw("agent", "Received: Check the map"));
  renameSync(root + "-moved", root);
  await act({ type: "resumeQueue", revision: saved.outbox.queueRevision! });
  await t.waitFor(() => assert.ok(saw("agent", "Received: Check the map")), {
    timeout: 15000,
  });
});

test("removed projects still count toward the saved automation limits", async (t) => {
  await isolatedProfile(t);
  await request({ type: "preferences", changes: { labWorkflows: true, labScheduledTasks: true } });
  const { root, id: projectId } = folder(await snapshot());
  assert.ok(projectId);
  await schedule(root);
  await workflow(root);
  const other = await createThread(t, { type: "createProject", name: "Routes", git: false });
  const { resourceRevision } = await snapshot(other.id);
  await request({ type: "removeProject", projectId, revision: resourceRevision });
  for (let i = 1; i < 200; i++) await schedule(other.workspace);
  for (let i = 1; i < 64; i++) await workflow(other.workspace);
  await assert.rejects(workflow(other.workspace), /Remove an old workflow/);
  await assert.rejects(schedule(other.workspace), /Remove an old schedule/);
  await request({ type: "addRoot", root });
  const restored = await snapshot();
  assert.equal(restored.schedules.length, 200);
  assert.equal(restored.workflows.length, 64);
});

test("removing a project waits for another viewer's first draft through reconnect", async (t) => {
  await isolatedProfile(t);
  const view = await snapshot();
  const { root, id: projectId } = folder(view);
  assert.ok(projectId);
  const open = { type: "newThread", root, provider: null, draft: "", parentId: null } as const;
  const writer = await connect();
  const id = await writer.request(open);
  await t.waitFor(() => assert.ok(writer.views.some((v) => v.threads?.[id]?.transient)));
  const remove = { type: "removeProject", projectId, revision: view.resourceRevision } as const;
  await assert.rejects(request(remove), /new thread/i);
  await writer.close();
  await assert.rejects(request(remove), /new thread/i);
  const again = await connect(id);
  assert.equal(again.views[0].selected, id);
  assert.equal(again.views[0].threads[id]?.transient, true);
  await thread(again, id).act({ type: "setDraft", draft: "First words" });
  await request({ ...remove, revision: (await snapshot()).resourceRevision });
  await request({ type: "addRoot", root });
  assert.equal((await snapshot(id)).threads[id]?.draft, "First words");
  await request(open);
  await request({ ...remove, revision: (await snapshot()).resourceRevision });
  assert.ok(!(await snapshot()).projects.includes(root));
});

test("two viewers removing the last project leave one replacement folder", async (t) => {
  const profile = await isolatedProfile(t);
  const other = await connect();
  const view = other.views[0];
  const projectId = folder(view).id;
  assert.ok(projectId);
  const remove = { type: "removeProject", projectId, revision: view.resourceRevision } as const;
  const results = await Promise.allSettled([request(remove), other.request(remove)]);
  const stale = results.filter((r) => r.status === "rejected");
  assert.equal(stale.length, 1);
  assert.match(String(stale[0]?.reason), /Project changed/);
  const replacement = folder(await snapshot());
  assert.equal(replacement.kind, "scratch");
  assert.deepEqual(readdirSync(join(profile, "managed", "scratch")), [basename(replacement.root)]);
});

test("project removal waits for background work after the foreground reply", async (t) => {
  await isolatedProfile(t);
  const dir = mkdtempDisposableSync(join(tmpdir(), "tuki-background-"));
  t.after(() => dir.remove());
  const log = join(dir.path, "trace");
  const provider = "registry-claude-acp";
  await request({
    type: "saveAgent",
    id: provider,
    revision: null,
    agent: {
      name: "Claude example",
      version: "1",
      enabled: true,
      command: [process.execPath, join(peersDir, "own-suggestions.ts"), log],
    },
  });
  const { id } = await createThread(t, { type: "addRoot", root: dir.path, provider });
  const observer = await connect(id);
  const view = observer.views[0];
  const projectId = folder(view).id;
  assert.ok(projectId);
  const remove = { type: "removeProject", projectId, revision: view.resourceRevision } as const;
  const finish = async (text: string, count: number) => {
    await thread(primary, id).act({ type: "submit", text });
    await t.waitFor(
      () => {
        const chat = requiredChat(observer, id);
        assert.equal(chat.status, "ready");
        assert.equal(chat.workState?.background.length ?? 0, count);
      },
      { timeout: 15000 },
    );
  };
  writeFileSync(log + ".background", "");
  await finish("Start", 1);
  await assert.rejects(observer.request(remove), /Finish or stop/);
  rmSync(log + ".background");
  await finish("Finish", 0);
  await observer.request(remove);
  assert.ok(!(await snapshot()).projects.includes(dir.path));
  await t.waitFor(() => assert.ok(readFileSync(log, "utf8").endsWith('{"event":"close"}\n')));
});

test("only opening the primary folder by alias restores a removed project", async (t) => {
  await isolatedProfile(t);
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-linked-"));
  using linked = mkdtempDisposableSync(join(tmpdir(), "tuki-secondary-"));
  const { id } = await createThread(t, { type: "addRoot", root: dir.path });
  const original = folder(await snapshot(id));
  assert.ok(original.id);
  await request({ type: "preferences", changes: { labContexts: true } });
  await request({ type: "linkFolder", projectId: original.id, threadId: id, root: linked.path });
  const source = await createThread(t, { type: "createProject", name: "Notes", git: false });
  const view = await snapshot(source.id);
  const projectId = folder(view).id;
  assert.ok(projectId);
  await request({ type: "removeProject", projectId: original.id, revision: view.resourceRevision });
  const secondary = [linked.path, "..", basename(linked.path)].join(sep);
  await assert.rejects(request({ type: "addRoot", root: secondary }), /Reopen this project/);
  const root = [dir.path, "..", basename(dir.path)].join(sep);
  await assert.rejects(
    request({ type: "linkFolder", projectId, threadId: source.id, root }),
    /already belongs/,
  );
  const observer = await connect();
  await request({ type: "addRoot", root });
  await t.waitFor(() => assert.ok(observer.views.some((v) => v.threads?.[id])));
  await t.waitFor(() => assert.equal(primary.views.at(-1)?.selected, id));
  const restored = await snapshot(id);
  assert.deepEqual(folder(restored), original);
  assert.equal(restored.projectFolders.find((f) => f.root === linked.path)?.id, original.id);
  assert.ok(!restored.projects.includes(secondary));
  assert.ok(!restored.projects.includes(root));
});

test("fresh profiles, last archive and deletion each select a separate scratch folder", async (t) => {
  const data = mkdtempDisposableSync(join(tmpdir(), "tuki-empty-"));
  t.after(async () => {
    await restartAfter(0);
    data.remove();
  });
  const start = () => restartAfter(0, { dataDir: data.path, scratch: true });
  await start();
  const initial = primary.views[0];
  const first = folder(initial);
  assert.equal(first.id, null);
  assert.equal(first.kind, "scratch");
  assert.equal(initial.projects.length, 1);
  assert.ok(first.root.startsWith(join(realpathSync.native(data.path), "managed", "scratch")));
  const file = join(first.root, "outline.md");
  writeFileSync(file, "Keep the outline.");
  await start();
  assert.deepEqual(folder(primary.views[0]), first);
  // Another viewer's blank composer cannot replace the last saved conversation.
  const web = await connect(undefined, true);
  await web.request({ type: "newScratch", provider: null, draft: "" });
  await t.waitFor(() => assert.notEqual(web.views.at(-1)!.selected, initial.selected));
  const blank = web.views.at(-1)!.selected;
  assert.equal(web.views.findLast((v) => v.threads?.[blank])?.threads?.[blank]?.transient, true);
  const { act } = thread(primary, initial.selected);
  await act({ type: "setArchived", archived: true });
  const second = await snapshot();
  assert.equal(second.threads[blank], undefined);
  assert.equal(second.threads[initial.selected]?.archived, true);
  assert.equal(folder(second).kind, "scratch");
  assert.notEqual(folder(second).root, first.root);
  await thread(primary, second.selected).act({ type: "deleteThread" });
  const third = await snapshot();
  assert.equal(third.threads[blank], undefined);
  assert.equal(third.threads[second.selected], undefined);
  await t.waitFor(() => assert.ok(web.views.some((v) => v.threads?.[third.selected])));
  assert.equal(web.views.at(-1)!.selected, blank);
  assert.equal(folder(third).kind, "scratch");
  assert.notEqual(folder(third).root, folder(second).root);
  await act({ type: "deleteThread" });
  assert.equal(readFileSync(file, "utf8"), "Keep the outline.");
  await start();
  assert.deepEqual(folder(primary.views[0]), folder(third));
});

test("a reconnect reclaims a live blank chat before falling back to a saved selection", async (t) => {
  const saved = (await snapshot()).selected;
  const viewer = await connect(saved);
  await viewer.request({ type: "newScratch", provider: null, draft: "" });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, saved));
  const blank = viewer.views.at(-1)!.selected;
  await viewer.close();
  const again = await connect(blank, false, saved);
  assert.equal(again.views[0].selected, blank);
  assert.equal(again.views[0].threads[blank]?.transient, true);
  await thread(again, blank).act({ type: "setDraft", draft: "Saved before disconnect" });
  await again.close();
  await restartAfter(0);
  const restored = await connect(blank, false, saved);
  assert.equal(restored.views[0].selected, blank);
  assert.equal(restored.views[0].threads[blank]?.draft, "Saved before disconnect");
  const missing = crypto.randomUUID();
  const latest = (await snapshot()).selected;
  const other = latest === blank ? saved : blank;
  assert.equal((await connect(missing, false, other)).views[0].selected, other);
  assert.equal((await connect(missing, true, other)).views[0].selected, latest);
});

test("a blank No Project chat registers its folder only with the first edit", async (t) => {
  const blank = () => createThread(t, { type: "newScratch", provider: null, draft: "" });
  const first = await blank();
  writeFileSync(join(first.workspace, "keep.txt"), "Keep");
  const next = await blank();
  assert.ok(!(await snapshot()).projects.includes(next.workspace));
  const observer = await connect();
  const listed = async () =>
    (await observer.request({ type: "projects" })).projects.includes(next.workspace);
  assert.equal(await listed(), false);
  await thread(primary, next.id).act({ type: "setDraft", draft: "Keep this" });
  assert.equal(await listed(), true);
  await restartAfter(0);
  const saved = await snapshot(next.id);
  assert.equal(saved.threads[next.id]?.draft, "Keep this");
  assert.equal(folder(saved).root, next.workspace);
  assert.ok(!saved.projects.includes(first.workspace));
  assert.equal(readFileSync(join(first.workspace, "keep.txt"), "utf8"), "Keep");
});

test("choosing a provider keeps a blank composer private until setup is saved", async (t) => {
  const observer = await connect();
  async function choose() {
    const { id, transient, provider } = await createThread(t, {
      type: "newScratch",
      provider: "codex",
      draft: "",
    });
    assert.equal(transient, true);
    assert.equal(provider, "codex");
    const { act } = thread(primary, id);
    await act({
      type: "selectModel",
      from: "codex",
      provider: "claude",
      model: null,
      handoff: false,
    });
    const current = () => primary.views.findLast((v) => v.threads?.[id])!.threads![id]!;
    await t.waitFor(() => assert.equal(current().provider, "claude"));
    const { workspace, setupRevision: revision } = current();
    assert.equal((await snapshot()).threads[id], undefined, "Provider selection must stay private");
    assert.ok(!(await observer.request({ type: "projects" })).projects.includes(workspace));
    return { id, act, target: { provider: "claude", workspace, revision } };
  }
  const discarded = await choose();
  const kept = await choose();
  const setup = { instructions: "Review these changes", directories: [], replace: false };
  await kept.act({ type: "setSetup", target: kept.target, setup });
  const visible = await snapshot(kept.id);
  assert.equal(visible.threads[kept.id]?.setup?.instructions, setup.instructions);
  assert.equal(folder(visible).root, kept.target.workspace);
  await restartAfter(0);
  const restored = await snapshot(kept.id);
  assert.equal(restored.threads[discarded.id], undefined);
  assert.ok(!restored.projects.includes(discarded.target.workspace));
  assert.equal(restored.threads[kept.id]?.provider, "claude");
  assert.equal(restored.threads[kept.id]?.setup?.instructions, setup.instructions);
  assert.equal(folder(restored).root, kept.target.workspace);
});

test("scratch promotion preserves files and edits, rejects stale owners, and survives restart", async (t) => {
  async function scratch(draft: string) {
    const { id } = await createThread(t, { type: "newScratch", provider: null, draft });
    return snapshot(id);
  }
  const first = await scratch("Draft one");
  const root = folder(first).root;
  const stale = await connect(first.selected, true);
  writeFileSync(join(root, "outline.md"), "Private");
  const second = await scratch("Draft two");
  assert.notEqual(root, folder(second).root);
  assert.equal(existsSync(join(folder(second).root, "outline.md")), false);
  const promote = { type: "promoteScratch" as const, threadId: first.selected, name: "Ideas" };
  await assert.rejects(request(promote), /Select/);
  await assert.rejects(stale.request({ ...promote, name: "  " }), /name/);
  await assert.rejects(
    request({ type: "newThread", provider: null, parentId: null, root, draft: "" }),
    /own folder/,
  );
  await assert.rejects(
    request({ type: "setProjectProvider", root, provider: "claude" }),
    /project/,
  );
  await assert.rejects(
    request({ type: "setProjectDisplay", projectId: root, title: "Scratch" }),
    /no longer registered/,
  );
  await assert.rejects(
    request({
      type: "git",
      root,
      action: { type: "commit", message: "Save", snapshot: "a".repeat(64) },
    }),
    /project/,
  );
  await assert.rejects(
    stale.request({
      type: "github",
      threadId: first.selected,
      repo: "",
      action: { type: "project" },
    }),
    /Turn this conversation into a project/,
  );
  for (const revision of ["working", "staged"] as const) {
    await assert.rejects(
      stale.request({
        type: "query",
        root,
        query: { type: "document", path: "outline.md", revision },
      }),
      /Turn this conversation into a project/,
    );
  }
  const document: WorkspacePage = await stale.request({
    type: "query",
    root,
    query: { type: "document", path: "outline.md" },
  });
  assert.equal(document.type, "document");
  assert.equal(document.text, "Private");
  await stale.request(promote);
  await assert.rejects(stale.request({ ...promote, name: "Other" }), /No Project/);
  await t.waitFor(() =>
    assert.ok(
      primary.views.some((v) =>
        v.projectFolders?.some((f) => f.root === root && f.name === "Ideas"),
      ),
    ),
  );
  assert.equal(primary.views.at(-1)!.selected, second.selected);
  const named = folder(await snapshot(first.selected));
  assert.equal(named.root, root);
  assert.ok(named.id);
  await restartAfter(0);
  const after = await snapshot(first.selected);
  assert.deepEqual(folder(after), named, "Promoted project identity persisted");
  assert.equal(after.threads[first.selected]?.draft, "Draft one");
  assert.equal(after.threads[second.selected]?.draft, "Draft two");
  assert.equal(folder(await snapshot(second.selected)).id, null);
  assert.equal(readFileSync(join(root, "outline.md"), "utf8"), "Private");
  assert.equal(existsSync(join(root, ".git")), false);
});

test("managed names never choose paths, Git is opt-in and linking does not move the selected thread", async (t) => {
  using other = mkdtempDisposableSync(join(tmpdir(), "tuki-external-"));
  const name = "../../Example";
  async function create(git: boolean) {
    const { id } = await createThread(t, { type: "createProject", name, git });
    const view = await snapshot(id);
    const f = folder(view);
    assert.equal(f.name, name);
    assert.equal(f.kind, "managed");
    assert.ok(f.id);
    assert.match(f.id, /^[a-z0-9-]+$/);
    assert.ok(f.root.endsWith(join("projects", f.id, "files")));
    assert.equal(existsSync(join(f.root, ".git")), git);
    assert.equal(view.projectFolders.filter((p) => p.id === f.id).length, 1);
    return view;
  }
  await create(false);
  const source = await create(true);
  const f = folder(source);
  assert.ok(f.id);
  const target = { threadId: source.selected, projectId: f.id };
  const command = { type: "linkFolder" as const, ...target, root: other.path };
  await assert.rejects(request(command), /Turn on Contexts in Settings.*Lab/);
  await request({ type: "preferences", changes: { labContexts: true } });
  await assert.rejects(request({ ...command, projectId: "another" }), /Select/);
  await request(command);
  await assert.rejects(request(command), /already belongs/);
  const context = await request({ type: "projectContext", ...target });
  await assert.rejects(request({ ...command, root: context.directory }), /managed home/);
  await assert.rejects(request({ type: "addRoot", root: context.directory }), /managed home/);
  assert.equal(primary.views.at(-1)!.selected, source.selected);
  await request({ type: "setProjectProvider", root: f.root, provider: "codex", model: "other" });
  const created = await createThread(t, {
    type: "newThread",
    root: other.path,
    provider: null,
    parentId: null,
    draft: "Linked draft",
  });
  const linked = await snapshot(created.id);
  assert.equal(folder(linked).id, f.id);
  assert.equal(folder(linked).kind, "linked");
  assert.equal(linked.threads[linked.selected]?.provider, "codex");
  assert.equal(linked.threads[linked.selected]?.initialModel, "other");
  assert.equal(linked.threads[linked.selected]?.workspace, other.path);
  assert.equal(existsSync(join(other.path, ".git")), false);
  assert.equal(existsSync(join(other.path, ".tuki")), false);
  await restartAfter(0);
  assert.deepEqual(folder(await snapshot(linked.selected)), folder(linked));
});

test("project appearance uses local context once and keeps independent choices across viewers and restart", async (t) => {
  const auto = async (name: string) => {
    const { id } = await createThread(t, {
      type: "createProject",
      name,
      git: false,
    });
    const first = await snapshot(id);
    const { root } = folder(first);
    return first.preferences.projectAppearances?.[root];
  };
  assert.deepEqual(await auto("Garden planner"), {
    suggestedIcon: "sprout",
    suggestedColor: "green",
  });
  assert.deepEqual(await auto("Garden notes"), {
    suggestedIcon: "leaf",
    suggestedColor: "teal",
  });
  assert.equal((await auto("Travel books"))?.suggestedIcon, "folder");
  const { id } = await createThread(t, {
    type: "createProject",
    name: "Studio",
    git: false,
    appearance: { color: "orange" },
  });
  const first = await snapshot(id);
  const project = folder(first);
  const root = project.root;
  assert.ok(project.id);
  const display = { type: "setProjectDisplay", projectId: project.id } as const;
  const web = await connect(id, true);
  const read = (viewer: typeof web) =>
    viewer.views.findLast((view) => view.preferences)?.preferences?.projectAppearances?.[root];
  assert.equal(read(web)?.suggestedIcon, "folder");
  assert.equal(read(web)?.color, "orange");
  await assert.rejects(
    web.requestRaw({ ...display, appearance: { color: "sparkle" } }),
    /Invalid workspace command/,
  );
  await assert.rejects(
    web.request({ ...display, appearance: { icon: "not a name" } }),
    /Choose an icon/,
  );
  await assert.rejects(web.request({ ...display, appearance: {} }), /Specify/);
  await thread(primary, id).act({
    type: "setDraft",
    draft: "Weather forecast",
    draftRevision: 0,
  });
  assert.equal(
    (await snapshot(id)).preferences.projectAppearances?.[root]?.suggestedIcon,
    "folder",
  );
  const open = {
    type: "newThread",
    provider: null,
    parentId: null,
    root,
    draft: "",
  } as const;
  const second = await createThread(t, open);
  await Promise.all([
    thread(primary, second.id).act({
      type: "submit",
      text: "Edit my podcast audio",
    }),
    web.request({ ...display, appearance: { icon: "sun" } }),
  ]);
  const manual = {
    suggestedIcon: "headphones",
    suggestedColor: "pink",
    color: "orange",
    icon: "sun",
  };
  await t.waitFor(() => {
    for (const v of [web, primary]) assert.deepEqual(read(v), manual);
  });
  await web.request({ ...display, appearance: { icon: null } });
  await t.waitFor(() =>
    assert.deepEqual(read(primary), {
      suggestedIcon: "headphones",
      suggestedColor: "pink",
      color: "orange",
    }),
  );
  await request({
    ...display,
    appearance: { icon: "cloud-rain", color: null },
  });
  const later = await createThread(t, open);
  await thread(primary, later.id).act({
    type: "submit",
    text: "Build a database",
  });
  await t.waitFor(
    () =>
      assert.ok(
        primary.views.some(
          (v) =>
            v.selected === later.id &&
            v.entries?.changed.some(
              ([, e]) => e.type === "agent" && e.text === "Received: Build a database",
            ),
        ),
      ),
    { timeout: 15000 },
  );
  const expected = {
    suggestedIcon: "headphones",
    suggestedColor: "pink",
    icon: "cloud-rain",
  };
  await t.waitFor(() => assert.deepEqual(read(web), expected));
  await restartAfter(0);
  assert.deepEqual(read(primary), expected);
  assert.ok(!JSON.stringify(primary.views[0].preferences).includes("Edit my podcast audio"));
});
test("project display edits preserve omitted fields and other projects across viewers and restart", async (t) => {
  async function create(name: string) {
    const { id } = await createThread(t, { type: "createProject", name, git: false });
    const project = folder(await snapshot(id));
    assert.ok(project.id);
    return {
      root: project.root,
      edit: { type: "setProjectDisplay", projectId: project.id } as const,
    };
  }
  const { root, edit } = await create("Original");
  const other = await create("Neighbor");
  const web = await connect(undefined, true);
  await request({ ...other.edit, title: "Neighbor title", icon: "N" });
  const title = "🪶".repeat(100);
  await web.request({ ...edit, title, icon: "  A " });
  await t.waitFor(() => {
    const prefs = primary.views.findLast((view) => view.preferences)?.preferences;
    assert.equal(prefs?.projectTitles?.[root], title);
    assert.equal(prefs?.projectIcons?.[root], "A");
  });
  const icon = "🪶".repeat(4);
  await request({ ...edit, icon });
  await t.waitFor(() => {
    const prefs = web.views.findLast((view) => view.preferences)?.preferences;
    assert.equal(prefs?.projectIcons?.[root], icon);
    assert.equal(prefs?.projectTitles?.[root], title);
  });
  await assert.rejects(web.request(edit), /setting to change/);
  await assert.rejects(web.requestRaw({ ...edit, title: 1 }), /Invalid workspace command/);
  for (const patch of [{ title: "" }, { title: "  " }, { icon: "\nA" }, { title: "a\tb" }])
    await assert.rejects(web.request({ ...edit, ...patch }), /single-line/);
  await assert.rejects(web.request({ ...edit, title: title + "a" }), /at most 100/);
  await assert.rejects(web.request({ ...edit, title: "Lost", icon: icon + "a" }), /at most 4/);
  await restartAfter(0);
  const saved = primary.views[0];
  assert.equal(saved.preferences.projectTitles?.[root], title);
  assert.equal(saved.preferences.projectIcons?.[root], icon);
  assert.equal(saved.projectFolders.find((f) => f.id === edit.projectId)?.name, "Original");
  await request({ ...edit, title: null });
  const cleared = (await snapshot()).preferences;
  assert.equal(cleared.projectTitles?.[root], undefined);
  assert.equal(cleared.projectIcons?.[root], icon, "Clearing a project title preserves its icon");
  await request({ ...edit, icon: null });
  await restartAfter(0);
  const prefs = primary.views[0].preferences;
  assert.equal(prefs.projectTitles?.[root], undefined);
  assert.equal(prefs.projectIcons?.[root], undefined);
  assert.equal(prefs.projectTitles?.[other.root], "Neighbor title");
  assert.equal(prefs.projectIcons?.[other.root], "N");
});

test("a project snooze follows new threads without replacing child choices or replaying completions", async (t) => {
  const dataDir = await isolatedProfile(t);
  const { id, workspace: root } = await createThread(t, {
    type: "createProject",
    name: "Atlas",
    git: false,
  });
  const act = thread(primary, id).act;
  await act({ type: "setDraft", draft: "Keep my notes" });
  await act({ type: "pin", pinned: true });
  const before = await snapshot(id);
  const projectId = folder(before).id!;
  const state = { type: "snoozed", until: null } as const;
  await act({
    type: "setOrganization",
    revision: before.threads[id]!.organizationRevision!,
    state,
  });
  const other = await connect(id, true);
  const revision = other.views[0].resourceRevision;
  const snooze = {
    type: "setProjectSnooze",
    projectId,
    revision,
    change: { type: "snooze", until: null },
  } as const;
  await assert.rejects(primary.requestRaw({ ...snooze, change: { type: "snooze" } }), /Invalid/);
  await assert.rejects(request({ ...snooze, projectId: "missing" }), /changed/);
  await assert.rejects(request({ ...snooze, change: { type: "snooze", until: 1 } }), /future/);
  const start = other.views.length;
  await request(snooze);
  await t.waitFor(() =>
    assert.deepEqual(
      other.views.findLast((v) => v.projectSnoozes)?.projectSnoozes?.[projectId],
      state,
    ),
  );
  assert.ok(!other.views.slice(start).some((v) => v.threads?.[id]));
  await assert.rejects(other.request({ ...snooze, change: { type: "wake" } }), /changed/);
  const child = await createThread(t, {
    type: "newThread",
    root,
    provider: "claude",
    draft: "Check route",
    parentId: null,
  });
  await thread(primary, child.id).act({ type: "submit", text: "Check route" });
  await t.waitFor(
    () => assert.ok(other.views.some((v) => v.threads?.[child.id]?.quietCompletion)),
    { timeout: 15000 },
  );
  assert.ok(
    !other.views.some((v) =>
      v.alerts?.some((e) => e.threadId === child.id && e.kind === "completed"),
    ),
  );
  await restartAfter(0, { dataDir });
  const saved = await snapshot(id);
  assert.deepEqual(saved.projectSnoozes[projectId], state);
  assert.deepEqual(saved.threads[id]?.organization, state);
  assert.equal(saved.threads[id]?.draft, "Keep my notes");
  assert.equal(saved.threads[id]?.pinned, true);
  assert.equal(saved.threads[child.id]?.organization, undefined);
  const earlier = Date.now() + 1600;
  await thread(primary, child.id).act({
    type: "setOrganization",
    revision: saved.threads[child.id]!.organizationRevision!,
    state: { type: "snoozed", until: earlier },
  });
  await t.waitFor(
    () => assert.ok(primary.views.some((v) => v.threads?.[child.id]?.wokeAt === earlier)),
    { timeout: 5000 },
  );
  const afterChildWake = await snapshot(id);
  assert.deepEqual(afterChildWake.projectSnoozes[projectId], state);
  await request({ ...snooze, revision: afterChildWake.resourceRevision, change: { type: "wake" } });
  const awake = await snapshot(id);
  assert.deepEqual(awake.projectSnoozes, {});
  assert.deepEqual(awake.threads[id]?.organization, state);
  const until = Date.now() + 1800;
  await request({ ...snooze, revision: awake.resourceRevision, change: { type: "snooze", until } });
  await restartAfter(until + 10, { dataDir });
  await t.waitFor(
    () =>
      assert.deepEqual(
        primary.views.findLast((v) => v.projectSnoozes)?.projectSnoozes?.[projectId],
        { type: "woke", at: until },
      ),
    { timeout: 5000 },
  );
  const timed = await snapshot(id);
  assert.deepEqual(timed.threads[id]?.organization, state);
  await request({ ...snooze, revision: timed.resourceRevision, change: { type: "wake" } });
  assert.deepEqual((await snapshot(id)).projectSnoozes, {});
});
