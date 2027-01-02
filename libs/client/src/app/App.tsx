import { withReference } from "../workspace/FileActions";
import { badgeKey, preferenceChange, readOption } from "../preferences/notificationOptions";
import { OpenSettings } from "../preferences/SettingsLink";
import { recoverable } from "../host/recovery";
import { WorkspaceAccess, useWorkspaceAlerts } from "./WorkspaceAlerts";
import { renewal } from "../phone/Expiry";
import {
  Suspense,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { preparing } from "../model/state";
import {
  ArrowLeft,
  Ellipsis,
  Files,
  FolderPlus,
  GitFork,
  Globe,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Pencil,
  Plus,
  Search,
  ShieldQuestion,
  Settings2,
  X,
} from "lucide-react";
import * as Dialog from "../Dialog";
import { disconnectWarning, useDisconnect } from "../phone/useDisconnect";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { FilePicker } from "../FilePicker";
import { AddressCleanup } from "../browser/useBrowserNavigation";
import { isPage, pageKey } from "./panelLayout";
import { browser, type BrowserSession } from "../browser/client";
import { restoreFiles } from "../workspace/fileTabs";
import { WorkspacePanel } from "../workspace";
import { AgentMessageApproval } from "../workspace/AgentMessageApproval";
import { GithubApproval } from "../workspace/GithubApproval";
import { PreferencesPage, usePreferences } from "../preferences";
import { useAppearance } from "../preferences/appearance";
import { phraseSlot, pressPhrase } from "../chat/phraseKeys";
import { Breadcrumbs, useNavigation } from "./Navigation";
import { useProjectDialogs, useSessionDialog } from "./dialogs";
import { useWorkspaceShortcuts } from "./shortcuts";
import { previousThreadKey } from "../platform/keys";
import { useThreadVisits } from "./useThreadVisits";
import { useButtonTooltips } from "./useButtonTooltips";
import { usePreloadModels } from "../chat/modelPreviews";
import { useAgents } from "../agents/agents";
import { ThreadAccount } from "../agents/ThreadAccount";
import { preview } from "../chat/MessageActions";
import { basename } from "../chat/history";
import { primaryRoot, useFolder } from "../chat/state";
import { FolderDialog } from "../projects/FolderDialog";
import { ProjectDialog } from "../projects/ProjectDialog";
import { busy, useChats, useChatActions } from "../chat/store";
import {
  Sidebar,
  startActions,
  organizationActions,
  organizationHint,
  renderActions,
  type ThreadStart,
} from "./Sidebar";
import { actionList, workspaceCommands } from "./commands";
import { useAttentionCount } from "./AttentionList";
import { nextWaiting } from "../model/attention";
import { Palette } from "./Palette";
import { SessionDialogs } from "./SessionDialogs";
import { ThreadUndo, ThreadDialog, type Selection } from "./ThreadDialog";
import { IconButton } from "./IconButton";
import {
  type Side,
  toolIcons,
  PanelTabs,
  SideMenu,
  SideChatFeedback,
  SideChatActions,
  ThreadDetails,
  useSidePanel,
} from "./SidePanel";
import { Timeline, type TranscriptJump } from "../chat/Timeline";
import { Chat, Terminals } from "./WorkArea";
import { focusPrompt, preserveNewFocus, sideInputId, visibleComposerButton } from "./focusPrompt";
import { pressDictation } from "../chat/dictationKey";
import { Worktrees } from "../projects/Worktrees";
import { ProjectActions, type ActionTab } from "../projects/ProjectActions";
import { ContextsPanel } from "../contexts/ContextsPanel";
import { RemoteThread } from "../host/RemoteThread";
import { HostSwitcher, HostPicker } from "../host/HostSwitcher";
import { requestThread, useHost } from "../host/host";

const Home = recoverable(async () => ({ default: (await import("./Home")).Home }));
const ProjectActivity = recoverable(async () => ({
  default: (await import("./ProjectActivity")).ProjectActivity,
}));
const BrowserPanel = recoverable(async () => ({
  default: (await import("../browser/BrowserPanel")).BrowserPanel,
}));
const Workflows = recoverable(async () => ({
  default: (await import("../automation/workflows/Workflows")).Workflows,
}));
const Schedules = recoverable(async () => ({
  default: (await import("../automation/schedules/Schedules")).Schedules,
}));

function subscribeLayout(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}

function layoutSize() {
  return window.innerWidth <= 680 ? "compact" : window.innerWidth < 1100 ? "narrow" : "wide";
}

function PanelTarget({
  panel,
  dock,
}: {
  panel: ReturnType<typeof useSidePanel>;
  dock: "right" | "bottom";
}) {
  const [over, setOver] = useState(false);
  const id = panel.moving;
  if (!id || panel.panes[dock].active || panel.panes[dock].tabs.includes(id)) return null;
  return (
    <div
      className={"panel-target " + dock}
      data-over={over}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        panel.move(id, dock);
      }}
    >
      {dock === "right" ? "Move to right" : "Move to bottom"}
    </div>
  );
}

function BrowserStartup() {
  const status = useSyncExternalStore(browser.onStartup, browser.startup);
  return status ? (
    <div className="progress-label" role="status">
      {status}
    </div>
  ) : null;
}

function SidebarToggle({ visible, toggle }: { visible: boolean; toggle: () => void }) {
  const count = useAttentionCount(!visible);
  const Icon = toolIcons.sidebar;
  return (
    <button
      className="icon thread-count"
      data-quick-tooltip=""
      aria-label="Toggle sidebar"
      aria-description={!visible && count ? count + " need attention" : undefined}
      onClick={toggle}
    >
      <Icon />
      {!visible && count > 0 && <b>{count}</b>}
    </button>
  );
}

export function App() {
  // The portal stays mounted on the signed-in host even when its pane is detached.
  const [terminalHost] = useState(() => document.createElement("div"));
  const [panel, setPanel] = useState<ShellPanel>();
  const home = useHost();
  const { pairedHost, notifications } = home.platform;
  useEffect(() => {
    const badge = notifications?.badge;
    if (!badge) return;
    let previous = -1;
    function update() {
      const state = home.chats.getState();
      const count =
        state.disconnected || readOption(badgeKey) === "false"
          ? 0
          : Object.values(state.threads).filter((t) => t.waiting && !t.archived && !t.transient)
              .length;
      if (count !== previous) badge?.(count);
      previous = count;
    }
    update();
    const stop = home.chats.subscribe((next, old) => {
      if (next.threads !== old.threads || next.disconnected !== old.disconnected) update();
    });
    window.addEventListener(preferenceChange, update);
    window.addEventListener("storage", update);
    return () => {
      stop();
      window.removeEventListener(preferenceChange, update);
      window.removeEventListener("storage", update);
      badge(0);
    };
  }, [home, notifications]);
  const workspace = (
    <HostSwitcher sidePanels>
      <WorkspaceAccess>
        <ConnectedWorkspace terminalHost={terminalHost} showTerminal={setPanel} />
      </WorkspaceAccess>
    </HostSwitcher>
  );
  return (
    <>
      {pairedHost ? (
        <DisconnectWorkspace {...pairedHost}>{workspace}</DisconnectWorkspace>
      ) : (
        workspace
      )}
      <Terminals
        host={terminalHost}
        workspace={panel?.workspace ?? ""}
        terminal={!!panel}
        action={panel?.action}
        toggleTerminal={() => panel?.close()}
      />
    </>
  );
}

function focusDisconnectStatus(element: HTMLParagraphElement | null) {
  element?.focus();
}

// The sidebar can disappear during a resize. Keep the request and dialog with the device.
function DisconnectWorkspace({
  children,
  origin,
  forget,
  expires,
}: {
  children: ReactNode;
  expires?: number;
  origin: string;
  forget: () => Promise<void>;
}) {
  const disconnect = useDisconnect(forget);
  return (
    <Dialog.Root onOpenChange={disconnect.reset}>
      {children}
      <Dialog.Surface
        className="dialog disconnect-dialog"
        onKeyDown={Dialog.containKeys}
        onEscapeKeyDown={(e) => disconnect.pending && e.preventDefault()}
        onInteractOutside={(e) => disconnect.pending && e.preventDefault()}
      >
        <Dialog.Title>Disconnect this device?</Dialog.Title>
        <Dialog.Description>
          {disconnectWarning} You’ll need a new pairing link to reconnect to {origin}.
          {expires &&
            " Browser access expires " + new Date(expires).toLocaleString() + ". " + renewal}
        </Dialog.Description>
        {(disconnect.pending || disconnect.error) && (
          <p
            key={disconnect.pending ? "pending" : "failed"}
            role={disconnect.pending ? "status" : "alert"}
            tabIndex={disconnect.pending ? 0 : -1}
            ref={focusDisconnectStatus}
          >
            {disconnect.error ?? "Waiting for your computer to confirm."}
          </p>
        )}
        <div className="row">
          <Dialog.Close className="soft-btn" disabled={disconnect.pending}>
            Cancel
          </Dialog.Close>
          <button
            className="primary-btn"
            disabled={disconnect.pending}
            onClick={disconnect.confirm}
          >
            {disconnect.label}
          </button>
        </div>
      </Dialog.Surface>
    </Dialog.Root>
  );
}

type ShellPanel = { workspace: string; action?: ActionTab; close: () => void };

function ConnectedWorkspace({
  terminalHost,
  showTerminal,
}: {
  terminalHost: HTMLElement;
  showTerminal: (panel?: ShellPanel) => void;
}) {
  const host = useHost();
  const {
    addProject,
    chooseProject,
    dismissExportError,
    attachImages,
    continueThread,
    disconnect,
    forkThread,
    listSessions,
    newActiveThread,
    onNavigate,
    returnToParent,
    selectMessage,
    selectThread,
    saveMarkdown,
    setDraft,
    stop,
    subthread,
    withHistory,
  } = useChatActions();
  const { manageHost, terminal: canOpenTerminal } = host.platform.capabilities;
  const selected = useChats((s) => s.selected);
  const exportError = useChats((s) => s.exportErrors?.has(selected));
  const disconnected = useChats((s) => s.disconnected);
  const thread = useChats((s) => s.threads[selected]);
  const chat = useChats((s) => s.chats[selected]);
  const parent = useChats((s) => s.threads[thread?.parentId ?? ""]);
  useAppearance();
  useButtonTooltips();
  usePreloadModels(thread?.id, thread?.workspace);
  const folder = useFolder(thread?.workspace);
  const scratch = folder?.kind === "scratch";
  const primary = useChats((s) => primaryRoot(s.projectFolders, thread?.workspace ?? ""));
  const projectTitle = usePreferences((s) => s.projectTitles[primary]) ?? folder?.name;
  const agents = useAgents((state) => state.all).filter((a) => a.enabled);
  const [settingsProject, setSettingsProject] = useState<string>();
  const navigation = useNavigation(selected, !!manageHost);
  const { page, setPage, view, heading, showProjects, setShowProjects, showChat, navigate } =
    navigation;
  const openProjectSettings = useCallback(
    (id: string) => {
      setSettingsProject(id);
      navigate("projects");
    },
    [navigate],
  );
  const { error, errorStrip } = useWorkspaceAlerts();
  const size = useSyncExternalStore(subscribeLayout, layoutSize);
  const compact = size === "compact";
  const pageKeys = useRef<React.KeyboardEventHandler>(null);
  const panel = useSidePanel(selected, compact && !!host.id, compact);
  const { open: setSide, watching, other } = panel;
  const side = view ? undefined : panel.active;
  const right = view ? undefined : panel.panes.right.active;
  const bottom = view ? undefined : panel.panes.bottom.active;
  const hasTool = (id: Side) =>
    id === "browser" ? isPage(right) || isPage(bottom) : right === id || bottom === id;
  const [turnRequest, setTurnRequest] = useState<{ thread: string; id: string; key: number }>();
  if (turnRequest && (!hasTool("changes") || turnRequest.thread !== selected))
    setTurnRequest(undefined);
  useEffect(
    () => (manageHost ? browser.onShow((id) => setSide(pageKey(id))) : undefined),
    [manageHost, setSide],
  );
  const hasBrowser = panel.tabs.some(isPage);
  const browserSession = useMemo<BrowserSession>(
    () => ({}),
    [host, selected, thread?.provider, thread?.handoffPosition, hasBrowser],
  );
  useLayoutEffect(() => {
    if (!hasBrowser) return;
    browser.session = browserSession;
    return () => {
      browser.session = undefined;
    };
  }, [browserSession, hasBrowser]);
  const reviewRoot =
    hasTool("browser") && panel.tabs.includes("files") ? thread?.workspace : undefined;
  const previewFile = useMemo(() => {
    if (!reviewRoot) return;
    const saved = restoreFiles(host, reviewRoot);
    if (saved?.active && /\.html?$/i.test(saved.active)) return saved.active;
    return saved?.tabs.findLast((file) => /\.html?$/i.test(file.path))?.path;
  }, [host, reviewRoot]);
  function returnToChat() {
    // A panel saved at full width can cover the conversation when Home closes.
    if (view?.id === "home" && compact && panel.active) setSide(undefined);
    showChat();
  }
  const sidebarLabel = side ? "Close thread sidebar" : "Open thread sidebar";
  const sideError = useChats(
    (s) =>
      compact &&
      s.errorSource?.type === "answer" &&
      s.errorSource.parentId === selected &&
      s.errorSource.childId === side,
  );
  const otherChat = useChats((s) => (other ? s.chats[other] : undefined));
  const sideChat = useChats((s) => (watching ? s.chats[watching] : undefined));
  const [attachTo, setAttachTo] = useState<string>();
  const [fileRequest, setFileRequest] = useState<{
    root: string;
    path: string;
    key: number;
    chooseHtml: boolean;
  }>();
  // A link is only an initial selection. Reopening Files must restore the last active tab.
  if (fileRequest && (!hasTool("files") || fileRequest.root !== thread?.workspace))
    setFileRequest(undefined);
  const [jump, setJump] = useState<TranscriptJump>();
  const clearJump = useCallback(() => setJump(undefined), []);
  const session = useSessionDialog(thread);
  const { setDialog } = session;
  const {
    projectDialog,
    setProjectDialog,
    worktrees,
    setWorktrees,
    projectActions,
    setProjectActions,
    setSetupFor,
  } = useProjectDialogs(thread);
  const [actionTab, setActionTab] = useState<ActionTab>();

  const [finding, setFinding] = useState<string>();
  const [start, setStart] = useState<ThreadStart>();
  const startFromMenu = useCallback(
    (next: ThreadStart) => {
      showChat();
      // Even the highlighted row can be stale after creating a conversation.
      void selectThread(next.thread.id, () => setStart(next));
    },
    [selectThread, showChat],
  );
  useEffect(() => {
    if (!start) return;
    setStart(undefined);
    const chosen = start.thread;
    if (
      !thread ||
      thread.id !== chosen.id ||
      thread.workspace !== chosen.workspace ||
      thread.handoffPosition !== chosen.handoffPosition ||
      thread.provider !== chosen.provider ||
      thread.archived
    )
      return;
    switch (start.action) {
      case "worktrees":
        setWorktrees(true);
        break;
      case "side":
        void panel.create();
        break;
      case "fork":
        forkThread(chosen);
        break;
      case "continue":
        continueThread(chosen, start.provider);
        break;
    }
  }, [start, thread, setWorktrees, panel.create, forkThread, continueThread]);
  const [folded, setFolded] = useState<string[]>([]);
  const folds = useMemo(() => [folded, setFolded] as const, [folded]);
  const [sidebar, setSidebar] = useState(true);
  const openBeside = useCallback(
    (id: string) => {
      showChat();
      setSide(id);
    },
    [showChat, setSide],
  );
  const terminal = hasTool("terminal");
  useLayoutEffect(() => {
    if (host.id || !canOpenTerminal || !terminal || !thread) return;
    showTerminal({
      workspace: thread.workspace,
      action: actionTab,
      close: () => {
        focusPrompt();
        panel.hide("terminal");
      },
    });
    return () => showTerminal();
  }, [host, canOpenTerminal, terminal, thread?.workspace, actionTab, panel.hide, showTerminal]);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [palette, setPalette] = useState<"commands" | "open" | "attach">();
  const [inlineTarget, setInlineTarget] = useState<HTMLElement | null>(null);
  const searchCaller = useRef<HTMLElement | null>(null);
  const openSidebarSearch = useCallback((button: HTMLButtonElement) => {
    searchCaller.current = button;
    setInlineTarget(button.closest("aside"));
  }, []);
  const showCommands = () => {
    if (!inlineTarget)
      searchCaller.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPalette("commands");
  };
  const [selection, setSelection] = useState<Selection>();
  const [remoteThread, setRemoteThread] = useState<string>();
  const execution = useChats(
    (s) => s.hosts?.execution && [...s.hosts.linked.values()].some((row) => row.control),
  );
  const canCreate = !!thread && !thread.archived && !thread.sideChat;
  const canDispatch = manageHost && canCreate && !host.id && !scratch && folder?.id && execution;
  const jumpToEntry = useCallback(
    (target: TranscriptJump) => {
      setFinding(undefined);
      setJump(target);
      if (compact) setSide(undefined, target.threadId);
    },
    [compact, setSide],
  );
  // A linked alert can point to the current thread. No selection change
  // will arrive to uncover the conversation behind a compact panel.
  useEffect(() => {
    if (!host.id || !compact) return;
    return onNavigate((id) => {
      if (!id) return;
      showChat();
      setSide(undefined, id);
    });
  }, [host, compact, onNavigate, showChat, setSide]);
  const narrow = size !== "wide";
  const showSidebar = compact ? showProjects && !side : sidebar && !(side && narrow);
  const layout = useDefaultLayout({
    id: "desk",
    panelIds: [...(showSidebar ? ["navigation"] : []), "center", ...(right ? ["tools"] : [])],
    onlySaveAfterUserInteractions: true,
  });
  const column = useDefaultLayout({
    id: "chat-column",
    panelIds: ["conversation", ...(bottom ? ["bottom-tools"] : [])],
    onlySaveAfterUserInteractions: true,
  });
  useEffect(() => {
    setFinding(undefined);
  }, [selected, watching, other, disconnected]);
  useEffect(() => setRemoteThread(undefined), [selected, disconnected, canDispatch]);
  useEffect(() => {
    setInlineTarget(null);
    setShowProjects(false);
  }, [selected, thread?.workspace, setShowProjects]);
  function find(id = selected) {
    withHistory(id, () => {
      setFinding(id);
      document.querySelector<HTMLInputElement>(".thread-find input")?.select();
    });
  }
  const closeSearch = useCallback(() => {
    setFinding(undefined);
    focusPrompt(finding === selected ? undefined : finding);
  }, [finding, selected]);
  const onFile = useCallback(
    (file?: string, owner?: string, chooseHtml = true) => {
      if (!file) {
        setAttachTo(owner);
        setPalette("attach");
        return;
      }
      const root = thread?.workspace;
      if (!root) return;
      setSide("files");
      setFileRequest((prev) => ({ root, path: file, chooseHtml, key: (prev?.key ?? 0) + 1 }));
    },
    [setSide, thread?.workspace],
  );
  const onSideFile = useCallback(
    (file?: string) => onFile(file, watching ?? undefined),
    [onFile, watching],
  );
  const onOtherFile = useCallback((file?: string) => onFile(file, other), [onFile, other]);
  const openProject = useCallback(() => {
    const choose = host.platform.chooseFolder;
    if (!choose) return setProjectDialog("open");
    void chooseProject(choose);
  }, [host, chooseProject, setProjectDialog]);
  const createProject = useCallback(() => setProjectDialog({}), []);
  const closeProjects = useCallback(() => setShowProjects(false), []);
  const toggleTerminal = () => {
    if (terminal) focusPrompt();
    toggle("terminal");
  };
  const toggleSidebar = () => {
    if (compact) {
      setSide(undefined);
      setShowProjects(!showProjects);
    } else if (side && narrow) {
      setSide(undefined);
      setSidebar(true);
    } else setSidebar(!sidebar);
  };
  const toggle = (which: Side) => {
    if (which === "browser" && panel.visiblePage) panel.hide(panel.visiblePage);
    else if (panel.visibleTabs.includes(which)) panel.hide(which);
    else setSide(which);
  };
  const openTab = () => void browser.open().catch(host.report);
  useEffect(() => {
    if (!showSidebar || page || (palette && palette !== "commands")) setInlineTarget(null);
  }, [showSidebar, page, palette]);
  const mainVisible = !page && !view && !panel.only && !(compact && showSidebar);
  const visits = useThreadVisits(
    mainVisible,
    (id) => {
      showChat();
      if (compact) setSide(undefined, id);
    },
    !page && !view && side && sideChat ? watching : null,
    !page && !view && otherChat ? other : undefined,
  );
  const nextRequest = () => {
    const state = host.chats.getState();
    const next = nextWaiting(state.threads, state.selected);
    if (!next) {
      host.report("No other threads need your attention.");
      return;
    }
    showChat();
    setShowProjects(false);
    void selectThread(next.id);
  };
  const { markMain, markSide, bindings } = useWorkspaceShortcuts(
    !!(selection || remoteThread || projectDialog || palette || worktrees || projectActions),
    (action, lastChat, code, event) => {
      const target = event?.target instanceof Element ? event.target : undefined;
      const escape = event?.key === "Escape";
      const phrase = event && phraseSlot(event);
      const pane = target?.closest<HTMLElement>(".side-view");
      const id =
        target === document.body
          ? [watching, other].find((id) => id && sideInputId(id) === lastChat)
          : pane?.dataset.active;
      const inSide = !!id && (id === watching || id === other);
      const focused = inSide ? (id === watching ? sideChat : otherChat) : chat;
      const owner = inSide ? id : selected;
      if (manageHost && action === "shortcuts") navigate("shortcuts");
      else if (manageHost && action === "settings") navigate("settings");
      else if (manageHost && action === "usage") navigate("usage");
      else if (action === "search" && page !== "usage" && !document.querySelector("dialog[open]"))
        showCommands();
      else if (page) return;
      else if (escape && compact && showProjects) setShowProjects(false);
      else if (action === "sidebar") toggleSidebar();
      else if (action === "newThread") newActiveThread();
      else if (view && escape) returnToChat();
      else if (view) return;
      else if (
        action === "find" &&
        focused?.entries.length &&
        owner &&
        (code !== "KeyF" || !target?.closest(".tuki-browser,.ws-panel"))
      )
        find(owner);
      else if (escape && finding) closeSearch();
      else if (escape && panel.maximized) panel.maximize();
      else if (
        escape &&
        (pane?.dataset.active === "details" || pane?.dataset.active === "timeline")
      )
        panel.dismiss(pane.dataset.dock === "bottom" ? "bottom" : "right");
      else if (action === "nextWaiting") nextRequest();
      else if (action === "focusApproval") {
        if (document.querySelector('[role="dialog"][data-state="open"], dialog[open]')) return;
        const composer = document.getElementById(lastChat)?.closest(".composer-area");
        const card = composer?.querySelector<HTMLElement>("[data-approval-focus]");
        if (!card?.checkVisibility() || card.closest("[inert], [aria-hidden=true]")) return;
        card.focus();
      } else if (action?.startsWith("thread")) {
        const rows = document.querySelectorAll<HTMLButtonElement>(
          ".sidebar .thread-line > .thread-name:not([inert] *)",
        );
        const row = rows[Number(action.slice(6)) - 1];
        if (!row?.checkVisibility()) return;
        row.click();
      } else if (action === "effort" || action === "approvals") {
        const picker = visibleComposerButton(lastChat, "[data-model-trigger]");
        if (!picker || picker.disabled) return;
        picker.dispatchEvent(new CustomEvent("tuki:choose-option", { detail: action }));
      } else if (action === "open") setPalette("open");
      else if (action === "sideChat" && canCreate) void panel.create();
      else if (manageHost && action === "tab") openTab();
      else if (manageHost && action === "project") openProject();
      else if (canOpenTerminal && action === "terminal") toggleTerminal();
      else if (action === "files") toggle("files");
      else if (!scratch && action === "changes") toggle("changes");
      else if (manageHost && action === "browser") toggle("browser");
      else if (phrase) return pressPhrase(lastChat, phrase);
      else if (action === "focus") focusPrompt(inSide ? id : undefined);
      else if (action === "dictate") return pressDictation(lastChat, code);
      else if (
        escape &&
        (!pane || inSide) &&
        owner &&
        focused &&
        !focused.applyingModel &&
        busy(focused) &&
        !target?.closest(".tuki-browser,.ws-panel")
      )
        stop(owner);
      else return;
      return true;
    },
  );
  if (!thread || !chat) return <p className="empty-hint">{error || "Opening Tuki…"}</p>;
  function referenceFile(path: string, id = selected) {
    const target = panel.threads[id];
    if (!target) return;
    setDraft(id, withReference(target.draft, path));
    focusPrompt(id === selected ? undefined : id);
  }
  function exportChat() {
    if (thread)
      withHistory(thread.id, (history) => {
        void saveMarkdown(thread, history.entries);
      });
  }
  const providerEnabled = agents.some((a) => a.id === thread.provider);
  const threadActions = () => {
    const { actions, add } = actionList();
    if (visits.previous)
      add("Previous thread", ArrowLeft, visits.previous, { key: previousThreadKey });
    add("Next waiting thread", ShieldQuestion, nextRequest, { key: bindings.nextWaiting });
    if (chat.entries.length) add("Find in thread", Search, () => find(), { key: bindings.find });
    add("Rename thread", Pencil, () => setSelection({ type: "rename", thread }));
    add("New subthread", Plus, () => subthread(thread));
    if (canDispatch) add("New remote thread", Monitor, () => setRemoteThread(selected));
    if (manageHost && scratch && canCreate)
      add("Turn into project", FolderPlus, () => setProjectDialog({ threadId: selected }), {
        disabled: busy(chat),
      });
    actions.push(
      ...startActions(
        thread,
        startFromMenu,
        !!manageHost,
        scratch,
        !!thread.hasLocalTurn || chat.entries.some((e) => e.type === "user"),
        agents,
        bindings.sideChat,
      ),
    );
    if (parent)
      add("Copy last answer to parent draft", GitFork, () => void returnToParent(parent, thread), {
        disabled: busy(chat) || !thread.answerRevision,
      });
    if (manageHost && chat.cursors?.some((c) => c.fork || c.rewind))
      add("Conversation checkpoints", GitFork, () => setDialog({ kind: "checkpoints", thread }), {
        disabled: busy(chat),
      });
    if (manageHost && thread.canList)
      add("Browse agent sessions", Files, () => listSessions(selected), {
        disabled: chat.status !== "ready",
      });
    if (manageHost && (!thread.pendingSession || (thread.setup && chat.status === "idle")))
      add("Session setup", Settings2, () => setDialog({ kind: "setup", thread }), {
        disabled:
          (!providerEnabled && !thread.setup) || (chat.status !== "idle" && !preparing(chat)),
      });
    if (manageHost)
      add("Agent account", Settings2, () => setDialog({ kind: "account", thread }), {
        disabled: !providerEnabled,
      });
    add("Export Markdown", toolIcons.export, exportChat);
    if (manageHost)
      add("Disconnect agent", Settings2, () => disconnect(selected), {
        disabled: busy(chat) || !thread.sessionId,
      });
    return actions;
  };
  const organize = (palette = false) =>
    organizationActions(host, thread, setSelection, disconnected, palette);
  const canRunActions = manageHost && canCreate && !scratch && !thread.worktreeProposal;
  const onRunProject =
    canRunActions && !host.id && host.platform.capabilities.openLinks
      ? () => setProjectActions({ threadId: selected, root: thread.workspace, launch: true })
      : undefined;
  const showActions = () => setProjectActions({ threadId: selected, root: thread.workspace });
  const renderPanel = (dock: "right" | "bottom", side: string) => {
    const sideThread = panel.threads[side];
    const conversation = side === watching ? sideChat : side === other ? otherChat : undefined;
    const remember = () => {
      if (sideThread) markSide(side);
    };
    return (
      <div
        className="side-view"
        data-dock={dock}
        data-active={isPage(side) ? "browser" : side}
        onFocusCapture={remember}
        onKeyDown={(event) => {
          if (
            isPage(side) &&
            event.target instanceof Element &&
            event.target.matches('.panel-tab[aria-selected="true"]')
          )
            pageKeys.current?.(event);
        }}
        onPointerDownCapture={(event) => {
          if (
            event.target instanceof Element &&
            ((event.button === 1 && event.target.closest(".panel-tabs")) ||
              event.target.closest(".panel-tab-close"))
          )
            return;
          remember();
        }}
      >
        <PanelTabs panel={panel} dock={dock} />
        {sideError && panel.shown(dock) && errorStrip}
        {compact && panel.shown(dock) && <SideChatFeedback panel={panel} />}
        {side === "details" ? (
          <ThreadDetails key={selected} panel={panel} />
        ) : side === "timeline" ? (
          <Timeline key={selected} threadId={selected} onJump={jumpToEntry} />
        ) : isPage(side) ? (
          <Suspense fallback={<p className="ws-message">Opening browser…</p>}>
            <BrowserPanel
              key={JSON.stringify([selected, thread.provider, thread.handoffPosition])}
              project={
                onRunProject
                  ? { threadId: selected, root: thread.workspace, run: onRunProject }
                  : undefined
              }
              session={browserSession}
              reviewFile={
                previewFile
                  ? { path: previewFile, open: () => onFile(previewFile, undefined, false) }
                  : undefined
              }
              attachments={chat.images}
              onCapture={(...images) => attachImages(thread, images)}
              onFeedback={
                thread.archived || thread.draftGeneration === undefined
                  ? undefined
                  : async (feedback, images) => {
                      await requestThread(host, thread, {
                        type: "appendBrowserFeedback",
                        expectedProvider: thread.provider,
                        draft: thread.draft,
                        draftGeneration: thread.draftGeneration!,
                        attachmentIds: chat.images.map((file) => file.id),
                        feedback,
                        images,
                      });
                    }
              }
              pageId={panel.pageMap.get(side)?.id ?? null}
              tabKeys={pageKeys}
              onReviewChange={panel.onReviewChange}
              onSwitch={(step) => panel.switchPage(side, step)}
              onClose={() => panel.closePage(side)}
            />
          </Suspense>
        ) : side === "terminal" ? (
          <div
            className="terminal-host"
            ref={(node) => {
              if (node && terminalHost.parentNode !== node) node.append(terminalHost);
            }}
          />
        ) : side === "files" || side === "changes" ? (
          <WorkspacePanel
            key={side === "files" ? fileRequest?.key : turnRequest && "turn-" + turnRequest.key}
            initialTurn={side === "changes" ? turnRequest?.id : undefined}
            root={thread.workspace}
            tab={side}
            initialPath={side === "files" ? fileRequest?.path : undefined}
            chooseHtml={side === "files" ? fileRequest?.chooseHtml : undefined}
            onRunProject={onRunProject}
            onPreview={(html, path) => preview(host, html, path.split("/").at(-1) ?? path, path)}
            onAttach={referenceFile}
          />
        ) : sideThread && conversation ? (
          <>
            <SideChatActions thread={sideThread} parent={thread} />
            <Chat
              visible={!page && panel.shown(dock)}
              key={side}
              sidePromptRef={panel.focusSidePrompt}
              thread={sideThread}
              chat={conversation}
              onAgents={() => setPage("providers")}
              closeSearch={finding === side ? closeSearch : undefined}
              onFile={side === watching ? onSideFile : onOtherFile}
            />
          </>
        ) : (
          <p className="empty-hint">Opening chat...</p>
        )}
      </div>
    );
  };
  return (
    <OpenSettings.Provider value={manageHost ? setPage : undefined}>
      {visits.preview}
      {page && (
        <PreferencesPage
          key={navigation.shortcutVisit}
          beforePageChange={navigation.beforePageChange}
          page={page}
          project={settingsProject}
          onPage={setPage}
          onClose={() => {
            setSettingsProject(undefined);
            setPage(undefined);
          }}
          returnTo={view?.title}
        />
      )}
      <div
        className="desk"
        data-compact={compact}
        data-only={view ? undefined : panel.only}
        hidden={!!page && page !== "usage" && !host.platform.settingsDialog}
      >
        {manageHost && <AddressCleanup />}
        {panel.edits.guard.dialog}
        <Group id="desk" {...layout}>
          {showSidebar && (
            <Panel
              id="navigation"
              minSize="190px"
              maxSize="355px"
              defaultSize="249px"
              groupResizeBehavior="preserve-pixel-size"
            >
              <Sidebar
                folds={folds}
                view={view?.id === "activity" ? undefined : view?.id}
                onActivity={manageHost ? navigation.openActivity : undefined}
                onChat={showChat}
                onClose={compact ? closeProjects : undefined}
                onOpenProject={openProject}
                onNewProject={manageHost ? createProject : undefined}
                onOpenBeside={openBeside}
                onSideChat={panel.reopen}
                activeSide={side}
                onSearch={openSidebarSearch}
                onProjectSettings={manageHost ? openProjectSettings : undefined}
                onPage={navigate}
                onEdit={setSelection}
                onStart={startFromMenu}
              />
            </Panel>
          )}
          {showSidebar && <Separator className="split" />}
          <Panel id="center" minSize="340px">
            {panel.moving && (
              <>
                <PanelTarget panel={panel} dock="bottom" />
                <PanelTarget panel={panel} dock="right" />
              </>
            )}
            <Group id="chat-column" orientation="vertical" {...column}>
              <Panel id="conversation" minSize="240px">
                {view && (
                  <main className="workspace-view" key={view.id}>
                    <header className="topbar">
                      <SidebarToggle visible={showSidebar} toggle={toggleSidebar} />
                      <h1 tabIndex={-1} ref={heading}>
                        {view.title}
                      </h1>
                      {view.id === "home" && <HostPicker />}
                      <button className="text-action" onClick={returnToChat}>
                        <ArrowLeft /> Back to chat
                      </button>
                    </header>
                    {view.id === "home" ? (
                      <>
                        {errorStrip}
                        <Suspense fallback={<p className="empty-hint">Opening Home…</p>}>
                          <Home onChat={returnToChat} />
                        </Suspense>
                      </>
                    ) : view.id === "activity" ? (
                      <Suspense fallback={<p>Opening project activity…</p>}>
                        <ProjectActivity
                          key={JSON.stringify([selected, thread.workspace])}
                          threadId={selected}
                          root={thread.workspace}
                          onChat={showChat}
                        />
                      </Suspense>
                    ) : view.id === "contexts" ? (
                      <ContextsPanel
                        key={JSON.stringify([
                          selected,
                          thread.provider,
                          thread.workspace,
                          thread.handoffPosition,
                        ])}
                        thread={thread}
                        onDraft={() => {
                          showChat();
                          focusPrompt();
                        }}
                      />
                    ) : (
                      <div
                        className="prefs prefs-scroll"
                        role="region"
                        aria-label={view.title}
                        tabIndex={0}
                      >
                        <div className="prefs-body">
                          <Suspense fallback={<p>Opening {view.title}…</p>}>
                            {view.id === "workflows" ? (
                              <Workflows onClose={showChat} focus={navigation.gate} />
                            ) : (
                              <Schedules onClose={showChat} />
                            )}
                          </Suspense>
                        </div>
                      </div>
                    )}
                  </main>
                )}
                <div
                  className="center"
                  data-host={host.id}
                  hidden={!!view}
                  onFocusCapture={markMain}
                  onPointerDownCapture={markMain}
                >
                  <header className="topbar">
                    <SidebarToggle visible={showSidebar} toggle={toggleSidebar} />
                    {view?.id !== "home" && <HostPicker />}
                    <Breadcrumbs
                      thread={thread}
                      project={projectTitle ?? basename(thread.workspace)}
                    />
                    <ThreadAccount provider={thread.provider} />
                    <Menu.Root modal={false} open={threadMenuOpen} onOpenChange={setThreadMenuOpen}>
                      <Menu.Trigger className="icon" aria-label="Thread menu">
                        <Ellipsis />
                      </Menu.Trigger>
                      <Menu.Portal>
                        <Menu.Content
                          className="popup"
                          sideOffset={6}
                          align="start"
                          onCloseAutoFocus={preserveNewFocus}
                        >
                          {threadMenuOpen && renderActions(threadActions())}
                          {threadMenuOpen && !thread.transient && (
                            <>
                              <Menu.Separator />
                              {organizationHint(thread)}
                              {renderActions(organize())}
                            </>
                          )}
                        </Menu.Content>
                      </Menu.Portal>
                    </Menu.Root>
                    <div className="spacer" />
                    <SideMenu
                      panel={panel}
                      mode="tools"
                      onActions={canRunActions ? showActions : undefined}
                    />
                    <div className="quick-tools">
                      {canCreate && <SideMenu panel={panel} />}
                      {canRunActions && (
                        <IconButton title="Project actions" icon={Play} run={showActions} />
                      )}

                      <IconButton
                        title="Files"
                        icon={toolIcons.files}
                        active={hasTool("files")}
                        run={() => toggle("files")}
                      />
                      {!scratch && (
                        <IconButton
                          title="Changes"
                          icon={toolIcons.changes}
                          active={hasTool("changes")}
                          run={() => toggle("changes")}
                        />
                      )}
                      {canOpenTerminal && (
                        <IconButton
                          title="Terminal"
                          icon={toolIcons.terminal}
                          active={terminal}
                          run={toggleTerminal}
                        />
                      )}
                      {manageHost && (
                        <IconButton
                          title="Browser"
                          icon={Globe}
                          active={hasTool("browser")}
                          run={() => toggle("browser")}
                        />
                      )}
                    </div>
                    <button
                      className="icon thread-sidebar-toggle"
                      data-quick-active={
                        terminal || side === "files" || side === "changes" || isPage(side)
                      }
                      ref={panel.sidebarButton}
                      aria-controls={right ? "tools" : bottom ? "bottom-tools" : undefined}
                      aria-expanded={!!side}
                      aria-label={sidebarLabel}
                      title={sidebarLabel}
                      onClick={() => setSide(side ? undefined : "details")}
                    >
                      {side ? <PanelRightClose /> : <PanelRightOpen />}
                    </button>
                  </header>
                  <ThreadUndo />
                  {!sideError && errorStrip}
                  {!(compact && side) && <SideChatFeedback panel={panel} />}
                  {exportError && (
                    <div className="error-strip" role="alert">
                      Couldn’t save the Markdown file. Choose a folder you can write to and try
                      again.
                      <IconButton
                        title="Dismiss export warning"
                        icon={X}
                        run={() => dismissExportError(selected)}
                      />
                    </div>
                  )}
                  {manageHost && <BrowserStartup />}
                  {manageHost && chat?.agentMessageRequest && (
                    <AgentMessageApproval
                      key={chat.agentMessageRequest.requestId}
                      threadId={selected}
                      request={chat.agentMessageRequest}
                    />
                  )}
                  {manageHost && chat?.githubRequest && (
                    <GithubApproval
                      key={chat.githubRequest.requestId}
                      threadId={selected}
                      request={chat.githubRequest}
                    />
                  )}
                  {manageHost && thread.worktreeProposal && canCreate && !scratch && (
                    <div className="error-strip">
                      Review the isolated checkout before sending this draft.
                      <button className="soft-btn" onClick={() => setWorktrees(true)}>
                        Choose worktree
                      </button>
                    </div>
                  )}
                  <Chat
                    visible={mainVisible}
                    key={selected}
                    onNewProject={manageHost ? createProject : undefined}
                    onReview={
                      scratch
                        ? undefined
                        : (id) => {
                            setSide("changes");
                            setTurnRequest((prev) =>
                              id ? { thread: thread.id, id, key: (prev?.key ?? 0) + 1 } : undefined,
                            );
                          }
                    }
                    onOpenFiles={
                      host.platform.capabilities.browseProject ? () => setSide("files") : undefined
                    }
                    onRunProject={onRunProject}
                    onAgents={() => setPage("providers")}
                    onSetup={manageHost ? () => setDialog({ kind: "setup", thread }) : undefined}
                    onSideChat={canCreate ? panel.create : undefined}
                    jump={jump}
                    onJumped={clearJump}
                    closeSearch={finding === selected ? closeSearch : undefined}
                    thread={thread}
                    chat={chat}
                    onFile={onFile}
                  />
                </div>
              </Panel>
              {bottom && <Separator className="split horizontal" />}
              {bottom && (
                <Panel id="bottom-tools" minSize="140px" defaultSize="34%">
                  {renderPanel("bottom", bottom)}
                </Panel>
              )}
            </Group>
          </Panel>
          {right && <Separator className="split" />}
          {right && (
            <Panel id="tools" minSize="310px" defaultSize="42%">
              {renderPanel("right", right)}
            </Panel>
          )}
        </Group>
      </div>
      {worktrees && canCreate && !scratch && (
        <Worktrees
          key={thread.id}
          thread={thread}
          created={(id) => setSetupFor({ id, previous: thread.workspace })}
          cleanup={setProjectActions}
          close={() => setWorktrees(false)}
        />
      )}
      {projectActions &&
        projectActions.threadId === selected &&
        canRunActions &&
        (!projectActions.launch || (onRunProject && projectActions.root === thread.workspace)) && (
          <ProjectActions
            context={projectActions}
            close={() => setProjectActions(undefined)}
            started={(tab) => {
              setWorktrees(false);
              setActionTab(tab);
              setSide("terminal");
            }}
          />
        )}
      <SessionDialogs
        session={session}
        thread={thread}
        chat={chat}
        providerEnabled={providerEnabled}
      />
      {remoteThread && remoteThread === selected && canDispatch && (
        <RemoteThread thread={thread} close={() => setRemoteThread(undefined)} />
      )}
      {selection && (
        <ThreadDialog
          key={selection.thread.id}
          selection={selection}
          close={() =>
            setSelection((current) =>
              current?.thread.id === selection.thread.id && current.type === selection.type
                ? undefined
                : current,
            )
          }
        />
      )}
      {projectDialog === "open" ? (
        <FolderDialog
          title="Open project"
          submit={addProject}
          close={() => setProjectDialog(undefined)}
        />
      ) : (
        projectDialog && (
          <ProjectDialog
            openFolder={() => {
              setProjectDialog(undefined);
              openProject();
            }}
            threadId={projectDialog.threadId}
            close={() => setProjectDialog(undefined)}
          />
        )
      )}
      {(palette === "commands" || (inlineTarget && !palette)) && (
        <Palette
          inline={palette ? null : inlineTarget}
          onExpand={showCommands}
          expandKey={bindings.search}
          onDismiss={() => {
            if (inlineTarget && palette) {
              setPalette(undefined);
              return;
            }
            const caller = searchCaller.current;
            setInlineTarget(null);
            setPalette(undefined);
            requestAnimationFrame(() => {
              if (document.activeElement !== document.body) return;
              if (caller?.isConnected && caller !== document.body)
                caller.focus({ preventScroll: true });
              else focusPrompt();
            });
          }}
          key={selected}
          onMessage={(match) => void selectMessage(match, jumpToEntry)}
          actions={workspaceCommands({
            bindings,
            host,
            threadActions: [...threadActions(), ...organize(true)],
            agents,
            navigation,
            panel,
            scratch,
            showActions: canRunActions ? showActions : undefined,
            createProject,
            openProject,
            openTab,
            openFile: () => setPalette("open"),
            toggle,
            toggleTerminal,
            toggleSidebar,
          })}
          onNavigate={() => {
            setPage(undefined);
            showChat();
          }}
          close={() => {
            setPalette(undefined);
            setInlineTarget(null);
          }}
        />
      )}
      {palette && palette !== "commands" && (
        <FilePicker
          key={thread.workspace}
          workspace={thread.workspace}
          action={palette}
          sideLabel={panel.labelFor}
          sideChats={palette === "attach" && !attachTo ? panel.saved : []}
          referenceChat={(child) => {
            setPalette(undefined);
            const at = /(^|\s)@$/.test(thread.draft) ? thread.draft.length - 1 : undefined;
            void returnToParent(thread, child, at);
            focusPrompt();
          }}
          close={() => {
            setPalette(undefined);
            focusPrompt(palette === "attach" ? attachTo : undefined);
          }}
          choose={(path) => {
            setPalette(undefined);
            if (palette === "open") onFile(path, undefined, false);
            else referenceFile(path, attachTo);
          }}
        />
      )}
    </OpenSettings.Provider>
  );
}
