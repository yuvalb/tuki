import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { TerminalCommand } from "@tuki/protocol";
import { peer } from "@tuki/testing/paths";
import {
  useServer,
  backup,
  connect,
  createRpcProfile,
  latestChat,
  primary,
  profileDir,
  request,
  restartAfter,
  thread,
} from "@tuki/testing/workspace-rpc";

useServer();

const add = (name: string, folder: string | null = null, agent = "claude") =>
  ({ type: "addAgentAccount", agent, name, folder }) as const;
const status = async (id: string) =>
  (await request({ type: "agentAccounts" })).find((account) => account.id === id);
const row = async (id: string, client = primary) =>
  (await client.request({ type: "agents" })).find((agent) => agent.id === id);
async function remove(id: string, deleteFolder = false) {
  const revision = (await row(id))?.account?.revision;
  assert.ok(revision);
  await request({ type: "removeAgentAccount", id, revision, deleteFolder });
}
async function folderOf(id: string) {
  const folder = (await status(id))?.folder;
  assert.ok(folder);
  return folder;
}
async function start(t: TestContext, provider: string) {
  const { root } = await request({ type: "projects" });
  const viewer = await connect();
  await viewer.request({
    type: "newThread",
    provider,
    root,
    draft: "",
    parentId: null,
  });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
  const threadId = viewer.views.at(-1)!.selected;
  const { act } = thread(viewer, threadId);
  async function ask(text: string) {
    const prefix =
      text === "report profile paths"
        ? "Profile paths: "
        : text === "report context guidance"
          ? "Context guidance: "
          : "Account folder: ";
    const before = viewer.views.length;
    await act({ type: "submit", text });
    return t.waitFor(
      () => {
        const reply = viewer.views
          .slice(before)
          .flatMap((view) => view.entries?.changed ?? [])
          .findLast(([, entry]) => entry.type === "agent")?.[1];
        assert.ok(reply?.type === "agent" && reply.text.startsWith(prefix));
        assert.equal(latestChat(viewer, threadId)?.status, "ready");
        return reply.text.slice(prefix.length);
      },
      // A loaded CI runner once needed more than 15 seconds.
      { timeout: 60000 },
    );
  }
  return { threadId, act, ask, viewer };
}
const account = (provider: string, root: string) =>
  request({
    type: "account",
    input: {
      workspace: root,
      id: randomUUID(),
      browserAccess: false,
      provider,
    },
    operation: { type: "account", method: null, logout: false },
  });

async function signIn(t: TestContext, provider: string, email: string) {
  const { root } = await request({ type: "projects" });
  const current = await account(provider, root);
  assert.equal(current.type, "account");
  assert.ok(current.terminals[0]);
  const id = randomUUID();
  const terminal = (command: TerminalCommand) => request({ type: "terminal", command });
  const output = () =>
    primary.terminals
      .filter((packet) => packet.terminal === id)
      .map(({ event }) => ("data" in event ? event.data : ""))
      .join("");
  const login = current.terminals[0].id;
  await terminal({ id, type: "open", root, login, cols: 80, rows: 24 });
  let reported = false;
  await t.waitFor(
    () => {
      // Answer ConPTY's cursor-position query as the terminal viewer does.
      if (!reported && output().includes("\x1b[6n")) {
        reported = true;
        void terminal({ id, type: "write", data: "\x1b[1;1R" });
      }
      assert.match(output(), /ACP login terminal ready/);
    },
    { timeout: 15000 },
  );
  await terminal({ id, type: "write", data: "account " + email + "\r" });
  await t.waitFor(() => assert.match(output(), /Test account saved/), {
    timeout: 15000,
  });
  await terminal({ id, type: "close" });
  const after = await account(provider, root);
  assert.equal(after.type, "account");
  return after.state;
}

test("each account signs in, runs and resumes in its own folder", async (t) => {
  const other = await connect();
  const id = await request(add("Work"));
  assert.match(id, /^claude~[0-9a-f]{8}$/);
  const folder = await folderOf(id);
  assert.equal(dirname(folder), join(await realpath(profileDir()), "agent-accounts"));
  assert.deepEqual(await readdir(folder), []);
  await t.waitFor(() =>
    assert.deepEqual(
      other.views
        .findLast((view) => view.agents)
        ?.agents?.map((agent) => [agent.id, agent.name, agent.account?.name]),
      [
        ["claude", "Claude Code · Default", "Default"],
        [id, "Claude Code · Work", "Work"],
      ],
    ),
  );
  assert.ok(!JSON.stringify(other.views).includes("agent-accounts"));

  const work = await start(t, id);
  const main = await start(t, "claude");
  assert.equal(await work.ask("report account folder"), folder);
  assert.notEqual(await main.ask("report account folder"), folder);

  assert.match(await signIn(t, id, "work@example.com"), /work@example\.com/);
  assert.deepEqual(await readdir(folder), ["sign-in.json"]);
  const { root } = await request({ type: "projects" });
  const first = await account("claude", root);
  assert.equal(first.type, "account");
  assert.equal(first.state, "authenticated");

  const personal = await request(add("Personal"));
  await signIn(t, personal, "work@example.com");
  assert.equal((await status(personal))?.sameAs, "Work");
  assert.equal((await status(id))?.sameAs, "Personal");
  await signIn(t, personal, "personal@example.com");
  assert.equal((await status(personal))?.sameAs, null);

  await restartAfter(0);
  assert.match((await status(id))?.state ?? "", /work@example\.com/);
  assert.match((await status(id))?.quota[0] ?? "", /35%/);
  const limits = await request({ type: "usageLimits" });
  assert.equal(limits.findLast((row) => row.provider === id)?.meters[0]?.percent, 35);
  assert.doesNotMatch(JSON.stringify(limits), /@/, "Limit history must omit both sign-in emails");
  const reopened = await connect(work.threadId);
  assert.equal(reopened.views[0].threads[work.threadId]?.provider, id);
  const before = reopened.views.length;
  await thread(reopened, work.threadId).act({
    type: "submit",
    text: "report account folder",
  });
  await t.waitFor(
    () => {
      assert.ok(
        reopened.views
          .slice(before)
          .flatMap((view) => view.entries?.changed ?? [])
          .some(([, e]) => e.type === "agent" && e.text === "Account folder: " + folder),
      );
      // The reply can arrive before the turn ends, and a running turn refuses to disconnect.
      assert.equal(latestChat(reopened, work.threadId)?.status, "ready");
    },
    { timeout: 15000 },
  );
  await thread(reopened, work.threadId).act({ type: "disconnect" });
  await remove(personal, true);
  await remove(id, true);
  assert.equal(existsSync(folder), false);
});

test("a chosen folder can't be shared, contain other data or run for an unsupported agent", async () => {
  const base = await realpath(profileDir());
  using parent = createRpcProfile();
  const outside = join(parent.path, "existing");
  await mkdir(outside);
  await writeFile(join(outside, "settings.json"), "{}");
  const id = await request(add("Existing", outside));
  assert.equal(await folderOf(id), outside);
  assert.equal((await status(id))?.managed, false);
  const alias = outside + "-alias";
  await symlink(outside, alias, "junction");
  for (const folder of [outside, alias])
    await assert.rejects(request(add("Copy", folder)), /Claude Code · Existing already uses/);
  await assert.rejects(request(add("Copy", outside, "codex")), /already uses/);
  for (const folder of [homedir(), dirname(homedir()), base, dirname(base), join(base, "agents")]) {
    await mkdir(folder, { recursive: true });
    await assert.rejects(request(add("Copy", folder)), /only holds this agent's settings/);
  }
  for (const folder of ["", "relative", join(outside, "missing"), join(outside, "settings.json")])
    await assert.rejects(request(add("Copy", folder)), /existing folder on this computer/);
  for (const name of ["", " ", "existing", "DEFAULT", "a".repeat(41), "a\nb"])
    await assert.rejects(request(add(name)), /name/);
  for (const agent of ["registry-gemini", "registry-claude-acp", "claude~00000000", id, "other"])
    await assert.rejects(request(add("Other", null, agent)), /separate accounts/);
  const revision = (await row(id))?.account?.revision;
  assert.ok(revision);
  await assert.rejects(
    request({ type: "removeAgentAccount", id, revision, deleteFolder: true }),
    /didn't create this folder/,
  );
  await remove(id);
  assert.equal(await readFile(join(outside, "settings.json"), "utf8"), "{}");
  assert.equal(await row(id), undefined);
});

test("only the owner manages accounts and stale edits fail", async () => {
  const web = await connect(undefined, true);
  const id = await request(add("Work"));
  const revision = (await row(id, web))?.account?.revision;
  assert.ok(revision);
  const rename = {
    type: "renameAgentAccount",
    id,
    revision,
    name: "Studio",
  } as const;
  const drop = {
    type: "removeAgentAccount",
    id,
    revision,
    deleteFolder: true,
  } as const;
  for (const command of [add("Web"), rename, drop])
    await assert.rejects(web.request(command), /requires the profile owner/);
  await request(rename);
  assert.equal((await row(id, web))?.name, "Claude Code · Studio");
  await assert.rejects(request({ ...rename, name: "Older" }), /changed/);
  await assert.rejects(request(drop), /changed/);
  await assert.rejects(
    request({
      ...rename,
      revision: (await row(id))!.account!.revision!,
      name: "default",
    }),
    /already has this name/,
  );

  const base = {
    type: "renameAgentAccount",
    id: "claude",
    name: "Personal",
  } as const;
  await request({ ...base, revision: null });
  await assert.rejects(request({ ...base, revision: null }), /changed/);
  const main = (await row("claude"))?.account;
  assert.ok(main?.revision);
  assert.equal(main.name, "Personal");
  await assert.rejects(
    request({
      type: "removeAgentAccount",
      id: "claude",
      revision: main.revision,
      deleteFolder: false,
    }),
    /changed/,
  );
  await restartAfter(0);
  assert.equal((await row("claude"))?.account?.name, "Personal");
  assert.equal((await row(id))?.account?.name, "Studio");
  await request({ ...base, revision: main.revision, name: "Default" });
  await remove(id, true);
  assert.equal((await row("claude"))?.name, "Claude Code");
});

test("work in progress blocks removal, history survives and defaults reset", async (t) => {
  const { root } = await request({ type: "projects" });
  const id = await request(add("Work"));
  const neighbor = await request(add("Other"));
  const folder = await folderOf(id);
  await request({
    type: "preferences",
    changes: {
      provider: id,
      defaultModel: "account-specific",
      labScheduledTasks: true,
      labWorkflows: true,
      promptSuggestions: { mode: "model", provider: id, model: "example" },
    },
  });
  await request({
    type: "setProjectProvider",
    root,
    provider: id,
    model: "account-specific",
  });
  const live = await start(t, id);
  assert.equal(
    await live.ask("report account folder"),
    folder,
    "An added account must run in its own folder",
  );
  assert.equal((await row(id))?.inUse, true);
  assert.equal((await row(neighbor))?.inUse, false);
  await assert.rejects(remove(id), /Disconnect/);
  await live.act({ type: "disconnect" });
  const task = await request({
    type: "createSchedule",
    spec: {
      name: "Report",
      root,
      provider: id,
      prompt: "identify",
      timing: { type: "interval", minutes: 90 },
    },
  });
  await assert.rejects(remove(id), /scheduled tasks/);
  const file = join(profileDir(), "accounts.tukibackup");
  backup(profileDir(), "export", file);
  const saved = await readFile(file, "utf8");
  assert.ok(saved.includes("report account folder"));
  assert.ok(!saved.includes("account-specific"));
  assert.ok(!saved.includes(id), "A backup must not name an account on this computer");
  assert.deepEqual(JSON.parse(saved.slice(saved.indexOf("\n") + 1)).preferences.promptSuggestions, {
    mode: "off",
  });
  assert.deepEqual((await connect()).views[0].preferences.promptSuggestions, {
    mode: "model",
    provider: id,
    model: "example",
  });
  backup(profileDir(), "review", file);
  await request({
    type: "deleteSchedule",
    id: task.id,
    revision: task.revision,
  });
  const flow = await request({
    type: "createWorkflow",
    root,
    definition: {
      name: "Review",
      trigger: { type: "schedule", timing: { type: "interval", minutes: 20 } },
      steps: [
        {
          id: "review",
          run: {
            type: "agents",
            agents: [{ provider: id, prompt: "inspect" }],
          },
        },
      ],
    },
  });
  await assert.rejects(remove(id), /workflows/);
  await request({
    type: "deleteWorkflow",
    target: { root, id: flow.id, revision: flow.revision },
  });
  await remove(id);
  assert.ok(existsSync(folder), "Tuki deletes a folder only when asked");
  await restartAfter(0);
  const view = (await connect(live.threadId)).views[0];
  assert.equal(view.threads[live.threadId]?.provider, id);
  assert.notEqual(view.preferences.provider, id);
  assert.equal(view.preferences.defaultModel, undefined);
  assert.equal(view.preferences.modelOverrides[root], undefined);
  assert.deepEqual(view.preferences.promptSuggestions, { mode: "off" });
  assert.equal(view.preferences.overrides[root], undefined);
  assert.ok(view.agents.some((agent) => agent.id === neighbor));
  assert.equal(await status(id), undefined);
  await assert.rejects(
    thread(await connect(live.threadId), live.threadId).act({
      type: "connect",
    }),
    /Choose an enabled agent/,
  );
  // The kept folder can be connected again, with its sign-in and history.
  const again = await request(add("Work", folder));
  assert.equal(await folderOf(again), folder);
  await remove(again);
  await remove(neighbor, true);
});

test("a missing folder stops the account instead of starting signed out", async (t) => {
  const { root } = await request({ type: "projects" });
  const id = await request(add("Work"));
  const folder = await folderOf(id);
  await rename(folder, folder + "-moved");
  await assert.rejects(account(id, root), /folder is missing/);
  const viewer = await connect();
  await viewer.request({
    type: "newThread",
    provider: id,
    root,
    draft: "",
    parentId: null,
  });
  await t.waitFor(() => assert.notEqual(viewer.views.at(-1)!.selected, viewer.views[0].selected));
  const threadId = viewer.views.at(-1)!.selected;
  await thread(viewer, threadId).act({ type: "connect" });
  await t.waitFor(
    () => assert.match(JSON.stringify(viewer.views), /This account's folder is missing/),
    { timeout: 15000 },
  );
  assert.equal(existsSync(folder), false);
  await rename(folder + "-moved", folder);
  await account(id, root);
  await thread(viewer, threadId).act({ type: "disconnect" });
  // A link in place of the folder is never followed when deleting.
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep.md"), "Keep");
  await rename(folder, folder + "-moved");
  await symlink(outside, folder, "junction");
  await assert.rejects(remove(id, true), /could not be deleted/);
  assert.equal(await readFile(join(outside, "keep.md"), "utf8"), "Keep");
  assert.equal(await row(id), undefined);
});

test("an incompatible Kiro update leaves profiles manageable and restores them on v3", async (t) => {
  await restartAfter(0, { dataDir: join(profileDir(), "kiro-update"), noAdapters: true });
  t.after(() => restartAfter(0));
  const agent = "registry-kiro";
  const install = async (version: string, env: Record<string, string> = {}) =>
    request({
      type: "saveAgent",
      id: agent,
      revision: (await row(agent))?.revision ?? null,
      agent: {
        name: "Kiro CLI",
        version,
        env,
        command: [process.execPath, peer, "--fixture-home=KIRO_HOME"],
        enabled: true,
      },
    });
  await install("3.14.0");
  const id = await request({ ...add("Work", null, agent), preview: true });
  const folder = await folderOf(id);
  const { root } = await request({ type: "projects" });
  await install("3.14.0", { kiro_home: folder });
  await assert.rejects(account(id, root), /another account uses this folder/i);
  await install("3.14.0", { KIRO_HOME: folder });
  await assert.rejects(account(agent, root), /another account uses this folder/i);
  const original = await start(t, agent);
  await original.act({ type: "connect" });
  await t.waitFor(
    () => assert.match(JSON.stringify(original.viewer.views), /Another account uses this folder/),
    { timeout: 15000 },
  );
  await original.act({ type: "disconnect" });
  await install("4.0.0");
  assert.equal((await row(agent))?.enabled, true);
  assert.equal((await row(agent))?.account?.unavailable, true);
  const saved = await row(id);
  assert.equal(saved?.enabled, false);
  assert.ok(saved?.account?.revision);
  await assert.rejects(
    request({ ...add("Home", null, agent), preview: true }),
    /separate accounts/,
  );
  await request({
    type: "renameAgentAccount",
    id,
    revision: saved.account.revision,
    name: "Studio",
  });
  await install("3.14.0");
  assert.equal((await row(id))?.enabled, true);
  assert.equal((await row(id))?.account?.name, "Studio");
  assert.equal(await folderOf(id), folder);
  await writeFile(join(folder, "keep.md"), "Keep");
  await install("4.0.0", { KIRO_HOME: folder });
  await assert.rejects(remove(id, true), /could not be deleted/);
  assert.equal(existsSync(folder), true);
  assert.equal((await row(agent))?.account, undefined);
  assert.equal(await readFile(join(folder, "keep.md"), "utf8"), "Keep");
});

test("Gemini keeps forced encrypted storage and refuses extra accounts", async (t) => {
  await restartAfter(0, { dataDir: join(profileDir(), "gemini-encrypted"), noAdapters: true });
  t.after(() => restartAfter(0));
  const agent = "registry-gemini";
  const install = async (encrypted: boolean) =>
    request({
      type: "saveAgent",
      id: agent,
      revision: (await row(agent))?.revision ?? null,
      agent: {
        name: "Gemini CLI",
        version: "0.74.1",
        enabled: true,
        command: [process.execPath, peer],
        env: { GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: String(encrypted) },
      },
    });
  await install(true);
  assert.equal((await row(agent))?.enabled, true);
  assert.equal((await row(agent))?.account, undefined);
  await assert.rejects(
    request({ ...add("Work", null, agent), preview: true }),
    /separate accounts/,
  );
  await install(false);
  const id = await request({ ...add("Work", null, agent), preview: true });
  await install(true);
  assert.equal((await row(id))?.enabled, false);
  assert.equal((await row(id))?.account?.unavailable, true);
  await remove(id, true);
  assert.equal((await row(agent))?.account, undefined);
});

const xdg = {
  XDG_DATA_HOME: "data",
  XDG_CONFIG_HOME: "config",
  XDG_STATE_HOME: "state",
  XDG_CACHE_HOME: "cache",
};
const openCode = {
  ...xdg,
  OPENCODE_CONFIG_DIR: "config/opencode",
  OPENCODE_DB: "data/opencode/opencode.db",
};
const previewProfiles: [string, string, string, Record<string, string>?][] = [
  ["kiro", "3.14.0", "KIRO_HOME"],
  ["kimi-code", "2.11.0", "KIMI_CODE_HOME"],
  ["grok-build", "1.0.120", "GROK_HOME"],
  ["pi-acp", "0.0.36", "PI_CODING_AGENT_DIR"],
  ["gemini", "0.74.1", "GEMINI_CLI_HOME"],
  ["github-copilot-cli", "1.0.129", "COPILOT_HOME"],
  ["qwen-code", "0.31.1", "QWEN_HOME"],
  ["cline", "3.0.77", "CLINE_DATA_DIR", { CLINE_DIR: "", CLINE_DATA_DIR: "data" }],
  ["opencode", "2.6.7", "XDG_DATA_HOME", openCode],
  ["opencode-v2", "2.6.7", "XDG_DATA_HOME", openCode],
  ["kilo", "7.8.32", "XDG_DATA_HOME", { ...xdg, KILO_CONFIG_DIR: "config/kilo" }],
];

for (const [release, version, variable, paths = { [variable]: "" }] of previewProfiles) {
  test(
    release + " requires opt-in and isolates sign-in, thread launches and context guidance",
    async (t) => {
      const agent = "registry-" + release;
      const keys = Object.keys(paths);
      const base = join(await realpath(profileDir()), release);
      const first = join(base, "original");
      await mkdir(first, { recursive: true });
      const options = { dataDir: join(base, "data"), contextHome: base, noAdapters: true };
      await restartAfter(0, options);
      t.after(() => restartAfter(0));
      await request({
        type: "saveAgent",
        id: agent,
        revision: null,
        agent: {
          name: release,
          version,
          command: [
            process.execPath,
            peer,
            "--fixture-home=" + variable,
            "--fixture-keys=" + keys.join(","),
          ],
          env: Object.fromEntries(keys.map((key) => [key, first])),
          enabled: true,
        },
      });
      assert.equal((await row(agent))?.account?.preview, true);
      const create = add("Work", null, agent);
      await assert.rejects(
        request(create),
        /confirm.*preview/i,
        "A preview account requires explicit consent",
      );
      await assert.rejects(primary.requestRaw({ ...create, preview: "true" }));
      await assert.rejects(request({ ...create, preview: false }), /confirm.*preview/i);
      await assert.rejects(request({ ...create, preview: true, folder: first }), /already uses/);
      const id = await request({ ...create, preview: true });
      const folder = await folderOf(id);
      assert.notEqual(folder, first);
      const expected = Object.fromEntries(
        Object.entries(paths).map(([key, path]) => [key, join(folder, path)]),
      );
      const signInDir = release === "gemini" ? join(folder, ".gemini") : expected[variable]!;
      if (release === "kilo" || release === "gemini") {
        const { root } = await request({ type: "projects" });
        await symlink(first, signInDir, "junction");
        await assert.rejects(account(id, root), /another account uses this folder/i);
        await rename(signInDir, join(base, "redirected"));
      }
      assert.equal((await row(id))?.account?.name, "Work");
      if (release === "kiro") {
        const { root } = await request({ type: "projects" });
        const offer = await account(id, root);
        assert.equal(offer.type, "account");
        const login = offer.terminals[0]!.id;
        await rename(folder, folder + "-saved");
        await symlink(first, folder, "junction");
        await assert.rejects(
          request({
            type: "terminal",
            command: { id: randomUUID(), type: "open", root, login, cols: 80, rows: 24 },
          }),
          /another account uses this folder/i,
        );
        await rename(folder, join(base, "redirected"));
        await rename(folder + "-saved", folder);
        assert.deepEqual(await readdir(first), []);
      }
      await writeFile(join(folder, "AGENTS.md"), "Not a Codex profile");
      const review = await request({ type: "reviewContexts" });
      assert.ok(review.accounts.includes(id));
      assert.ok(!review.agents.includes(id));
      assert.ok(!review.items.some((item) => item.source.includes(folder)));
      const enabled = await request({
        type: "syncContexts",
        revision: review.revision,
        items: [],
        agents: [id],
        automatic: false,
      });
      assert.deepEqual(enabled.agents, [id]);
      assert.equal(await readFile(join(folder, "AGENTS.md"), "utf8"), "Not a Codex profile");
      assert.deepEqual(await readdir(folder), ["AGENTS.md"]);
      assert.match((await signIn(t, id, "work@example.com")) ?? "", /work@example\.com/);
      assert.deepEqual(
        JSON.parse(await readFile(join(signInDir, "fixture-paths.json"), "utf8")),
        expected,
        "The login terminal must use the selected profile paths",
      );
      assert.deepEqual(await readdir(first), []);
      const work = await start(t, id);
      const original = await start(t, agent);
      assert.deepEqual(JSON.parse(await work.ask("report profile paths")), expected);
      assert.equal(await work.ask("report account folder"), expected[variable]);
      assert.equal(await original.ask("report account folder"), first);
      assert.equal(await work.ask("report context guidance"), "shared");
      assert.equal(await original.ask("report context guidance"), "private");
      await restartAfter(0, options);
      const { root } = await request({ type: "projects" });
      const saved = await account(id, root);
      assert.equal(saved.type, "account");
      assert.match(saved.state ?? "", /work@example\.com/);
      const neighbor = await account(agent, root);
      assert.equal(neighbor.type, "account");
      assert.equal(neighbor.state, "authenticated");
      await remove(id, true);
      assert.equal(existsSync(folder), false);
      assert.ok(existsSync(first));
      const after = await request({ type: "reviewContexts" });
      assert.ok(!after.accounts.includes(id));
      assert.ok(!after.agents.includes(id));
      await request({ type: "disableContextSync", revision: after.revision });
    },
  );
}

test("accounts share the installed agent, stop when it is disabled and return with it", async (t) => {
  const options = {
    dataDir: join(profileDir(), "installed"),
    noAdapters: true,
  };
  await restartAfter(0, options);
  t.after(() => restartAfter(0));
  await assert.rejects(request(add("Work")), /separate accounts/);
  const install = {
    type: "saveAgent" as const,
    id: "claude",
    revision: null,
    agent: {
      name: "Claude Code",
      version: "1.0.0",
      command: [process.execPath, peer],
      enabled: true,
    },
  };
  await request(install);
  const id = await request(add("Work"));
  const folder = await folderOf(id);
  const agent = await row("claude");
  assert.ok(agent?.revision);
  assert.equal((await row(id))?.version, "1.0.0");
  const live = await start(t, id);
  assert.equal(await live.ask("report account folder"), folder);
  const off = {
    type: "enable" as const,
    id: "claude",
    enabled: false,
    revision: agent.revision,
  };
  await assert.rejects(
    request({ type: "uninstallAgent", id: "claude", revision: agent.revision }),
    /Disconnect/,
  );
  await assert.rejects(request({ ...off, id }), /agent/i);
  await live.act({ type: "disconnect" });
  const [disabled] = await request(off);
  assert.ok(disabled?.revision);
  assert.equal((await row(id))?.enabled, false);
  await assert.rejects(live.act({ type: "connect" }), /Choose an enabled agent/);
  await request({
    type: "uninstallAgent",
    id: "claude",
    revision: disabled.revision,
  });
  assert.deepEqual(await request({ type: "agents" }), []);
  assert.ok(existsSync(folder));
  await request(install);
  assert.equal((await row(id))?.name, "Claude Code · Work");
  await live.act({ type: "connect" });
  await t.waitFor(() => assert.equal(latestChat(live.viewer, live.threadId)?.status, "ready"), {
    timeout: 15000,
  });
  await live.act({ type: "disconnect" });
});
