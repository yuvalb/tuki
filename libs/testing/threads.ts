import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { ThreadAction, WorkspaceCommand } from "@tuki/protocol";
import type { View } from "./viewer.ts";

type NewThread = Extract<WorkspaceCommand, { type: "newThread" }>;
type ThreadOptions = Partial<Omit<NewThread, "type" | "root">>;

export function newThread(
  root: string,
  { provider = null, draft = "", parentId = null }: ThreadOptions = {},
): NewThread {
  return { type: "newThread", root, provider, draft, parentId };
}

export async function openThread(
  t: TestContext,
  viewer: { views: View[]; request(command: NewThread): Promise<string> },
  root: string,
  options?: ThreadOptions,
) {
  const previous = viewer.views.at(-1)!.selected;
  const id = await viewer.request(newThread(root, options));
  assert.notEqual(id, previous);
  await t.waitFor(() => assert.equal(viewer.views.at(-1)?.selected, id), { timeout: 15000 });
  return id;
}

// A patch can omit an unchanged chat. A supplied chat replaces every field,
// including workspace grants that may no longer be present.
export function latestChat(client: { views: View[] }, threadId: string) {
  return client.views.findLast((v) => v.selected === threadId && v.chat)?.chat;
}
export function requiredChat(client: { views: View[] }, threadId: string) {
  const chat = latestChat(client, threadId);
  assert.ok(chat, "expected a complete chat for the selected thread");
  return chat;
}

// These scripted agents report at least one option, sometimes after tool discovery.
export function waitForWorkspaceTools(t: TestContext, viewer: { views: View[] }, id: string) {
  return t.waitFor(
    () => {
      assert.equal(viewer.views.at(-1)?.selected, id);
      const chat = requiredChat(viewer, id);
      assert.ok(chat.workspaceTools, "new thread has no workspace tools");
      assert.ok(chat.options.length, "new thread has not reported its settings");
      return chat.workspaceTools;
    },
    { timeout: 15000 },
  );
}

export function thread<
  T extends {
    request(command: WorkspaceCommand): Promise<unknown>;
    requestRaw(command: unknown): Promise<unknown>;
    views: View[];
  },
>(client: T, threadId: string) {
  // Simulate opening a fresh dialog for ordinary actions. Explicit reviews and raw
  // requests pass through unchanged for stale and missing review tests.
  async function act(action: ThreadAction) {
    if (
      (action.type === "deleteThread" || (action.type === "setArchived" && action.archived)) &&
      action.review === undefined
    ) {
      const impact = (await client.request({
        type: "threadImpact",
        threadId,
        archive: action.type === "setArchived",
      })) as import("@tuki/protocol").ThreadImpact;
      assert.ok(impact.review);
      action = { ...action, review: impact.review };
    }
    return client.request({ type: "thread", threadId, action });
  }
  async function call(t: TestContext, name?: string, args: object = {}) {
    const before = client.views.length;
    const text = "tuki:" + JSON.stringify({ name, arguments: args });
    await act({ type: "submit", text });
    let answer: string | undefined;
    await t.waitFor(
      () => {
        const changes = client.views.slice(before).filter((v) => v.selected === threadId);
        // A delegation wake can finish between submission and this queued turn.
        // Match the exact request in the transcript before accepting its reply.
        const entries = changes.flatMap((v) => v.entries?.changed ?? []);
        const sent = entries.find(([, e]) => e.type === "user" && e.text === text);
        assert.ok(sent, "scripted MCP prompt was not dispatched");
        const reply = entries.find(
          ([, e]) => e.type === "agent" && e.position > sent[1].position,
        )?.[1];
        answer = reply?.type === "agent" ? reply.text : undefined;
        assert.ok(answer, "scripted adapter did not return an MCP result");
        assert.equal(latestChat(client, threadId)?.status, "ready");
      },
      { timeout: 15000 },
    );
    assert.ok(answer);
    return JSON.parse(answer);
  }
  const access = (enabled: boolean, revision: string) =>
    client.request({
      type: "setWorkspaceTools",
      threadId,
      revision,
      enabled,
    });
  const actRaw = (action: unknown) => client.requestRaw({ type: "thread", threadId, action });
  return { act, actRaw, call, access, threadId, client };
}
