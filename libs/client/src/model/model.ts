import type {
  FailureKind,
  Prompt,
  PromptImage,
  ServerMessage,
  SessionSetup,
  Usage,
} from "@tuki/protocol";
import type { Provider, Visual } from "../platform/session";

// Saved rows contain resolved fields, never the incoming wire patch.
type SavedMetadata = { metadata?: Record<string, unknown> };
type Saved<T> = T extends unknown ? Omit<T, "metadata"> & SavedMetadata : never;
type UsageSnapshot = Saved<Omit<Usage, "cleared" | "clearCumulative" | "cumulative">>;

export interface Thread extends SavedMetadata {
  labelIds?: string[];
  transient?: boolean;
  resumeId?: string | null;
  // The current reason this agent cannot answer. A retry replaces it.
  agentFailure?: { kind: FailureKind; text: string } | null;
  quotaPause?: {
    id: string;
    resetAt?: number | null;
    scheduled: boolean;
    blocked?: boolean;
    limited?: [string, string][];
    source?: import("@tuki/protocol").ConfigChoice | null;
    handoff?: boolean;
    rejectedPosition?: number | null;
  };
  githubFollowing?: string[];
  githubLinks?: import("@tuki/protocol").GithubLink[];
  id: string;
  workspace: string;
  provider: Provider;
  handoffPosition?: number;
  restoredThrough?: number;
  sessionId?: string;
  initialModel?: string | null;
  lastModel?: string | null;
  lastModelId?: string | null;
  agentUpdatedAt?: string;
  setup?: SessionSetup;
  setupRevision?: string;
  busy?: boolean;
  backgroundWork?: boolean;
  waiting?: boolean;
  turnFailed?: boolean;
  organizationRevision?: string;
  unreadRevision?: string;
  neverSettle?: boolean;
  settledReason?: string;
  completedTurn?: string;
  quietCompletion?: boolean;
  wokeAt?: number;
  organization?: import("@tuki/protocol").ThreadOrganization;
  parentId?: string;
  manualTaskId?: string;
  worktreeBranch?: string;
  forkOrigin?: { threadId: string; checkpoint: boolean; excerpt?: string | null };
  newWorktree?: boolean;
  checkingDefaults?: boolean;
  worktreeProposal?: import("@tuki/protocol").WorktreeProposal;
  sideChat?: boolean;
  answerRevision?: string;
  draftAttachmentIds?: string[];
  pendingSession?: Extract<
    import("@tuki/protocol").ClientMessage,
    { type: "fork" | "forkAt" | "import" }
  >;
  canFork?: boolean;
  canList?: boolean;
  canTitle?: boolean;
  customTitle?: boolean;
  promptPreview?: string;
  title: string;
  updated: number;
  archived?: boolean;
  pinned?: boolean;
  unread?: boolean;
  noHistory?: boolean;
  hasAttachments?: boolean;
  outboxRevision?: number;
  draft: string;
  draftGeneration?: number;
  draftRevision?: number;
  planRevision?: number;
  diffRevision?: number;
  lastShare?: import("@tuki/protocol").AttachmentShare | null;
  draftFiles?: import("@tuki/protocol").DraftFile[];
  running?: boolean;
  hasLocalTurn?: boolean;
  workflowRunId?: string;
  workflowId?: string;
  workflowName?: string;
  workflowStartedAt?: number;
  workflowStep?: string;
  workflowAgent?: number;
  scheduleId?: string;
  scheduleStartedAt?: number;
  scheduleStatus?: "running" | "completed" | "failed" | "interrupted" | "stopped";
  usage?: UsageSnapshot & { models?: { model: string; usage: UsageSnapshot }[] };
}

export interface UsageRecord extends UsageSnapshot {
  id: string;
  threadId: string;
  provider: Provider;
  workspace: string;
  time: number;
}
export type { Prompt };
type ChildMessage = Extract<ServerMessage, { type: "childMessage" }>;
type ChildTranscriptItem = SavedMetadata &
  Pick<ChildMessage, "text" | "attachments"> &
  (Pick<ChildMessage, "messageId" | "role"> | { messageId?: never; role?: never });
type Content =
  | ({
      type: "user";
      automated?: boolean;
      promptChanged?: boolean;
      taskId?: string;
      continuation?: boolean;
      wakeId?: string;
      delegationNotice?: "question" | "completion";
      wakeChildren?: string[];
      wakeHost?: string;
    } & Prompt)
  | ({
      type: "agent";
      suggestionsChanged?: boolean;
      startedSuggestions?: { line: number; threadId: string }[];
    } & Prompt)
  | { type: "delegation"; taskId?: string; childId: string; title: string }
  | ({ type: "thought" } & Prompt)
  | Extract<ServerMessage, { type: "activity" | "media" | "extension" }>
  | (Extract<ServerMessage, { type: "work" }> & { declinedPlan?: string; childPlan?: boolean })
  | (Extract<ServerMessage, { type: "subagent" }> & {
      messages?: ChildTranscriptItem[];
      // Transcripts saved before child messages had individual identities.
      transcript?: string;
      attachments?: PromptImage[];
    })
  | {
      type: "notice";
      text: string;
      taskParent?: string;
      linkedTask?: boolean;
      remoteThread?: { host: string; threadId: string };
      resumeId?: string;
      newThread?: boolean;
      steered?: boolean;
    }
  | { type: "handoff"; from: Provider; to: Provider }
  | ({ type: "visual" } & Visual)
  | Extract<ServerMessage, { type: "tool" | "plan" }>;
export type Entry = Saved<Content> & {
  turnBoundary?: boolean;
  turnChanges?: import("@tuki/protocol").TurnSummary;
  editResult?: import("@tuki/protocol").EditResult;
  messageId?: string;
  planVersion?: string;
  threadId: string;
  position: number;
  time: number;
  timeUnknown?: boolean;
};

// Restored history has a notice kind but no live delivery receipt.
export function delegationNotice(entry: Entry) {
  if (entry.type !== "user") return;
  if (entry.wakeId) return entry.wakeId.startsWith("question:") ? "question" : "completion";
  return entry.delegationNotice;
}

export function hasDraft(thread: Thread) {
  return !!(thread.draft.trim() || thread.hasAttachments || thread.draftFiles?.length);
}

export function hasWork(thread: Thread) {
  return (
    !thread.noHistory || !!thread.forkOrigin || thread.busy || thread.waiting || hasDraft(thread)
  );
}

export function threadUpdated(thread: Thread) {
  const time = Date.parse(thread.agentUpdatedAt ?? "");
  if (!Number.isFinite(time)) return thread.updated;
  // Imports have a local creation date before any turn has run here.
  return thread.running || thread.hasLocalTurn ? Math.max(time, thread.updated) : time;
}
