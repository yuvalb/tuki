import assert from "node:assert/strict";
import { test } from "node:test";
import type { Thread } from "../model/model";
import { sidebarThreads } from "./sidebarThreads.ts";

const first: Thread = {
  id: "a",
  workspace: "garden",
  title: "Planting",
  provider: "demo",
  updated: 1,
  draft: "",
};
const second = { ...first, id: "b", title: "Fencing" };
const threads = { a: first, b: second };

test("draft edits and echoes keep the sidebar order, including file positions", () => {
  const select = sidebarThreads();
  const saved: Thread = {
    ...first,
    usage: { inputTokens: 25 },
    labelIds: ["audit", "ci"],
    organization: { type: "snoozed", until: 100 },
    forkOrigin: { threadId: "origin", checkpoint: false },
  };
  const initial = select({ threads: { ...threads, a: saved } });
  for (const draft of ["a", "ab", ""]) {
    const a = { ...saved, draft, draftFiles: [{ id: "note", at: draft.length }] };
    assert.equal(select({ threads: { ...threads, a } }), initial);
    assert.equal(select({ threads: { ...threads, a: JSON.parse(JSON.stringify(a)) } }), initial);
  }
  const rescheduled = {
    ...threads,
    a: { ...saved, organization: { type: "snoozed", until: 200 } as const },
  };
  assert.equal(select({ threads: rescheduled }), rescheduled);
});

test("a draft cannot hide a changed project, order, row, badge or membership", () => {
  for (const change of [
    { workspace: "orchard" },
    { updated: 2 },
    { pinned: true },
    { labelIds: ["feedback"] },
    { title: "Seeds" },
    { parentId: second.id },
    { worktreeBranch: "feature" },
    { forkOrigin: { threadId: "origin", checkpoint: false } },
    { workflowStep: "review" },
    { scheduleStatus: "running" },
    { archived: true },
    { unread: true },
    { busy: true },
    { waiting: true },
    { turnFailed: true },
    { agentFailure: { kind: "other", text: "Retry" } },
    { quotaPause: { id: "one", scheduled: true } },
    { workflowRunId: "run" },
    { organization: { type: "settled" } },
  ] satisfies Partial<Thread>[]) {
    const select = sidebarThreads();
    select({ threads });
    const a = { ...first, draft: "water", ...change };
    const next = { ...threads, a };
    assert.equal(select({ threads: next }), next);
  }
  const select = sidebarThreads();
  for (const next of [threads, { b: second, a: first }, { b: second }, threads]) {
    assert.equal(select({ threads: next }), next);
  }
});
