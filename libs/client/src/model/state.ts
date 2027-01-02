import type { ServerMessage, ConfigOption, SlashCommand, Usage, PromptImage } from "@tuki/protocol";
import type { Entry, Prompt, Thread } from "./model";
type Permission = Extract<ServerMessage, { type: "permission" | "question" }>;
type Cursor = Extract<ServerMessage, { type: "cursor" }>;
export function anchorFor(entry: Entry, sessionId: string | undefined) {
  if (
    entry.type === "tool" ||
    (entry.type === "work" && entry.kind === "tool" && entry.owner === sessionId)
  )
    return "tool:" + entry.id;
  if (entry.type === "activity" && entry.owner == null) return entry.id;
  if (
    (entry.type === "user" || entry.type === "agent" || entry.type === "thought") &&
    entry.messageId != null
  )
    return entry.type + ":" + entry.messageId;
  return undefined;
}
export interface Conversation {
  activity?: import("@tuki/protocol").LiveJob[];
  delegatedTasks?: import("@tuki/protocol").DelegatedTaskSummary[];
  agentMessageRequest?: import("@tuki/protocol").AgentMessageRequest;
  githubRequest?: import("@tuki/protocol").GithubRequest;
  workspaceTools?: import("@tuki/protocol").WorkspaceTools;
  pendingWorkspaceTools?: import("@tuki/protocol").WorkspaceTools;
  secretRequest?: import("@tuki/protocol").SecretRequest;
  steeringTurn?: string;
  steerableQueue?: string[];
  steeringReview?: { id: string; ticket: string; pending: boolean };
  canHandoff?: boolean;
  resumeHistoryRecipient?: string;
  preparing?: boolean;
  importing?: boolean;
  startingAt?: number | null;
  streamingFrom?: number;
  cursors?: Cursor[];
  checkpointRevision?: string;
  toolRevision?: number;
  entries: Entry[];
  commandGroups?: import("./transcript").CommandGroups;
  /** Number of earlier entries still on the host for this viewer. */
  historyStart?: number;
  /** A search window with newer rows still on the host. */
  historyLater?: boolean;
  permissions: Permission[];
  options: ConfigOption[];
  approvalRevision?: string;
  applyingModel?: boolean;
  pendingModel?: string;
  modelError?: string;
  defaultError?: string;
  defaultRevision?: string;
  pendingMode?: string;
  commands: SlashCommand[];
  contextRevision?: string;
  nextModel?: import("@tuki/protocol").NextModel;
  queueRevision?: string;
  queue: (Prompt & {
    id: string;
    revision?: string;
    delegated?: boolean;
    nextModel?: import("@tuki/protocol").NextModel;
  })[];
  stash?: import("@tuki/protocol").StashedPrompt[];
  paused: boolean;
  uncertainPrompt?: string | null;
  interruptedTask?: { taskId: string; message: string };
  images: (PromptImage & { id: string })[];
  status: import("@tuki/protocol").ThreadStatus;
  browserAccess: boolean;
  turnUsage?: Usage;
  suggestedDraftId?: string;
  suggestions?: { id: string; text: string; attachments: number }[];
  suggestionFailed?: boolean | null;
  providers?: string;
  providersRevision?: string | null;
  liveChildren?: string[];
  liveWork?: [string, string, string][];
  workState?: Extract<ServerMessage, { type: "workState" }>;
  accountState?: string;
  quota?: string[];
  details?: Extract<ServerMessage, { type: "sessionDetails" }>;
  listing?: Extract<ServerMessage, { type: "sessions" }> & { requestId: string };
}
export type RecoveredDraft = { id: string; threadId?: string; text: string };

export interface SideChatNotice {
  pending?: symbol;
  created?: string;
  error?: string;
  unconfirmed?: boolean;
}

export interface TurnAnnouncement {
  text: string;
  status?: string;
  outcome?: import("@tuki/protocol").AlertKind;
}

export interface State {
  threadUndo?: { id: string; threadId: string; title: string; message: string };
  announcements?: Record<string, TurnAnnouncement>;
  hosts?: import("./linkedHosts").HostDirectory;
  disconnected?: boolean;
  loadingHistory?: ReadonlySet<string>;
  supportsVisibility?: boolean;
  hostWarning?: import("../platform/view").HostWarning & { acknowledged?: boolean };
  backupWarning?: import("../platform/platform").BackupWarning & { acknowledged?: boolean };
  expiredDrafts?: { id: string; title: string; draft: string }[];
  openWorkflow?: import("./attention").WorkflowGate;
  workflows: import("@tuki/protocol").Workflow[];
  schedules: import("@tuki/protocol").ScheduledTask[];
  pendingBoards?: import("@tuki/protocol").PendingBoard[];
  /** The thread whose whiteboard access a request asked to open. */
  openBoard?: string;
  projects: string[];
  jobs?: import("@tuki/protocol").ManagedJob[];
  resourceRevision?: string;
  gitRevisions?: Partial<Record<string, string>>;
  taskGraphRevision?: string;
  managedProjects?: string;
  projectSnoozes?: Record<string, import("@tuki/protocol").ProjectSnooze>;
  projectFolders?: import("@tuki/protocol").ProjectFolder[];
  automatedWorktrees?: string[];
  unavailableFolders?: ReadonlySet<string>;
  threads: Record<string, Thread>;
  recoveredDrafts?: RecoveredDraft[];
  hiddenThreadIds?: ReadonlySet<string>;
  chats: Record<string, Conversation>;
  selected: string;
  error?: string;
  errorSource?: { type: "folder" } | { type: "answer"; parentId: string; childId: string };
  sideChatNotices?: ReadonlyMap<string, SideChatNotice>;
  exportErrors?: ReadonlyMap<string, symbol>;
}

export const busy = (c: Conversation) => !!c.applyingModel || !["idle", "ready"].includes(c.status);
export const preparing = (c: Conversation) =>
  !!c.preparing && !c.queue.length && !c.permissions.length;
export function startingFirstSend(chat: Conversation) {
  return (
    chat.status === "starting" &&
    !chat.entries.length &&
    !chat.paused &&
    !chat.uncertainPrompt &&
    chat.queue.length === 1 &&
    !chat.queue[0]?.delegated
  );
}

export function progressText(chat: Conversation) {
  const { status, workState } = chat;
  const request = chat.permissions?.[0];
  if (request?.type === "permission") return "Waiting for approval";
  if (request?.type === "question") return "Waiting for your answer";
  if (chat.githubRequest || chat.agentMessageRequest) return "Waiting for approval";
  if (chat.secretRequest) return "Waiting for your answer";
  if (chat.importing) return "Importing conversation…";
  if (chat.applyingModel) return "Applying model…";
  if (workState?.state === "requires_action") return "Agent needs your attention";
  if (workState?.state === "unknown") return "Waiting for the agent to report its status";
  if (status === "working") return "Thinking…";
  if (status === "stopping") return "Stopping…";
  if (status === "rewinding") return "Rewinding…";
}
