import type { Thread } from "../model/model";

type Threads = Record<string, Thread>;

// Only order, grouping, row labels and badges belong here. A server echo
// decodes fresh objects even when all of their displayed values are unchanged.
const fields = [
  "id",
  "workspace",
  "parentId",
  "sideChat",
  "transient",
  "archived",
  "pinned",
  "updated",
  "agentUpdatedAt",
  "running",
  "hasLocalTurn",
  "title",
  "provider",
  "sessionId",
  "worktreeBranch",
  "unread",
  "wokeAt",
  "settledReason",
  "busy",
  "waiting",
  "turnFailed",
  "scheduleId",
  "scheduleStartedAt",
  "scheduleStatus",
  "workflowId",
  "workflowName",
  "workflowRunId",
  "workflowStartedAt",
  "workflowStep",
  "workflowAgent",
] as const satisfies readonly (keyof Thread)[];

function sameRow(a: Thread, b: Thread) {
  if (a === b) return true;
  if (!!a.agentFailure !== !!b.agentFailure || a.quotaPause?.scheduled !== b.quotaPause?.scheduled)
    return false;
  if (!!a.forkOrigin !== !!b.forkOrigin || a.organization?.type !== b.organization?.type)
    return false;
  if (
    a.organization?.type === "snoozed" &&
    b.organization?.type === "snoozed" &&
    a.organization.until !== b.organization.until
  )
    return false;
  if (
    a.labelIds?.length !== b.labelIds?.length ||
    a.labelIds?.some((id, index) => id !== b.labelIds?.[index])
  )
    return false;
  return fields.every((key) => a[key] === b[key]);
}

function sameList(previous: Threads, next: Threads) {
  const ids = Object.keys(previous);
  const keys = Object.keys(next);
  // Equal timestamps keep the order of the incoming snapshot.
  return (
    ids.length === keys.length &&
    ids.every((id, index) => id === keys[index] && sameRow(previous[id]!, next[id]!))
  );
}

// The sidebar doesn't display draft text or file positions. Row actions
// need the live thread, including the draft reviewed by Archive and Delete.
export function sidebarThreads() {
  let source: Threads;
  let list: Threads;
  return ({ threads }: { threads: Threads }) => {
    if (threads !== source) {
      if (!list || !sameList(source, threads)) list = threads;
      source = threads;
    }
    return list;
  };
}
