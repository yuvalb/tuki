import assert from "node:assert/strict";
import { test } from "node:test";
import type { ThreadStatus } from "@tuki/protocol";
import { latestChat, openThread, thread, waitForWorkspaceTools } from "./threads.ts";
import type { Snapshot, View } from "./viewer.ts";

function chatState(status: ThreadStatus): Snapshot["chat"] {
  return {
    status,
    permissions: [],
    options: [],
    commands: [],
    paused: false,
    browserAccess: false,
  };
}

test("opening a thread waits for the ID in the reply even if a different selection arrives first", async (t) => {
  const views: View[] = [{ selected: "original" }];
  const viewer = {
    views,
    async request(command: unknown) {
      assert.deepEqual(command, {
        type: "newThread",
        root: "garden",
        provider: null,
        parentId: null,
        draft: "",
      });
      views.push({ selected: "other" });
      setImmediate(() => views.push({ selected: "new" }));
      return "new";
    },
  };
  assert.equal(await openThread(t, viewer, "garden"), "new");
  assert.equal(views.at(-1)?.selected, "new");
  await assert.rejects(
    openThread(t, { views, request: async () => "new" }, "garden"),
    assert.AssertionError,
  );
});

test("only a replacement chat can clear a workspace grant or change the thread status", () => {
  const chat = { ...chatState("ready"), workspaceTools: { enabled: true, revision: "1" } };
  const views: View[] = [{ selected: "a", chat }, { selected: "a" }];
  assert.deepEqual(latestChat({ views }, "a"), chat);
  views.push({ selected: "a", chat: chatState("idle") }, { selected: "b", chat });
  assert.deepEqual(latestChat({ views }, "a"), chatState("idle"));
});

test("tool setup uses the current grant when settings arrive after discovery", async (t) => {
  const chat = chatState("ready");
  const current = { enabled: false, revision: "current" };
  const options = [{ id: "model", name: "Model", value: "basic", choices: [], boolean: false }];
  const views: View[] = [
    { selected: "a", chat: { ...chat, workspaceTools: { enabled: false, revision: "old" } } },
  ];
  setImmediate(() =>
    views.push(
      { selected: "a", chat: { ...chat, workspaceTools: current, options } },
      { selected: "a" },
    ),
  );
  assert.deepEqual(await waitForWorkspaceTools(t, { views }, "a"), current);
});

test("a coalesced tool reply keeps the thread's ready state but cannot reuse an old answer", async (t) => {
  const answer = (position: number, id: string) => ({
    type: "agent" as const,
    time: 0,
    threadId: "a",
    position,
    text: JSON.stringify({ id }),
  });
  const views: View[] = [
    {
      selected: "a",
      chat: chatState("ready"),
      entries: { length: 2, changed: [[1, answer(1, "old")]] },
    },
  ];
  const agent = thread(
    {
      views,
      async requestRaw() {
        assert.fail("Expected a typed thread action");
      },
      async request(command) {
        assert.equal(command.type, "thread");
        assert.equal(command.threadId, "a");
        const { action } = command;
        assert.equal(action.type, "submit");
        views.push({
          selected: "a",
          entries: {
            length: 5,
            changed: [
              [2, answer(2, "unrelated wake")],
              [3, { type: "user", time: 0, threadId: "a", position: 3, text: action.text }],
              [4, answer(4, "new")],
            ],
          },
        });
        views.push({ selected: "b", chat: chatState("working") });
      },
    },
    "a",
  );
  assert.deepEqual(await agent.call(t, "tuki_attachment_prepare_upload"), { id: "new" });
});
