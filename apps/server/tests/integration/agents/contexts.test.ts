import type { ContextCatalog, ContextPreview } from "@tuki/protocol";
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  useServer,
  setupTarget,
  connect,
  requiredChat,
  openThread,
  primary,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

async function fixture(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

test("Contexts scopes file reads and advertised skills to the selected conversation", async (t) => {
  const root = await realpath((await primary.request({ type: "projects" })).root);
  // Exercise the same registered alias even when TEMP is already canonical.
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await using outside = await mkdtempDisposable(join(tmpdir(), "tuki-outside-"));
  const workspace = join(outside.path, "workspace");
  await symlink(root, workspace, linkType);
  const project = await fixture(join(root, "AGENTS.md"), "Imported project rules");
  await fixture(join(root, "CLAUDE.md"), "@AGENTS.md\n@.env");
  await fixture(join(root, ".env"), "never-preview-this");
  const slug = root.replace(/[^a-zA-Z0-9]/g, "-");
  const memory = await fixture(
    join(root, ".claude", "projects", slug, "memory", "MEMORY.md"),
    "Private Claude index",
  );
  const note = await fixture(
    join(root, ".codex", "memories", "extensions", "ad_hoc", "notes", "remember.md"),
    "Private Codex note",
  );
  const skill = join(workspace, ".agents", "skills", "review", "SKILL.md");
  const shared = await fixture(
    join(root, ".agents", "skills", "offline", "SKILL.md"),
    "Shared skill",
  );
  const synced = await fixture(
    join(root, ".agents", "skills", "synced", "account", "docs", "SKILL.md"),
    "Synced skill",
  );
  const detected = await fixture(
    join(root, ".claude", "skills", "write", "SKILL.md"),
    "Local only",
  );
  const source = await fixture(join(root, "shared", "review", "SKILL.md"), "# Only in a preview");
  const linked = join(root, ".claude", "skills", "offline", "SKILL.md");
  await symlink(dirname(shared), dirname(linked), linkType);
  await symlink(dirname(source), dirname(skill), linkType);
  await restartAfter(0, { codexFlag: "--contexts" });
  const original = primary.views[0].selected;
  const other = await connect(original, true);
  const claude = { threadId: original, provider: "claude" };
  const list = (target: typeof claude, client = primary): Promise<ContextCatalog> =>
    client.request({ type: "contexts", ...target });
  const read = (
    target: typeof claude,
    id: string | null,
    client = primary,
  ): Promise<ContextPreview> => {
    assert.ok(id);
    return client.request({ type: "readContext", ...target, id });
  };
  const { act } = thread(primary, original);
  await assert.rejects(list(claude), /Turn on Contexts in Settings.*Lab/);
  await primary.request({ type: "preferences", changes: { labContexts: true } });
  await act({
    type: "setSetup",
    target: await setupTarget(original),
    setup: { instructions: "Current setup", replace: false, directories: [] },
  });
  const instructions = (await list(claude)).instructions;
  const setup = instructions.find((e) => e.source === "Session setup");
  assert.ok(setup);
  assert.equal((await read(claude, setup.id)).text, "Current setup");
  await act({ type: "clearSetup", target: await setupTarget(original) });
  await assert.rejects(read(claude, setup.id), /refresh/i);
  await act({ type: "connect" });
  await t.waitFor(() => assert.ok(primary.views.some((v) => v.chat?.commands?.length)), {
    timeout: 15000,
  });
  const v1 = await list(claude, other);
  assert.equal(v1.skillsReported, false);
  assert.deepEqual(
    v1.skills.map((entry) => entry.path),
    [linked, detected],
  );
  assert.ok(v1.skills[0] && v1.skills[1]);
  assert.equal(v1.skills[0].resolvedPath, shared);
  assert.equal((await read(claude, v1.skills[0].id)).text, "Shared skill");
  assert.equal((await read(claude, v1.skills[1].id)).text, "Local only");
  assert.ok(!v1.instructions.some((e) => e.path?.endsWith(".env")));
  const rules = v1.instructions.find((e) => e.path === project);
  assert.ok(rules);
  assert.equal((await read(claude, rules.id, other)).text, "Imported project rules");
  await primary.request({ type: "preferences", changes: { labContexts: false } });
  await assert.rejects(list(claude, other), /Turn on Contexts in Settings.*Lab/);
  await assert.rejects(read(claude, rules.id, other), /Turn on Contexts in Settings.*Lab/);
  await other.request({ type: "preferences", changes: { labContexts: true } });
  const index = v1.memory.find((e) => e.path === memory);
  assert.ok(index);
  assert.equal((await read(claude, index.id)).text, "Private Claude index");
  assert.ok(v1.memory.every((e) => e.path !== note));
  await assert.rejects(read(claude, join(root, ".env")), /refresh/i);
  await assert.rejects(list({ ...claude, provider: "codex" }), /agent/i);
  await (await connect(original)).request({ type: "addRoot", root: workspace });
  const codex = {
    threadId: await openThread(t, primary, workspace, { provider: "codex" }),
    provider: "codex",
  };
  await assert.rejects(list(codex, other), /select/i);
  await assert.rejects(read(claude, index.id), /select/i);
  const latest = () => requiredChat(primary, codex.threadId);
  await t.waitFor(() => assert.ok(latest()?.contextRevision), { timeout: 15000 });
  const v2 = await list(codex);
  assert.equal(v2.skillsReported, true);
  assert.equal(v2.skills.length, 1);
  const [review] = v2.skills;
  assert.ok(review);
  assert.equal(review.name, "review");
  assert.equal(review.description, "Review changes");
  assert.equal(review.path, skill);
  assert.equal(review.resolvedPath, source);
  assert.deepEqual(await read(codex, review.id), { text: "# Only in a preview", truncated: false });
  await fixture(join(outside.path, "SKILL.md"), "never-preview-this");
  await unlink(dirname(skill));
  await symlink(outside.path, dirname(skill), linkType);
  await assert.rejects(read(codex, review.id), /refresh/i);
  assert.equal((await list(codex)).skills[0]?.id, null);
  await unlink(dirname(skill));
  await symlink(dirname(source), dirname(skill), linkType);
  assert.equal((await read(codex, review.id)).text, "# Only in a preview");
  assert.ok(v2.memory.every((e) => e.path !== memory));
  assert.equal(
    (await read(codex, v2.memory.find((e) => e.path === note)!.id)).text,
    "Private Codex note",
  );
  await assert.rejects(read(codex, rules.id), /refresh/i);
  const update = async (text: string) => {
    const revision = latest().contextRevision;
    await thread(primary, codex.threadId).act({ type: "submit", text });
    await t.waitFor(() => {
      assert.notEqual(latest().contextRevision, revision);
      assert.equal(latest().status, "ready");
    });
    return list(codex);
  };
  const replaced = await update("replace-skills");
  assert.deepEqual(
    replaced.skills.map((e) => [e.name, e.id]),
    [["outline", null]],
  );
  await assert.rejects(read(codex, review.id), /refresh/i);
  const revision = latest().contextRevision;
  await thread(primary, codex.threadId).act({ type: "submit", text: "change-command" });
  await t.waitFor(() => {
    assert.equal(latest().commands[1]?.name, "updated");
    assert.equal(latest().status, "ready");
  });
  assert.equal(latest().contextRevision, revision);
  const cleared = await update("clear-skills");
  assert.equal(cleared.skillsReported, true);
  assert.deepEqual(cleared.skills, []);
  await thread(primary, codex.threadId).act({ type: "disconnect" });
  const offline = await list(codex);
  assert.equal(offline.skillsReported, false);
  assert.deepEqual(
    offline.skills.map((entry) => entry.path),
    [synced, shared],
  );
  assert.ok(offline.skills[0] && offline.skills[1]);
  assert.equal((await read(codex, offline.skills[0].id)).text, "Synced skill");
  assert.equal((await read(codex, offline.skills[1].id)).text, "Shared skill");
  await assert.rejects(read(codex, review.id), /refresh/i);
  for (const value of [primary.views, other.views, v1, v2, offline]) {
    assert.doesNotMatch(
      JSON.stringify(value),
      /Private Codex note|Private Claude index|Only in a preview|never-preview-this|Local only|Shared skill|Synced skill/,
    );
  }
});
