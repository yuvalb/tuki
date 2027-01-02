import type { AccountRequest } from "@tuki/client/shared/session";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  useServer,
  connect,
  primary,
  profileDir,
  request,
  restartAfter,
} from "@tuki/testing/workspace-rpc";

useServer();

test("preview login questions are scoped to their account dialog and answered once", async () => {
  const { root } = await request({ type: "projects" });
  const input = {
    workspace: root,
    id: crypto.randomUUID(),
    browserAccess: false,
    provider: "codex",
  };
  const account = (target: typeof input, operation: AccountRequest) =>
    request({ type: "account", input: target, operation });
  const q = await account(input, {
    type: "account",
    method: "test",
    logout: false,
  });
  assert.equal(q.type, "question");
  assert.equal(q.message, "Account name");
  const response = {
    type: "answer" as const,
    requestId: q.requestId,
    action: "accept",
    content: JSON.stringify({ name: "Work" }),
  };
  await assert.rejects(account({ ...input, id: crypto.randomUUID() }, response), /expired/);
  const result = await account(input, response);
  assert.equal(result.type, "account");
  assert.equal(result.state, "authenticated / Work (active)");
  assert.ok(result.quota[0]);
  assert.match(result.quota[0], /89%/);
  const history = await request({ type: "usageLimits" });
  const last = history.findLast((row) => row.provider === "codex");
  assert.ok(last && last.time > 0);
  assert.deepEqual(last.meters, [
    {
      pool: "work",
      id: "requests",
      label: "work · requests",
      status: null,
      percent: 89,
      remaining: null,
      unit: null,
      resetsAt: null,
    },
  ]);
  assert.deepEqual(Object.keys(last).sort(), ["meters", "provider", "time"]);
  await assert.rejects(account(input, response), /expired/);
});

test("signing out in a second viewer expires a pending login and its quota", async () => {
  const { root } = await request({ type: "projects" });
  const input = {
    workspace: root,
    id: crypto.randomUUID(),
    browserAccess: false,
    provider: "codex",
  };
  const question = await request({
    type: "account",
    input,
    operation: { type: "account", method: "test", logout: false },
  });
  assert.equal(question.type, "question");
  const other = await connect();
  const logout = await other.request({
    type: "account",
    input: { ...input, id: crypto.randomUUID() },
    operation: { type: "account", method: null, logout: true },
  });
  assert.equal(logout.type, "account");
  assert.equal(logout.state, "unauthenticated");
  await assert.rejects(
    request({
      type: "account",
      input,
      operation: {
        type: "answer",
        requestId: question.requestId,
        action: "accept",
        content: JSON.stringify({ name: "Work" }),
      },
    }),
    /expired/,
  );
  assert.ok(!(await request({ type: "usageLimits" })).some((row) => row.provider === "codex"));
});

// Read every profile file. Only a file that has since disappeared or the server's
// own instance lock may be skipped, and the saved database must be among the files read.
async function assertNoTrace(dir: string, text: string) {
  const found = [];
  const scanned = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    let bytes;
    try {
      bytes = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
      if (error.code === "ENOENT" && !existsSync(path)) continue;
      // The running server holds its instance lock exclusively on Windows.
      if (error.code === "EBUSY" && path === join(dir, "server.lock")) continue;
      throw error;
    }
    scanned.push(basename(path));
    if (bytes.includes(text)) found.push(path);
  }
  assert.ok(scanned.includes("tuki.sqlite3"), "The saved database was not scanned");
  assert.deepEqual(found, [], "A profile file carried login input");
}

// Agents own sign-in. Tuki relays the agent's terminal login to the viewer
// that opened it and never keeps the traffic.
test("terminal sign-in traffic stays with its viewer and never persists", async (t) => {
  const { root } = await request({ type: "projects" });
  const input = {
    workspace: root,
    id: crypto.randomUUID(),
    browserAccess: false,
    provider: "claude",
  };
  const account = await request({
    type: "account",
    input,
    operation: { type: "account", method: null, logout: false },
  });
  assert.equal(account.type, "account");
  assert.ok(account.terminals[0]);
  assert.deepEqual(
    account.terminals.map((m) => m.name),
    ["Sign in via terminal"],
  );
  const other = await connect();
  const id = crypto.randomUUID();
  const secret = crypto.randomUUID();
  const terminal = (command: import("@tuki/protocol").TerminalCommand) =>
    request({ type: "terminal", command });
  const output = () =>
    primary.terminals
      .filter((p) => p.terminal === id)
      .map((p) => ("data" in p.event ? p.event.data : ""))
      .join("");
  const signIn = await terminal({
    id,
    type: "open",
    root,
    login: account.terminals[0].id,
    cols: 80,
    rows: 24,
  });
  assert.equal(signIn, null, "a sign-in terminal must never issue a resume key");
  // Windows ConPTY waits for the cursor position that a terminal emulator reports.
  let reported = false;
  await t.waitFor(
    () => {
      if (!reported && output().includes("\x1b[6n")) {
        reported = true;
        void terminal({ id, type: "write", data: "\x1b[1;1R" });
      }
      assert.match(output(), /ACP login terminal ready/);
    },
    { timeout: 15000 },
  );
  await terminal({ id, type: "write", data: "fixture " + secret + "\r" });
  const digest = await t.waitFor(
    () => {
      const reply = output().match(/Test sign-in digest ([0-9a-f]{64})/);
      assert.ok(reply, "The agent did not acknowledge the sign-in code");
      return reply[1];
    },
    { timeout: 15000 },
  );
  assert.equal(
    digest,
    createHash("sha256").update(secret).digest("hex"),
    "The agent received a different sign-in code",
  );
  await terminal({ id, type: "close" });

  // A login key is single-use, so a replay cannot restart the sign-in.
  await assert.rejects(
    request({
      type: "terminal",
      command: {
        type: "open",
        root,
        login: account.terminals[0].id,
        id: crypto.randomUUID(),
        cols: 80,
        rows: 24,
      },
    }),
    /expired/,
  );
  assert.deepEqual(
    other.terminals.filter((p) => p.terminal === id),
    [],
  );
  for (const views of [primary.views, other.views])
    assert.ok(!JSON.stringify(views).includes(secret), "A view carried login input");
  await assertNoTrace(profileDir(), secret);

  await restartAfter(0);
  assert.ok(!JSON.stringify(primary.views).includes(secret), "A restored view carried login input");
  await assertNoTrace(profileDir(), secret);
});
