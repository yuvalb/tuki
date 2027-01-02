import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { before, after } from "node:test";
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { githubPeer, peer, serverBinary, peersDir } from "./paths.ts";
import { serverEnvironment } from "./server-environment.ts";

import type { ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { ViewerHandshake, WorkspaceCommand } from "@tuki/protocol";
import {
  connectViewer as openViewer,
  type ViewerSocket,
  type RpcClient,
  type FixtureReply,
} from "./viewer.ts";
interface StartOptions {
  dataDir?: string;
  workspace?: string;
  codexFlag?: string;
  codexScript?: string;
  noAdapters?: boolean;
  noCodex?: boolean;
  githubChecksPass?: boolean;
  pollGithubOnStart?: boolean;
  scratch?: boolean;
  contextHome?: string;
  codexHome?: string;
  remotePort?: number;
  pushRelayFile?: string;
}
let server: ChildProcessByStdio<Writable, Readable, Readable>;
let log = "";
let profile: ReturnType<typeof createRpcProfile>, token: string, url: string;
const webToken = crypto.randomUUID();
const connections = new Set<ViewerSocket>();
export let primary: RpcClient;
const roots = new Set<string>();

export function createRpcProfile(directory = tmpdir()) {
  // Windows can spell TEMP as an 8.3 alias. Context discovery checks the full path.
  const path = mkdtempSync(join(realpathSync.native(directory), "tuki-rpc-"));
  let removed = false;
  function remove() {
    if (removed) return;
    // A Windows process can briefly hold its working directory after the server exits.
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
    removed = true;
  }
  return { path, remove, [Symbol.dispose]: remove };
}

export function useServer() {
  before(async () => {
    profile = createRpcProfile();
    await start();
  });
  after(async () => {
    await stop();
    profile?.remove();
  });
}

async function start({
  dataDir = profile.path,
  workspace = profile.path,
  codexFlag = "--login-form",
  codexScript = "capabilities.ts",
  noAdapters = false,
  noCodex = false,
  githubChecksPass = false,
  pollGithubOnStart = false,
  scratch = false,
  contextHome,
  codexHome,
  remotePort,
  pushRelayFile,
}: StartOptions = {}) {
  token = crypto.randomUUID();
  const home = contextHome || (codexFlag === "--contexts" && profile.path);
  server = spawn(
    serverBinary,
    noAdapters ? ["--exit-on-stdin-eof"] : ["--exit-on-stdin-eof", "--", process.execPath, peer],
    {
      env: serverEnvironment({
        ...(remotePort && {
          TUKI_REMOTE_ORIGIN: "https://phone.example",
          TUKI_REMOTE_PORT: String(remotePort),
          TUKI_PUSH_RELAY_FILE: pushRelayFile,
        }),
        ...(home && {
          HOME: home,
          USERPROFILE: home,
          CODEX_HOME: codexHome ?? join(home, ".codex"),
          CLAUDE_CONFIG_DIR: join(home, ".claude"),
        }),
        TUKI_TEST_GH_POLL_ON_START: pollGithubOnStart ? "1" : undefined,
        TUKI_TEST_GH_COMMAND: JSON.stringify([
          process.execPath,
          githubPeer,
          profile.path,
          ...(githubChecksPass ? ["--checks-pass"] : []),
        ]),
        TUKI_CODEX_COMMAND:
          noAdapters || noCodex
            ? undefined
            : JSON.stringify([process.execPath, join(peersDir, codexScript), codexFlag]),
        TUKI_WORKFLOW_KEYS_FILE: join(profile.path, "workflow-keys.json"),
        TUKI_WORKSPACE: scratch ? undefined : workspace,
        TUKI_MANAGED_HOME: undefined,
        TUKI_DATA_DIR: dataDir,
        TUKI_TOKEN: token,
        TUKI_CLIENT_TOKEN: webToken,
        TUKI_PORT: "0",
        TUKI_HOST: "127.0.0.1",
      }),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  log = "";
  server.stderr.setEncoding("utf8").on("data", (text: string) => {
    log += text;
    process.stderr.write(text);
  });
  // Without this, a server that stops early leaves the whole suite waiting.
  const stopped = once(server, "exit").then(([code]) => {
    throw new Error("The server stopped before it was ready: " + code);
  });
  const ready = once(createInterface({ input: server.stdout }), "line", {
    signal: AbortSignal.timeout(30_000),
  });
  const [line] = await Promise.race([ready, stopped]);
  url = "ws://127.0.0.1:" + JSON.parse(line).port + "/client";
  primary = await connect();
}
export async function rejectUnauthenticated(command: unknown) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  const closed = once(socket, "close");
  socket.send(JSON.stringify({ token: crypto.randomUUID(), command }));
  const [event] = await closed;
  assert.equal(event.code, 4401);
}

export async function connect(selected?: string, web = false, lastSaved?: string) {
  return connectViewer(new WebSocket(url), { token: web ? webToken : token, selected, lastSaved });
}
export function connectViewer(socket: ViewerSocket, auth: ViewerHandshake) {
  connections.add(socket);
  return openViewer(socket, auth, () => connections.delete(socket));
}
async function stop() {
  for (const socket of connections) socket.close();
  connections.clear();
  roots.clear();
  if (server?.exitCode === null && server.signalCode === null) {
    const child = server;
    const signal = AbortSignal.timeout(15_000);
    const done = once(child, "exit", { signal });
    child.stdin.end();
    try {
      await done;
    } catch (error) {
      if (!signal.aborted) throw error;
      child.kill("SIGKILL");
      throw new Error("Integration server failed to exit after stdin closed", { cause: error });
    }
  }
}
export async function restartAfter(at: number, options?: StartOptions, whileStopped?: () => void) {
  await stop();
  whileStopped?.();
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));
  await start(options);
}
export async function upgradeFromBeforeLab() {
  await stop();
  using db = new DatabaseSync(join(profile.path, "tuki.sqlite3"));
  db.exec(
    "UPDATE preferences SET data=json_remove(data,'$.labContexts','$.labWorkflows','$.labScheduledTasks','$.labThreadProfiler','$.labPinnedPhrases','$.labHome')",
  );
  await start();
}
export const profileDir = () => profile.path;
/** What the server has logged since it last started. */
export const serverLog = () => log;
export function workflowEndpoint(id: string) {
  return new URL("/hooks/workflows/" + id, url.replace("ws:", "http:"));
}
export function request<C extends WorkspaceCommand>(command: C): Promise<FixtureReply<C>> {
  return primary.request(command);
}
export function requestRaw(command: unknown) {
  return primary.requestRaw(command);
}
export async function setupTarget(threadId: string) {
  const target = (await connect(threadId)).views[0].threads[threadId];
  assert.ok(target);
  const { provider, workspace, setupRevision: revision } = target;
  return { provider, workspace, revision };
}
export async function run<C extends WorkspaceCommand>(
  root: string,
  command: C,
): Promise<FixtureReply<C>> {
  if (!roots.has(root)) {
    await request({ type: "addRoot", root });
    roots.add(root);
  }
  return request(command);
}
