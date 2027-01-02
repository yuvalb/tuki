import type { ContextCatalog, ContextUnifier, ContextImport } from "@tuki/protocol";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  useServer,
  connect,
  createRpcProfile,
  latestChat,
  openThread,
  primary,
  rejectUnauthenticated,
  request,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

const review = (): Promise<ContextUnifier> => request({ type: "reviewContexts" });
const sync = (
  current: ContextUnifier,
  rows: Pick<ContextImport, "id">[],
  agents = ["claude", "codex"],
) => ({
  type: "syncContexts" as const,
  revision: current.revision,
  items: rows.map((row) => row.id),
  agents,
  automatic: true,
});
const stop = (current: ContextUnifier): Promise<ContextUnifier> =>
  request({ type: "disableContextSync", revision: current.revision });
const read = (path: string) => readFile(path, "utf8");
const link = (target: string, path: string) =>
  symlink(target, path, process.platform === "win32" ? "junction" : "dir");
async function put(path: string, body: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  return path;
}
async function start(version?: string) {
  const root = await realpath((await request({ type: "projects" })).root);
  const contextHome = join(root, "Agent home");
  const log = join(root, "requests-" + version + ".jsonl");
  await mkdir(contextHome, { recursive: true });
  process.env.TUKI_TEST_CONTEXT_LOG = log;
  if (version) process.env.TUKI_TEST_PROVIDER_ACP = version;
  try {
    await restartAfter(0, {
      contextHome,
      codexFlag: version ? "--project-context" : "--contexts",
    });
  } finally {
    delete process.env.TUKI_TEST_CONTEXT_LOG;
    delete process.env.TUKI_TEST_PROVIDER_ACP;
  }
  return { root, home: contextHome, log };
}

test("sync checks the whole bundle, protects local edits and only detaches owned links", async (t) => {
  const { home } = await start();
  const claude = join(home, ".claude");
  const codex = join(home, ".codex");
  const original = await put(join(codex, "AGENTS.md"), "Preserve fallback");
  const override = await put(join(codex, "AGENTS.override.md"), "User override");
  const rules = await put(
    join(claude, "CLAUDE.md"),
    "@~/.codex/AGENTS.md\nExisting local instructions",
  );
  const note = await put(
    join(codex, "memories_v2", "extensions", "ad_hoc", "notes", "decision.md"),
    "Keep this decision private",
  );
  const shared = join(home, ".agents", "skills", "shared");
  const local = join(claude, "skills", "local");
  await put(join(shared, "SKILL.md"), "Shared skill");
  await put(join(local, "SKILL.md"), "Local skill");
  const script = await put(join(local, "scripts", "format.js"), "initial");
  const existing = join(claude, "skills", "shared");
  await link(shared, existing);
  const other = await connect(primary.views[0].selected, true);
  const first = await review();
  assert.equal(first.enabled, false);
  assert.equal(existsSync(first.directory), false);
  assert.equal(first.items.filter((s) => s.name === "shared").length, 1);
  assert.ok(!first.items.some((s) => s.source === original));
  assert.ok(!JSON.stringify(first).includes("Keep this decision private"));
  const preview = {
    type: "previewImport" as const,
    id: first.items.find((s) => s.source === note)!.id,
    revision: first.revision,
  };
  assert.equal((await request(preview)).text, "Keep this decision private");
  await assert.rejects(request({ ...preview, id: original }), /refresh/i);
  await writeFile(script, "changed");
  await assert.rejects(request(sync(first, first.items)), /refresh/i);
  await assert.rejects(request(preview), /refresh/i);
  assert.equal(existsSync(first.directory), false);
  const next = await review();
  await rejectUnauthenticated(sync(next, next.items));
  assert.equal(existsSync(first.directory), false);
  await assert.rejects(request(sync(next, [{ id: "unknown" }])), /refresh/i);
  await assert.rejects(request(sync(next, next.items, ["unknown"])), /agent/i);
  const enabled = await request(sync(next, next.items));
  await assert.rejects(other.request(sync(next, next.items)), /refresh/i);
  assert.equal(enabled.enabled, true);
  const dest = join(codex, "skills", "local");
  assert.equal(await realpath(dest), local);
  assert.equal(await read(join(dest, "scripts", "format.js")), "changed");
  assert.equal(await read(original), "Preserve fallback");
  assert.ok((await read(override)).includes(enabled.directory));
  assert.ok((await read(rules)).startsWith("@~/.codex/AGENTS.md\nExisting local instructions"));
  assert.deepEqual(JSON.parse(await read(join(enabled.directory, "projects.json"))), {});
  const copies = join(enabled.directory, "shared", "imports");
  const name = (await readdir(copies)).find((name) => name.includes(preview.id));
  assert.ok(name);
  const copy = join(copies, name);
  assert.equal(await read(copy), "Keep this decision private");
  const alternate = join(home, "Other home");
  await mkdir(alternate);
  await restartAfter(0, { contextHome: alternate, codexFlag: "--contexts" });
  await assert.rejects(stop(enabled), /agent folders changed/i);
  assert.equal(await realpath(dest), local);
  await writeFile(note, "Updated decision");
  await start();
  await t.waitFor(async () => assert.equal(await read(copy), "Updated decision"), {
    timeout: 10000,
  });
  await writeFile(copy, "An edit in the library");
  await writeFile(note, "Do not replace the edit");
  const conflict = await review();
  assert.ok(conflict.items.find((s) => s.source === note)?.blocked);
  await assert.rejects(request(sync(conflict, [{ id: preview.id }])), /refresh/i);
  await unlink(dest);
  await link(shared, dest);
  await writeFile(override, (await read(override)) + "\nLater user edit");
  // The automatic copy changed, but the links we reviewed are still the same.
  const ended = await stop(enabled);
  assert.equal(ended.enabled, false);
  assert.ok(ended.warnings.some((w) => w.includes("Kept")));
  assert.equal(await realpath(dest), shared);
  assert.equal(await realpath(existing), shared);
  assert.equal(await read(copy), "An edit in the library");
  assert.equal(await read(override), "User override\nLater user edit");
  assert.equal(await read(rules), "@~/.codex/AGENTS.md\nExisting local instructions");
  assert.equal(await read(script), "changed");
  assert.ok(!JSON.stringify(primary.views).includes("Updated decision"));
});

test("a skipped skill folder is identified without following its link", async (t) => {
  const { root } = await start();
  const home = join(root, "Linked skills home");
  await mkdir(home, { recursive: true });
  await restartAfter(0, { contextHome: home, codexFlag: "--contexts" });
  t.after(async () => {
    await start();
  });
  const skills = join(home, ".codex", "skills");
  const target = join(root, "Other skills");
  await put(join(target, "outside", "SKILL.md"), "Unshared");
  await mkdir(dirname(skills), { recursive: true });
  await link(target, skills);
  const list = await review();
  assert.ok(list.warnings.some((warning) => warning.includes(skills)));
  assert.ok(!list.items.some((item) => item.name === "outside"));
});

test("new library skills reach native discovery and a broken document cannot prevent stop", async () => {
  const { home } = await start();
  const { directory } = await review();
  const source = join(directory, "skills", "outline", "SKILL.md");
  await put(source, "Outline the chapter");
  const note = await put(join(home, ".codex", "memories", "memory_summary.md"), "Reading list");
  const list = await review();
  const approved = list.items.filter((s) => s.source === source || s.source === note);
  assert.equal(approved.length, 2);
  const enabled = await request(sync(list, approved));
  const threadId = primary.views[0].selected;
  const provider = primary.views[0].threads[threadId]!.provider;
  await request({ type: "preferences", changes: { labContexts: true } });
  const catalog: ContextCatalog = await request({
    type: "contexts",
    threadId,
    provider,
  });
  const outline = catalog.skills.find((s) => s.name === "outline");
  assert.ok(outline?.id);
  assert.equal(outline.resolvedPath, source);
  assert.equal(
    (await request({ type: "readContext", threadId, provider, id: outline.id })).text,
    "Outline the chapter",
  );
  await request({ type: "preferences", changes: { labContexts: false } });
  const row = approved.find((s) => s.source === note);
  assert.ok(row);
  const copy = join(directory, "shared", "imports", "memory-" + row.id + ".md");
  await unlink(copy);
  await mkdir(copy);
  const blocked = await review();
  assert.equal(blocked.items.find((s) => s.id === row.id)?.blocked, true);
  assert.equal((await stop(enabled)).enabled, false);
  assert.equal(existsSync(join(home, ".claude", "skills", "outline")), false);
  assert.equal(await read(source), "Outline the chapter");
});

test("an oversized native section leaves the prior setup unchanged", async () => {
  const { home } = await start();
  const file = join(home, ".claude", "CLAUDE.md");
  const original = "Keep this instruction";
  await put(file, original);
  const big = "a".repeat(2 * 1024 * 1024 - 1);
  await writeFile(file, big);
  try {
    const current = await review();
    await assert.rejects(request(sync(current, [], ["claude"])), /2 MiB/);
    assert.equal(await read(file), big);
    assert.equal((await review()).enabled, false);
  } finally {
    await writeFile(file, original);
  }
});

test("an invalid explicit agent home cannot redirect sync into the default profile", async () => {
  const { home } = await start();
  const fallback = await put(join(home, ".codex", "AGENTS.md"), "Default profile");
  const list = await review();
  await restartAfter(0, { contextHome: home, codexHome: "relative-path" });
  await assert.rejects(review(), /local context directories/i);
  await assert.rejects(request(sync(list, [], ["codex"])), /local context directories/i);
  assert.equal(await read(fallback), "Default profile");
});

test("each account shares through its own folder and leaves nothing behind", async (t) => {
  const { root, home } = await start();
  const add = (agent: string, name: string, folder: string | null = null) =>
    request({ type: "addAgentAccount", agent, name, folder });
  const folderOf = async (id: string) =>
    (await request({ type: "agentAccounts" })).find((account) => account.id === id)!.folder!;
  const drop = async (id: string) => {
    const row = (await request({ type: "agents" })).find((agent) => agent.id === id);
    assert.ok(row?.account?.revision);
    const { revision } = row.account;
    await request({
      type: "removeAgentAccount",
      id,
      revision,
      deleteFolder: false,
    });
  };
  using external = createRpcProfile();
  const chosen = external.path;
  const override = await put(join(chosen, "AGENTS.override.md"), "Studio rules");
  const work = await add("claude", "Work");
  const studio = await add("codex", "Studio", chosen);
  const workFolder = await folderOf(work);
  const workRules = await put(join(workFolder, "CLAUDE.md"), "Work instructions");
  await put(join(workFolder, "skills", "invoice", "SKILL.md"), "Invoice a client");
  const personal = await put(join(home, ".claude", "CLAUDE.md"), "Personal instructions");
  const outline = join(home, ".claude", "skills", "sketch");
  await put(join(outline, "SKILL.md"), "Sketch an idea");

  const initial = await review();
  assert.deepEqual(initial.accounts, [work, studio]);
  assert.deepEqual(initial.agents, ["claude", "codex", work, studio]);
  const shared = initial.items.filter(
    (item) => ["sketch", "invoice"].includes(item.name) || item.source === workRules,
  );
  assert.equal(shared.length, 3);
  await assert.rejects(request(sync(initial, shared, [work + "0"])), /supported agent/);
  const enabled = await request(sync(initial, shared, ["claude", work, studio]));
  assert.deepEqual(enabled.agents, ["claude", work, studio].sort());
  const at = (folder: string, name: string) => realpath(join(folder, "skills", name));
  assert.equal(await at(workFolder, "sketch"), outline);
  assert.equal(await at(chosen, "sketch"), outline);
  assert.equal(await at(join(home, ".claude"), "invoice"), join(workFolder, "skills", "invoice"));
  assert.ok((await read(workRules)).includes(enabled.directory));
  assert.ok((await read(override)).startsWith("Studio rules\n"));
  assert.ok((await read(override)).includes(enabled.directory));
  assert.equal(existsSync(join(chosen, "AGENTS.md")), false);
  assert.equal(existsSync(join(home, ".codex", "skills", "sketch")), false);
  const copy = shared.find((item) => item.source === workRules)!;
  assert.equal(
    await read(join(enabled.directory, "shared", "imports", "instructions-" + copy.id + ".md")),
    "Work instructions",
  );

  // The Contexts tab follows the thread's account, including links between accounts.
  await request({ type: "preferences", changes: { labContexts: true } });
  const viewer = await connect();
  const threadId = await openThread(t, viewer, root, { provider: work });
  const catalog = await viewer.request({
    type: "contexts",
    threadId,
    provider: work,
  });
  const sketch = catalog.skills.find((skill) => skill.name === "sketch");
  assert.ok(sketch?.id);
  assert.equal(sketch.resolvedPath, join(outline, "SKILL.md"));
  assert.ok(catalog.skills.some((skill) => skill.name === "invoice" && skill.id));
  const files = catalog.instructions.map((entry) => entry.path);
  assert.ok(files.includes(workRules) && !files.includes(personal));
  await request({ type: "preferences", changes: { labContexts: false } });
  await thread(viewer, threadId).act({ type: "disconnect" });

  const later = await add("claude", "Later");
  const laterFolder = await folderOf(later);
  const grown = await review();
  assert.deepEqual(grown.accounts.toSorted(), [work, later, studio].sort());
  assert.ok(!grown.agents.includes(later));
  assert.deepEqual(await readdir(laterFolder), []);

  // Removing an account must not move another account's links.
  await drop(work);
  const reduced = await review();
  assert.ok(reduced.warnings.some((warning) => warning.includes("account was removed")));
  assert.deepEqual(reduced.agents, ["claude", studio]);
  await start();
  const kept = reduced.items.filter((item) => item.name === "sketch");
  const moved = await request(sync(await review(), kept, ["claude", studio, later]));
  assert.equal(await read(workRules), "Work instructions");
  assert.deepEqual(await readdir(join(workFolder, "skills")), ["invoice"]);
  assert.equal(await at(chosen, "sketch"), outline);
  assert.equal(await at(laterFolder, "sketch"), outline);
  assert.equal(existsSync(join(home, ".claude", "skills", "invoice")), false);

  await rename(laterFolder, laterFolder + "-moved");
  const missing = await review();
  assert.ok(missing.warnings.some((warning) => warning.includes("folder is missing")));
  await assert.rejects(request(sync(missing, kept, [later])), /folder is missing/);
  assert.equal(existsSync(laterFolder), false);
  await rename(laterFolder + "-moved", laterFolder);
  await stop(moved);
  assert.equal(await read(override), "Studio rules");
  assert.equal(await read(personal), "Personal instructions");
  for (const folder of [chosen, laterFolder])
    assert.deepEqual(await readdir(join(folder, "skills")), []);
  assert.deepEqual(await readdir(join(workFolder, "skills")), ["invoice"]);
  await drop(later);
  await drop(studio);
});

async function createProject(t: TestContext, name: string) {
  const before = primary.views.at(-1)!.selected;
  await request({ type: "createProject", name, git: false });
  await t.waitFor(() => assert.notEqual(primary.views.at(-1)!.selected, before));
  const threadId = primary.views.at(-1)!.selected;
  const view = (await connect(threadId)).views[0];
  const root = view.threads[threadId]!.workspace;
  const project = view.projectFolders.find((p) => p.root === root);
  assert.ok(project?.id);
  return { threadId, root, project: { ...project, id: project.id } };
}

test("managed memory stays scoped while its working folder is offline", async (t) => {
  const { root: profile } = await start();
  const { threadId, root, project } = await createProject(t, "Offline sample");
  const projectId = project.id;
  const target = { threadId, projectId };
  await request({ type: "preferences", changes: { labContexts: true } });
  const context = await request({ type: "projectContext", ...target });
  const saved = await request({
    type: "saveProjectContext",
    ...target,
    revision: context.revision,
    instructions: "",
    memory: "Print on recycled paper.",
    notes: "",
  });
  await request({ type: "preferences", changes: { labContexts: false } });
  assert.equal(root, join(profile, "managed", "projects", projectId, "files"));
  await rename(root, root + "-offline");
  try {
    const current = await review();
    const row = current.items.find((s) => s.source === join(saved.directory, "memory.md"));
    assert.ok(row);
    assert.equal(row.scope, "Offline sample");
    const enabled = await request(sync(current, [row], ["other"]));
    const dir = join(enabled.directory, "projects", projectId);
    assert.ok((await read(join(dir, "INDEX.md"))).includes(row.id));
    assert.equal(await read(join(dir, "imports", "memory-" + row.id + ".md")), saved.memory);
    assert.deepEqual(JSON.parse(await read(join(enabled.directory, "projects.json"))), {});
    await stop(enabled);
  } finally {
    await rename(root + "-offline", root);
  }
});

for (const version of ["v1", "v2"]) {
  test(version + " delivers scoped library guidance to the adapter", async (t) => {
    const { home, log } = await start(version);
    const { threadId, root, project } = await createProject(t, "Sample " + version);
    const path = await put(join(root, ".claude", "rules", "review.md"), "Private project rule");
    const slug = root.replace(/[^a-z0-9]/gi, "-");
    const memory = await put(
      join(home, ".claude", "projects", slug, "memory", "MEMORY.md"),
      "Private project decision",
    );
    const initial = await review();
    const row = initial.items.find((s) => s.source === path);
    const decision = initial.items.find((s) => s.source === memory);
    assert.ok(row && decision);
    assert.equal(row.blocked, false, row.detail);
    assert.equal(
      decision.blocked,
      false,
      `Memory import blocked (path length ${memory.length}). ${decision.detail}`,
    );
    assert.equal(row.scope, project.name);
    assert.equal(decision.kind, "Memory");
    assert.equal(decision.scope, project.name);
    const enabled = await request(sync(initial, [row, decision], ["codex"]));
    const projectDir = join(enabled.directory, "projects", project.id);
    const copy = join(projectDir, "imports", "memory-" + decision.id + ".md");
    assert.equal(await read(copy), "Private project decision");
    assert.ok(!(await read(join(enabled.directory, "shared", "INDEX.md"))).includes(decision.id));
    const map = JSON.parse(await read(join(enabled.directory, "projects.json")));
    assert.deepEqual(map, { [root]: project.id });
    assert.ok(!(await read(join(enabled.directory, "shared", "INDEX.md"))).includes(row.id));
    assert.ok(
      (await read(join(enabled.directory, "projects", project.id, "INDEX.md"))).includes(row.id),
    );
    const { act } = thread(primary, threadId);
    await act({ type: "changeProvider", provider: "codex" });
    await act({ type: "connect" });
    await t.waitFor(() => assert.equal(latestChat(primary, threadId)?.status, "ready"), {
      timeout: 15000,
    });
    const receipts = async () =>
      (await read(log))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const [sent] = await receipts();
    assert.equal(sent.version, version);
    assert.equal(sent.method, "session/new");
    assert.ok(
      sent.systemPrompt?.content[0].text.includes("projects/" + project.id + "/INDEX.md"),
      version + " must receive library guidance",
    );
    assert.ok(!JSON.stringify(sent).includes("Private project rule"));
    assert.ok(!JSON.stringify(sent).includes("Private project decision"));
    assert.deepEqual(sent.additionalDirectories ?? [], []);
    assert.ok(!JSON.stringify(primary.views).includes(enabled.directory));

    async function completeTurn(id: string) {
      const before = primary.views.length;
      await thread(primary, id).act({ type: "submit", text: "Check the outline" });
      await t.waitFor(
        () => {
          const entries = primary.views.slice(before).flatMap((v) => v.entries?.changed ?? []);
          assert.ok(entries.some(([, e]) => e.type === "agent" && e.text === "Outline checked"));
          assert.equal(latestChat(primary, id)?.status, "ready");
        },
        { timeout: 15000 },
      );
    }
    await completeTurn(threadId);

    async function reconnect(count: number, id = threadId) {
      const target = thread(primary, id);
      await target.act({ type: "disconnect" });
      await target.act({ type: "connect" });
      await t.waitFor(
        async () => {
          assert.equal((await receipts()).length, count);
          assert.equal(latestChat(primary, id)?.status, "ready");
        },
        { timeout: 15000 },
      );
      const last = (await receipts()).at(-1);
      assert.equal(last.method, "session/resume");
      assert.equal(last.sessionId, "root");
      assert.equal(last.version, version);
      return last;
    }
    assert.deepEqual((await reconnect(2)).systemPrompt, sent.systemPrompt);
    await stop(enabled);
    assert.equal((await reconnect(3)).systemPrompt, undefined);
    await act({ type: "disconnect" });
    const studio = await request({
      type: "addAgentAccount",
      agent: "codex",
      name: "Studio " + version,
      folder: null,
    });
    const account = (await request({ type: "agentAccounts" })).find((row) => row.id === studio);
    assert.ok(account?.folder);
    assert.notEqual(account.folder, sent.codexHome);
    const shared = await request(sync(await review(), [], [studio]));
    const added = await openThread(t, primary, root, { provider: studio });
    const target = thread(primary, added);
    await target.act({ type: "connect" });
    await t.waitFor(
      async () => {
        assert.equal((await receipts()).length, 4);
        assert.equal(latestChat(primary, added)?.status, "ready");
      },
      { timeout: 15000 },
    );
    const first = (await receipts()).at(-1);
    assert.equal(first.method, "session/new");
    assert.equal(first.codexHome, account.folder);
    assert.ok(first.systemPrompt?.content[0].text.includes("INDEX.md"));
    await completeTurn(added);
    const resumed = await reconnect(5, added);
    assert.equal(resumed.codexHome, account.folder);
    assert.deepEqual(resumed.systemPrompt, first.systemPrompt);
    await target.act({ type: "disconnect" });
    await stop(shared);
    const revision = (await request({ type: "agents" })).find((row) => row.id === studio)?.account
      ?.revision;
    assert.ok(revision);
    await request({
      type: "removeAgentAccount",
      id: studio,
      revision,
      deleteFolder: true,
    });
  });

  test(
    version + " keeps library guidance out of unselected agents and supports missing capabilities",
    async (t) => {
      const { home, log } = await start(version);
      let current = await request(sync(await review(), [], ["other"]));
      async function connectCodex() {
        const previous = primary.views.at(-1)!.selected;
        await request({ type: "newScratch", provider: "codex", draft: "" });
        await t.waitFor(() => assert.notEqual(primary.views.at(-1)!.selected, previous));
        const id = primary.views.at(-1)!.selected;
        await t.waitFor(() => assert.equal(latestChat(primary, id)?.status, "ready"), {
          timeout: 15000,
        });
      }
      await connectCodex();
      const sent = JSON.parse((await read(log)).trim().split("\n").at(-1)!);
      assert.equal(sent.version, version);
      assert.equal(sent.systemPrompt, undefined);
      current = await request(sync(current, [], ["codex"]));
      await connectCodex();
      const scratch = JSON.parse((await read(log)).trim().split("\n").at(-1)!);
      assert.match(scratch.systemPrompt.content[0].text, /only global items/);
      assert.ok(!scratch.systemPrompt.content[0].text.includes("projects.json"));
      process.env.TUKI_TEST_PROVIDER_ACP = version;
      try {
        // The login-form peer asserts systemPrompt is absent in session/new.
        await restartAfter(0, { contextHome: home, codexFlag: "--login-form" });
      } finally {
        delete process.env.TUKI_TEST_PROVIDER_ACP;
      }
      await connectCodex();
      await stop(current);
    },
  );
}
