import type { WorkspaceCommand, RepositoryTarget } from "@tuki/protocol";
import type {
  Account,
  AccountRequest,
  Connection,
  InstalledAgent,
  ProjectList,
  RegistryEntry,
} from "./session";
import type { BrowserBounds, BrowserShortcut } from "./browser";
import type { DetectedAgent } from "./agentRegistry";
import type {
  GitAction,
  TerminalCommand,
  TerminalEvent,
  WorkspacePage,
  WorkspaceQuery,
} from "./workspace";

export type { Reply } from "./replies";
import type { Reply } from "./replies";

declare global {
  interface Window {
    tuki: Platform;
  }
}

export type BackupReview = {
  id: string;
  name: string;
  created: number;
  projects: string[];
  threads: number;
  schedules: number;
  queued: number;
  entries: number;
};
export type DailyBackup = { enabled: boolean; directory: string; saved?: string; error?: string };
export type BackupWarning = {
  kind: "backup";
  reason: "preference" | "folder" | "export" | "review";
  message: string;
};
export type SpeechModel = "parakeet" | "base" | "small" | "large-v3-turbo-q5_0";
export type SpeechActivity =
  | { type: "level"; value: number }
  | { type: "preview"; text: string }
  | { type: "transcribing"; limit: boolean };
export type SpeechSettings = {
  needsSetup?: boolean;
  selected: SpeechModel | "windows";
  language: string;
  models: { id: SpeechModel; name: string; size: number; installed: boolean }[];
  download?: { id: SpeechModel; percent: number; installing?: boolean };
};
export type SpeechAction =
  | { type: "install" | "remove"; id: SpeechModel }
  | { type: "select"; id: SpeechSettings["selected"] }
  | { type: "language"; language: string }
  | { type: "cancel" }
  | { type: "unload" };
/** The socket closed after sending a request but before its reply arrived. */
export class ReplyLost extends Error {}

// UI availability only. The host independently authorizes every command.
export const workspaceCapabilities = {
  chooseNextModel: true,
  editDocument: true,
  editRepository: true,
  browseProject: true,
} as const;
export const localCapabilities = {
  ...workspaceCapabilities,
  manageHost: true,
  terminal: true,
  configureAgents: true,
  controlSessions: true,
  previewHtml: true,
  openLinks: true,
  shareAttachments: true,
  copyPromptLink: true,
  enterSecrets: true,
  dictation: true,
  editPhrases: true,
} as const;

export interface DesktopUpdate {
  current: string;
  version?: string;
  status:
    | "checking"
    | "current"
    | "available"
    | "downloading"
    | "ready"
    | "manual"
    | "failed"
    | "installing";
  automatic: boolean;
  supported: boolean;
  percent?: number;
  dismissed?: boolean;
}
export type UpdateAction =
  "check" | "download" | "dismiss" | "notes" | "restart" | "enable" | "disable";
export interface Platform {
  settingsDialog?: boolean;
  zoom?: { get(): number; set(percent: number): void };
  panelStorage?: "session" | "local";
  updates?: {
    watch(listener: (value: DesktopUpdate) => void): () => void;
    run(action: UpdateAction, version?: string): Promise<void>;
  };
  phone?: boolean;
  capabilities: Partial<typeof localCapabilities>;
  pairedHost?: { expires?: number; origin: string; forget: () => Promise<void> };
  board?: (
    threadId: string,
    action: import("@tuki/protocol").BoardAction,
  ) => Promise<import("@tuki/protocol").BoardView>;
  manageHosts?: (
    action: import("@tuki/protocol").HostAction,
  ) => Promise<import("@tuki/protocol").HostSettings>;
  webhookOrigin?: () => Promise<string>;
  managePhones?: (
    action: Exclude<import("@tuki/protocol").PhoneAction, { action: "forget" }>,
  ) => Promise<import("@tuki/protocol").PhoneSettings>;
  notifications?: {
    supported(): Promise<boolean>;
    badge?(count: number): void;
    show(
      id: string,
      kind: "attention" | import("@tuki/protocol").AlertKind,
      context?: string,
      silent?: boolean,
    ): Promise<void>;
    show(
      gate: import("../model/attention").WorkflowGate,
      kind: "workflow",
      context?: string,
      silent?: boolean,
    ): Promise<void>;
    onOpen(
      handler: (target: string | import("../model/attention").WorkflowGate) => void,
    ): () => void;
  };
  backups?: {
    onDailyError?(handler: (warning?: BackupWarning) => void): () => void;
    daily(enabled?: boolean): Promise<DailyBackup>;
    export(): Promise<string | undefined>;
    review(): Promise<BackupReview | undefined>;
    restore(id: string): Promise<string | undefined>;
    restored(): Promise<string | undefined>;
    open(profile: string): Promise<void>;
  };
  dictation?: {
    local: boolean;
    finish?(): void;
    settings?(action?: SpeechAction): Promise<SpeechSettings>;
    start(
      onActivity?: (activity: SpeechActivity) => void,
      words?: readonly string[],
    ): Promise<string>;
    cancel(): void;
  };
  promptOrigin(): Promise<string>;
  agents: {
    canInstall?: boolean;
    account(
      request: Connection,
      operation: AccountRequest,
    ): Promise<Account | Extract<import("@tuki/protocol").ServerMessage, { type: "question" }>>;
    list(): Promise<InstalledAgent[]>;
    detect?(): Promise<DetectedAgent[]>;
    useDetected?(agent: DetectedAgent): Promise<InstalledAgent[] | "cancelled">;
    catalog(): Promise<RegistryEntry[]>;
    install(
      id: string,
      version: string,
      revision?: string,
      previous?: string,
    ): Promise<InstalledAgent[] | "cancelled">;
    enable(id: string, enabled: boolean, revision: string): Promise<InstalledAgent[]>;
    uninstall(id: string, revision: string): Promise<InstalledAgent[]>;
    clean(): Promise<{ removed: number; retained: number }>;
    automatic?(installId: string, enabled?: boolean): Promise<boolean | null>;
  };
  browser: {
    setBindings?(bindings: import("./keys").Bindings): void;
    onWorkspaceShortcut?(
      callback: (action: import("./keys").CommandId, code: string, key: string) => void,
    ): () => void;
    endpoint(): Promise<string>;
    nativeKey?(): Promise<string>;
    layout?(id: string, bounds: BrowserBounds | null): Promise<void>;
    onShortcut?(callback: (action: BrowserShortcut) => void): () => void;
  };
  workspace: {
    git(root: string, action: GitAction, target?: RepositoryTarget): Promise<void>;
    query(root: string, query: WorkspaceQuery, target?: RepositoryTarget): Promise<WorkspacePage>;
    terminal(command: TerminalCommand): void;
    onTerminal(id: string, receive: (event: TerminalEvent) => void): () => void;
  };
  chooseFolder?(): Promise<string | undefined>;
  openExternal?(url: string): Promise<void>;
  projects(): Promise<ProjectList>;

  release(id: string): Promise<void>;
  // Browser downloads and share sheets cannot confirm a file was written.
  exportThread(content: string): Promise<import("./view").MarkdownSave | void>;
  localFiles?: {
    editors(): Promise<("VS Code" | "Cursor" | "Zed")[]>;
    revealLabel: string;
    open(input: {
      root: string;
      action: "VS Code" | "Cursor" | "Zed" | "reveal";
      path: string;
      line?: number;
    }): Promise<void>;
  };
  copyImage?(png: Uint8Array): Promise<void>;
  saveFile?(name: string, bytes: Uint8Array): Promise<void>;
  saveAttachment?(extension: "csv" | "pdf" | "txt", data: string): Promise<void>;
  visual(html: string): Promise<string>;
  releaseVisual(url: string): Promise<void>;
  remote: {
    start(): Promise<void>;
    resume?(): void;
    canReload?(): boolean;
    dismissRecovered?(copyId: string): void;
    setDraft(threadId: string, draft: string, files?: import("@tuki/protocol").DraftFile[]): void;
    syncDraft(threadId: string): Promise<void>;
    request<C extends WorkspaceCommand>(command: C): Promise<Reply<C>>;
  };
}
