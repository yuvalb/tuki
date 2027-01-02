import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import type { TestContext } from "node:test";
import { WebSocket } from "ws";
import { connectViewer, primary, profileDir, restartAfter } from "./server.ts";
import type { RpcClient, Thread } from "./viewer.ts";

export async function freePort() {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  listener.close();
  await once(listener, "close");
  assert.ok(address && typeof address === "object");
  return address.port;
}

export const nativeSocket = (url: string) =>
  new WebSocket(url, { origin: "capacitor://localhost" });

export async function exchange(
  url: string,
  pair: string | undefined,
  { version = 1, origin = "capacitor://localhost" } = {},
) {
  assert.ok(pair, "expected a pairing invitation");
  const ws = new WebSocket(url, { origin });
  await once(ws, "open");
  const result = new Promise<string>((resolve, reject) => {
    ws.onmessage = ({ data }) => resolve(JSON.parse(String(data)).paired);
    ws.onclose = ({ code }) => reject(new Error("Pairing closed " + code));
  });
  ws.send(JSON.stringify({ version, pair, name: "Test phone" }));
  return result.finally(() => ws.close());
}

export async function startPhoneHost({ pushRelayFile }: { pushRelayFile?: string } = {}) {
  const port = await freePort();
  await restartAfter(0, { remotePort: port, pushRelayFile });
  const url = "ws://127.0.0.1:" + port + "/client";
  const { pair } = await primary.request({ type: "phones", action: "pair" });
  const device = await exchange(url, pair);
  const socket = new WebSocket(url, { origin: "https://localhost" });
  const phone = await connectViewer(socket, {
    device,
    version: 1,
    selected: primary.views[0].selected,
  });
  return {
    desktop: primary,
    phone,
    stop: () => phone.close(),
    dir: profileDir(),
    port,
    url,
    socket,
    device,
    pair,
  };
}

// A changed summary replaces the whole row. Null removes it from the phone.
export function phoneThreads(phone: RpcClient) {
  const threads: Record<string, Thread> = {};
  for (const view of phone.views) {
    for (const [id, summary] of Object.entries(view.threads ?? {})) {
      if (summary) threads[id] = summary;
      else delete threads[id];
    }
  }
  return threads;
}

export async function createThread(t: TestContext, desktop: RpcClient, draft: string) {
  const { root } = await desktop.request({ type: "projects" });
  const start = desktop.views.length;
  const id = await desktop.request({
    type: "newThread",
    root,
    provider: "claude",
    draft,
    parentId: null,
  });
  await t.waitFor(() =>
    assert.ok(
      desktop.views.slice(start).some((v) => v.selected === id && v.threads?.[id]?.draft === draft),
    ),
  );
  return id;
}
