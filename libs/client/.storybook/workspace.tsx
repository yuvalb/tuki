import type { Decorator } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Search } from "lucide-react";
import type { ThreadAction } from "@tuki/protocol";
import { localCapabilities } from "../src/platform/platform";
import { Phone } from "../src/phone/PhoneView";
import { Chat } from "../src/app/WorkArea";
import { browser } from "../src/browser/client";
import { useCodingScores } from "../src/chat/codingScores";
import { useModelReleases } from "../src/chat/modelReleases";
import { useChats, type Conversation } from "../src/chat/store";
import type { Thread, Entry } from "../src/model/model";
import type { WorkspaceQuery, WorkspacePage } from "../src/platform/workspace";
import { forgetSketches } from "../src/whiteboard/sketches";
import "../src/phone/phone.css";

export const root = "D:/projects/trails";
export const thread: Thread = {
  id: "demo",
  title: "Review changes",
  provider: "codex",
  sessionId: "root",
  workspace: root,
  updated: Date.now(),
  draft: "",
  canFork: true,
  canList: true,
};
export function chartAttachment() {
  const chart = document.createElement("canvas");
  chart.width = 120;
  chart.height = 64;
  const context = chart.getContext("2d")!;
  context.fillStyle = "#edf1f8";
  context.fillRect(0, 0, chart.width, chart.height);
  context.fillStyle = "#4f497c";
  [18, 30, 24, 44].forEach((height, index) =>
    context.fillRect(12 + index * 26, 54 - height, 18, height),
  );
  return chart.toDataURL().split(",")[1]!;
}
export const entry = { threadId: thread.id, position: 1, time: thread.updated };
export const tool = {
  ...entry,
  type: "tool",
  id: "build",
  title: "Run tests",
  status: "completed",
  detail: "Terminal build-1\n20 passed\nsrc/app.ts:42",
  attachments: [{ mimeType: "text/plain", data: "b2s=" }],
} as const;
export const child: Extract<Entry, { type: "subagent" }> = {
  ...entry,
  type: "subagent",
  sessionId: "worker",
  parentId: "reviewer",
  title: "Tests",
  state: "Running",
  description: "Check the workspace",
  cancellable: true,
  transcript: "Inspecting tests",
  attachments: [{ mimeType: "text/plain", data: "b2s=" }],
};
export const chat: Conversation = {
  status: "ready",
  permissions: [],
  entries: [
    { ...entry, type: "user", text: "Review changes", messageId: "a" },
    { ...entry, position: 2, type: "agent", text: "Ready for review." },
  ],
  options: [
    {
      id: "model",
      value: "meadow",
      name: "Model",
      boolean: false,
      choices: [
        { id: "meadow", name: "GPT-7.2 Meadow", group: "Local" },
        { id: "fern", name: "Fern 2.1" },
      ],
    },
  ],
  commands: [{ name: "review", description: "Review changes", hint: "Skill" }],
  queue: [],
  images: [],
  paused: false,
  browserAccess: false,
  cursors: [
    {
      type: "cursor",
      anchor: "user:a",
      cursorId: "point",
      before: false,
      fork: true,
      rewind: true,
    },
  ],
  providers: '[{"providerId":"local","required":false,"supported":["openai"]}]',
  providersRevision: "initial",
  liveChildren: ["worker"],
};
export const listing: NonNullable<Conversation["listing"]> = {
  type: "sessions",
  requestId: "page",
  canArchive: true,
  canDelete: true,
  canInspect: true,
  canLoad: true,
  canResume: true,
  cursor: "next",
  sessions: [
    {
      sessionId: "saved",
      archived: false,
      title: "Saved thread",
      updatedAt: "2026-12-17",
      directories: ["D:/projects/shared"],
    },
  ],
};
export const changes: Extract<WorkspacePage, { type: "changes" }> = {
  type: "changes",
  branch: "feature/session",
  snapshot: "a".repeat(64),
  changes: [
    { revision: "staged", path: "src/app.ts", status: "M" },
    { revision: "working", path: "src/test.ts", status: "M", version: "test" },
  ],
};
export const noop = () => undefined;
export const unavailableAccount = {
  type: "account" as const,
  state: "status_unavailable",
  methods: [],
  terminals: [],
  canLogout: false,
  quota: [],
};
export const accountRequest = fn(
  async (..._args: unknown[]): Promise<Awaited<ReturnType<typeof window.tuki.agents.account>>> => ({
    type: "account",
    state: "signed_in / Work (active)",
    methods: [{ id: "login", name: "Sign in" }],
    terminals: [],
    canLogout: true,
    quota: ["Daily / 36% used"],
  }),
);
export const setDraft = fn();
export const request = fn(async (..._args: unknown[]): Promise<unknown> => undefined);
export const threadCommand = (action: ThreadAction) => ({
  type: "thread",
  threadId: "demo",
  action,
});
export const setup = {
  ...thread,
  setup: {
    instructions: "Review the tests first.",
    replace: false,
    directories: [],
    servers: '[{"name":"docs","type":"http","url":"https://example.org/mcp"}]',
    initial: '[{"configId":"model","value":"meadow"}]',
  },
};
export function setupWorkspace() {
  const previous = window.tuki;
  const old = useChats.getState();
  const releases = useModelReleases.getState();
  useModelReleases.setState({ refreshAfter: Infinity });
  const scores = useCodingScores.getState();
  useCodingScores.setState({ refreshAfter: Infinity });
  const { state, onShow, onChange, watch, find } = browser;
  browser.watch = () => noop;
  browser.find = fn(async () => undefined);
  browser.onChange = browser.onShow = () => noop;
  browser.state = { host: "desktop", activeId: null, tabs: [] };
  // A sketch outlives its story, and the menu says when one is saved.
  forgetSketches();
  request.mockClear();
  setDraft.mockClear();
  chooseFile.mockClear();
  findThread.mockClear();
  switchPage.mockClear();
  accountRequest.mockClear();
  Object.assign(window, {
    tuki: {
      capabilities: localCapabilities,
      remote: {
        request,
        setDraft,
        syncDraft: async () => {},
        start: async () => {},
      },
      release: async () => {},
      visual: async (html: string) => "data:text/html;charset=utf-8," + encodeURIComponent(html),
      releaseVisual: async () => {},
      agents: {
        account: accountRequest,
        catalog: async () => [
          {
            name: "OpenCode",
            id: "opencode",
            version: "1",
            description: "Coding agent",
            available: true,
          },
        ],
      },
      browser: {},
      workspace: {
        terminal: noop,
        onTerminal: () => noop,
        git: async () => {},
        query: async (_root: string, q: WorkspaceQuery): Promise<WorkspacePage> => {
          switch (q.type) {
            case "locate":
              return {
                type: "location",
                path: q.path,
                absolute: _root + "/" + q.path,
                directory: false,
              };
            case "part":
            case "archive":
              throw Error("No preview fixture for this file.");
            case "changes":
              return changes;
            case "diffVersion":
              return { type: "diffVersion", path: q.path, version: "b".repeat(64) };
            case "document":
              return { type: "document", path: q.path, text: "export const ready = true;" };
            case "paths":
              return { type: "paths", paths: ["src/app.ts", "src/test.ts"], truncated: false };
            case "files":
              return {
                type: "files",
                path: "",
                entries: [
                  { name: "src", directory: true },
                  { name: "README.md", directory: false },
                ],
              };
          }
        },
      },
    },
  });
  useChats.setState({
    projects: [root, "D:/projects/shared"],
    selected: thread.id,
    chats: { demo: chat },
    threads: { demo: thread },
  });
  return () => {
    Object.assign(window, { tuki: previous });
    Object.assign(browser, { state, onShow, onChange, watch, find });
    useModelReleases.setState(releases, true);
    useCodingScores.setState(scores, true);
    useChats.setState(old, true);
  };
}
export const workspaceFrame: Decorator = (Story) => (
  <div style={{ height: "100vh", minHeight: 360, overflow: "auto" }}>
    <Story />
  </div>
);
export const transcript: Decorator = (Story) => (
  <div className="transcript" style={{ fontSize: "var(--chat-size)" }}>
    <Story />
  </div>
);
export const findThread = fn();
export const chooseFile = fn();
export const switchPage = fn();
export const actions = [{ title: "Find in thread", icon: Search, run: findThread }];
export function CurrentConversation() {
  const current = useChats((state) => state.chats.demo);
  const target = useChats((state) => state.threads.demo);
  return <Chat onAgents={noop} thread={target!} chat={current!} onFile={noop} />;
}
export const fastOption = {
  id: "fast",
  name: "Fast responses",
  boolean: true,
  value: "false",
  choices: [
    { id: "false", name: "Off" },
    { id: "true", name: "On" },
  ],
};

export const notesFile = { id: "notes", name: "notes.txt", mimeType: "text/plain", data: "b2s=" };
export function PhoneConversation() {
  return (
    <div style={{ width: "min(100%, 320px)", margin: "auto" }}>
      <Phone origin="https://workshop.example" forget={async () => {}} />
    </div>
  );
}
export const workEntry: Extract<Entry, { type: "work" }> = {
  ...entry,
  type: "work",
  owner: "root",
  kind: "tool",
  id: "same",
  title: "Build",
  text: "Built",
  status: "in_progress",
  attachments: [],
  cancellable: true,
};
