import { browser } from "../browser/client";
import { usePageEdits } from "../browser/useBrowserNavigation";
import { useSwitcher } from "../host/HostSwitcher";
import { sideChatParent } from "../model/sideChats";
import { recoverable } from "../host/recovery";
import { useTabStrip } from "./useTabStrip";
import { AgentIcon } from "../agents/AgentIcon";
import {
  Suspense,
  type DragEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  isPage,
  pageKey,
  syncPages,
  desktopLayouts,
  dismissGroup,
  empty,
  filterLayout,
  groups,
  location,
  moveTab,
  openTab,
  readLayouts,
  removeTab,
  type Dock,
  type Layout,
} from "./panelLayout";
import {
  CodeXml,
  MessageSquare,
  ChartGantt,
  FileDown,
  FolderOpen,
  Globe,
  GitCompareArrows,
  Info,
  PanelLeft,
  SquareTerminal,
  ArrowUpLeft,
  CheckCircle2,
  CircleAlert,
  CornerUpLeft,
  GitBranch,
  LoaderCircle,
  MessagesSquare,
  PanelRightClose,
  PanelBottomClose,
  Maximize2,
  Minimize2,
  Ellipsis,
  Play,
  Plus,
  ShieldQuestion,
  X,
} from "lucide-react";
import { ReplyLost } from "../platform/platform";
import { ariaKeys, menuKeys } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { IconButton } from "./IconButton";
import { preserveNewFocus } from "./focusPrompt";
import { TaskDependencies, taskLabels } from "./TaskDependencies";
import { Activity } from "../chat/Timeline";
import { useAgents } from "../agents/agents";
import { inCurrentSession, type Entry, type Thread } from "../chat/history";
import { primaryRoot, useFolder } from "../chat/state";
import { usePreferences, useProjectLabel } from "../preferences/store";
import { Github } from "../workspace/Github";
import { busy, useChats, type Conversation, useChatActions } from "../chat/store";
import "./side-panel.css";
import { hostKey, useHost, type Host } from "../host/host";
import { hasWork } from "../model/model";
import type { SideChatNotice } from "../model/state";
import { hasBoardRecord } from "../whiteboard/sketches";
import { panelTools as tools, panelLabels, chatTitle as title } from "../model/chatLabels";

import { useBindings } from "./bindings";
function isTool(id: string): id is Side {
  return Object.hasOwn(tools, id);
}
function canOpenTool({ platform: { capabilities } }: Host, id: Side) {
  if (id === "terminal") return !!capabilities.terminal;
  if (id === "browser") return !!capabilities.manageHost;
  return true;
}
function restoreLayouts(storageKey: string, desktop: boolean): Record<string, Layout> {
  try {
    const session = sessionStorage.getItem(storageKey);
    if (session) return readLayouts(session);
    const raw = desktop && localStorage.getItem(storageKey);
    return raw ? desktopLayouts(readLayouts(raw)) : {};
  } catch {
    // The window can still open if its saved tabs are unreadable or storage is blocked.
    return {};
  }
}

function withoutTimelines(layouts: Record<string, Layout>) {
  let next = layouts;
  for (const [id, layout] of Object.entries(layouts)) {
    if (!layout.tabs.includes("timeline") && !layout.bottom?.tabs.includes("timeline")) continue;
    if (next === layouts) next = { ...layouts };
    next[id] = filterLayout(layout, (tab) => tab !== "timeline");
  }
  return next;
}

function updateNotice(host: Host, parent: string, changes: SideChatNotice) {
  const notices = new Map(host.chats.getState().sideChatNotices);
  const next = { ...notices.get(parent), ...changes };
  if (next.pending || next.created || next.error || next.unconfirmed) notices.set(parent, next);
  else notices.delete(parent);
  host.chats.setState({ sideChatNotices: notices });
}

function untilInteraction() {
  const intent = new AbortController();
  const cancel = () => intent.abort();
  for (const event of ["keydown", "pointerdown", "input", "compositionstart"])
    document.addEventListener(event, cancel, { capture: true, signal: intent.signal });
  return intent;
}

export function useSidePanel(selected: string, startInChat = false, compact = false) {
  const host = useHost();
  const { discardUnusedSideChat, newSideChat, watchThread, onNavigate, selectThread } =
    useChatActions();
  const threads = useChats((s) => s.threads);
  const scratch = useFolder(threads[selected]?.workspace)?.kind === "scratch";
  const profiler = usePreferences((s) => s.labThreadProfiler);
  const storageKey = hostKey(host, "panelTabs");
  const desktop = host.platform.panelStorage === "local";
  const initialSide = useSwitcher()?.initialSide;
  const [savedLayouts, setLayouts] = useState(() => {
    const restored = restoreLayouts(storageKey, desktop);
    // Verify the parent link again in the destination snapshot.
    if (initialSide && sideChatParent(threads, threads[initialSide])?.id === selected) {
      restored[selected] = openTab(restored[selected] ?? empty, initialSide);
      return restored;
    }
    // A linked alert can mount a compact workspace with tabs saved at full
    // width. Keep its tabs but do not cover the destination conversation.
    if (startInChat && Object.hasOwn(restored, selected))
      restored[selected] = openTab(restored[selected]!);
    return restored;
  });
  // Forget the tab in every thread so turning the profiler back on never reopens it.
  const layouts = useMemo(
    () => (profiler ? savedLayouts : withoutTimelines(savedLayouts)),
    [profiler, savedLayouts],
  );
  if (layouts !== savedLayouts) setLayouts(layouts);
  const saved = layouts[selected] ?? empty;
  const allowed = !!host.platform.capabilities.manageHost;
  const hasPages = allowed && (saved.tabs.some(isPage) || !!saved.bottom?.tabs.some(isPage));
  // Keep the modal's owner mounted until the reviewer finishes. The page itself
  // still observes live state so a remote close disables adding stale feedback.
  const [reviewTabs, setReviewTabs] = useState<NonNullable<typeof browser.state>["tabs"]>();
  const onReviewChange = useCallback((reviewing: boolean) => {
    setReviewTabs(reviewing ? browser.state?.tabs : undefined);
  }, []);
  const pages = useSyncExternalStore(browser.onList, () =>
    hasPages ? (reviewTabs ?? browser.state?.tabs) : undefined,
  );
  const pending = browser.pendingPage;
  const layout = pages && !pending ? syncPages(saved, pages, browser.closedOpener) : saved;
  if (layout !== saved) setLayouts({ ...layouts, [selected]: layout });
  const pageMap = new Map(pages?.map((t) => [pageKey(t.id), t]));
  const edits = usePageEdits(host.report);

  const visible = (id: string) =>
    isPage(id)
      ? allowed && (id === "browser" || pageMap.has(id))
      : (isTool(id) && canOpenTool(host, id) && !(scratch && id === "changes")) ||
        (id !== selected &&
          Object.hasOwn(threads, id) &&
          !threads[id]?.archived &&
          threads[id]?.workspace === threads[selected]?.workspace);
  const [drag, setDrag] = useState<{ thread: string; id: string }>();
  const [zoom, setZoom] = useState<{ thread: string; id: string }>();
  const previousPage = browser.mountedPage;
  const current = filterLayout(
    layout,
    visible,
    pending && previousPage
      ? { pending: pageKey(pending), previous: pageKey(previousPage) }
      : undefined,
  );
  const panes = groups(current);
  const tabs = [...panes.right.tabs, ...panes.bottom.tabs];
  const front: Dock =
    panes.bottom.active && (current.foreground || !panes.right.active) ? "bottom" : "right";
  const active = panes[front].active;
  const maximized =
    zoom && zoom.thread === selected && panes[location(current, zoom.id)].active === zoom.id
      ? location(current, zoom.id)
      : undefined;
  if (zoom && !maximized) setZoom(undefined);
  const moving =
    !compact && !maximized && drag?.thread === selected && tabs.includes(drag.id)
      ? drag.id
      : undefined;
  if (drag && !moving) setDrag(undefined);
  const only = maximized ?? (compact && active ? front : undefined);
  const shown = (dock: Dock) => !only || only === dock;
  const visibleTabs = [
    shown("right") && panes.right.active,
    shown("bottom") && panes.bottom.active,
  ].filter((id): id is string => !!id);
  const sidebarButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<string | null>(null);
  const closing = useRef<{ thread: string; id: string; owner: Element | null } | undefined>(
    undefined,
  );
  function closePage(id: string, via?: "middle") {
    if (visibleTabs.includes(id))
      closing.current = { thread: selected, id, owner: document.activeElement };
    edits.closeTab(pageMap.get(id)?.id ?? null, () => close(id, via));
  }
  // In compact layouts the opener is hidden until the panel has actually closed.
  useLayoutEffect(() => {
    const request = closing.current;
    if (request && (request.thread !== selected || !tabs.includes(request.id))) {
      closing.current = undefined;
      if (
        request.thread === selected &&
        (document.activeElement === document.body || document.activeElement === request.owner)
      )
        returnFocus.current = selected;
    }
    if (returnFocus.current === selected) {
      if (!active) sidebarButton.current?.focus();
      else
        document
          .querySelector<HTMLElement>(
            '[data-dock="' + front + '"] .panel-tab[aria-selected="true"]',
          )
          ?.focus();
    }
    returnFocus.current = null;
  }, [active, selected, front, layout]);
  const [watching = null, other] = visibleTabs.filter((id) => !isTool(id) && !isPage(id));
  const previous = useRef<{ watching: string | null; other?: string }>({ watching: null });
  useEffect(() => {
    if (watching !== previous.current.watching || other !== previous.current.other) {
      previous.current = { watching, other };
      void watchThread(watching, other);
    }
  }, [watching, other, watchThread]);
  // A host switch unmounts the panel but keeps its viewer connected.
  useEffect(() => {
    return () => {
      if (previous.current.watching) {
        previous.current = { watching: null };
        void watchThread(null);
      }
    };
  }, [watchThread]);
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(layouts));
      if (desktop)
        localStorage.setItem(storageKey, JSON.stringify(desktopLayouts(layouts, selected)));
    } catch {
      // A full or disabled session store only prevents restoring the layout on reload.
    }
  }, [layouts, storageKey, desktop, selected]);
  // Creation, the live summary and the watched editor can arrive separately.
  // A newer interaction cancels only the automatic navigation and focus.
  const creating = useRef<{ request: symbol; intent: AbortController; dock?: Dock } | null>(null);
  const focusing = useRef<{ id: string; intent: AbortController } | null>(null);
  const cancel = useCallback(() => {
    creating.current?.intent.abort();
    focusing.current?.intent.abort();
  }, []);
  useLayoutEffect(() => {
    const stop = onNavigate(cancel);
    return () => {
      stop();
      cancel();
    };
  }, [selected, onNavigate, cancel]);
  // A delayed unwatch can briefly unmount the editor after a fast return.
  // Restore only the same visible chat and never take focus from another control.
  const detached = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (detached.current !== watching && detached.current !== other) detached.current = undefined;
  }, [watching, other]);
  const focusSidePrompt = useCallback((input: HTMLTextAreaElement | null) => {
    if (!input) return;
    const id = input.dataset.thread;
    const target = focusing.current;
    if (target && target.id === id) {
      focusing.current = null;
      if (!target.intent.signal.aborted && !document.activeElement?.matches(".panel-tab"))
        input.focus();
      target.intent.abort();
    } else if (id && detached.current === id && document.activeElement === document.body) {
      input.focus();
    }
    if (detached.current === id) detached.current = undefined;
    return () => {
      if (document.activeElement === input) detached.current = id;
    };
  }, []);
  const blankSource = edits.sources.has(null);
  const { readBlank } = edits;
  const open = useCallback(
    (id?: string, threadId = selected, dock?: Dock) => {
      cancel();
      setZoom(undefined);
      const blankEdited = blankSource || !!readBlank();
      if (id === "browser" && browser.state?.activeId && !blankEdited)
        id = pageKey(browser.state.activeId);
      if (id && !isTool(id) && !isPage(id)) {
        focusing.current = { id, intent: untilInteraction() };
        if (host.chats.getState().sideChatNotices?.get(threadId)?.created === id)
          updateNotice(host, threadId, { created: undefined });
      }
      setLayouts((all) => {
        let previous = all[threadId] ?? empty;
        if (
          id &&
          id !== "browser" &&
          isPage(id) &&
          !blankEdited &&
          (previous.tabs.includes("browser") || previous.bottom?.tabs.includes("browser"))
        ) {
          dock ??= location(previous, "browser");
          previous = removeTab(previous, "browser");
        }
        const layout = openTab(previous, id, dock);
        return { ...all, [threadId]: layout };
      });
    },
    [host, selected, cancel, blankSource, readBlank],
  );
  const visiblePage = visibleTabs.find(isPage);
  const selectedPage = visiblePage && groups(layout)[location(layout, visiblePage)].active;
  useLayoutEffect(() => {
    if (selectedPage && selectedPage !== "browser") browser.select(selectedPage.slice(5));
  }, [selectedPage]);

  function labelFor(id: string) {
    if (id === "browser") return "New page";
    const page = pageMap.get(id);
    if (!page) return isTool(id) ? tools[id] : (labels.get(id) ?? title(threads[id]!));
    const same =
      page.kind === "html" ? pages!.filter((t) => t.kind === "html" && t.title === page.title) : [];
    const name =
      page.title === "New tab" && !page.url ? "New page" : page.title || page.url || "New page";
    return same.length > 1 ? same.indexOf(page) + 1 + " \u00b7 " + name : name;
  }

  const reopen = useCallback(
    (parentId: string, id: string) => {
      const intent = untilInteraction();
      void selectThread(parentId, () => {
        const { threads } = host.chats.getState();
        if (!intent.signal.aborted && sideChatParent(threads, threads[id])?.id === parentId)
          open(id, parentId);
      }).finally(() => intent.abort());
    },
    [host, selectThread, open],
  );
  const notice = useChats((s) => s.sideChatNotices?.get(selected));
  const created = notice?.created;
  const child = created ? threads[created] : undefined;
  const ready = sideChatParent(threads, child)?.id === selected;
  useLayoutEffect(() => {
    const pending = creating.current;
    if (ready && created && pending && !pending.intent.signal.aborted)
      open(created, selected, pending.dock);
  }, [ready, created, open, selected]);
  const handoffPosition = threads[selected]?.handoffPosition;
  const create = useCallback(
    async (draft = "", command: string | null = null, dock?: Dock) => {
      cancel();
      const request = Symbol();
      creating.current = { request, intent: untilInteraction(), dock };
      updateNotice(host, selected, { pending: request, created: undefined, error: undefined });
      try {
        const id = await newSideChat(selected, handoffPosition, draft, command);
        if (host.chats.getState().sideChatNotices?.get(selected)?.pending === request)
          updateNotice(host, selected, { pending: undefined, created: id });
      } catch (e) {
        if (creating.current?.request === request) creating.current.intent.abort();
        const state = host.chats.getState();
        if (host.lifetime.signal.aborted) return;
        const current = state.sideChatNotices?.get(selected)?.pending === request;
        if (e instanceof ReplyLost)
          updateNotice(
            host,
            selected,
            current ? { pending: undefined, unconfirmed: true } : { unconfirmed: true },
          );
        else if (current) updateNotice(host, selected, { pending: undefined, error: String(e) });
      }
    },
    [host, selected, handoffPosition, newSideChat, cancel],
  );
  const hide = useCallback(
    (id: string) => {
      // While the tab list catches up, dismiss the selection that owns this pane.
      const target = id === visiblePage ? selectedPage : id;
      if (!target) return;
      cancel();
      setLayouts((all) => {
        const layout = all[selected] ?? empty;
        const dock = location(layout, target);
        if (groups(layout)[dock].active !== target) return all;
        return { ...all, [selected]: compact ? openTab(layout) : dismissGroup(layout, dock) };
      });
    },
    [cancel, selected, compact, visiblePage, selectedPage],
  );
  function dismiss(dock: Dock = front) {
    returnFocus.current = selected;
    const id = panes[dock].active;
    if (id) hide(id);
  }
  function move(id: string, to: Dock, before?: string) {
    returnFocus.current = selected;
    setDrag(undefined);
    setZoom(undefined);
    cancel();
    setLayouts((all) => ({ ...all, [selected]: moveTab(all[selected] ?? empty, id, to, before) }));
  }
  function close(id: string, via?: "middle") {
    cancel();
    const dock = location(current, id);
    const next = removeTab(current, id);
    const target = groups(next)[dock].active;
    const background = via === "middle" && id !== (compact ? active : panes[dock].active);
    if (!target && !background) returnFocus.current = selected;
    setLayouts((all) => ({ ...all, [selected]: next }));
    // Middle-click only dismisses the tab in this viewer, even for an unused chat.
    if (via === "middle") return background ? undefined : target;
    const thread = threads[id];
    if (thread?.sideChat && !hasWork(thread) && !hasBoardRecord(host, id))
      void discardUnusedSideChat(id);
    return target;
  }
  const savedChats = Object.values(threads)
    .filter((t) => t.sideChat && t.parentId === selected && !t.archived)
    .sort((a, b) => b.updated - a.updated);
  const labels = panelLabels(threads, tabs);
  return {
    sidebarButton,
    switchPage(id: string, step: number) {
      const ids = tabs.filter(isPage);
      const next = ids[(ids.indexOf(id) + step + ids.length) % ids.length]!;
      if (next !== id) {
        returnFocus.current = selected;
        open(next);
      }
    },
    selectTab(id: string) {
      // In compact mode the destination can be in the currently hidden strip.
      if (compact && id !== active) returnFocus.current = selected;
      open(id);
    },
    panes,
    compact,
    front,
    visibleTabs,
    shown,
    move,
    hide,
    only,
    maximized,
    moving,
    dragTab: (id?: string) => setDrag(id ? { thread: selected, id } : undefined),
    maximize: (id?: string) => setZoom(id ? { thread: selected, id } : undefined),
    dismiss,
    labelFor,
    pageMap,
    onReviewChange,
    visiblePage,
    edits,
    closePage,
    newPage(dock?: Dock) {
      if (!allowed) return;
      void browser.open(undefined, (id) => open(pageKey(id), selected, dock)).catch(host.report);
    },
    tabs,
    active,
    watching,
    other,
    open,
    reopen,
    close,
    create,
    focusSidePrompt,
    notice,
    created: ready ? created : undefined,
    saved: savedChats,
    threads,
    selected,
    scratch,
    profiler,
  };
}

type Panel = ReturnType<typeof useSidePanel>;

export function SideChatFeedback({ panel }: { panel: Panel }) {
  const host = useHost();
  const disconnected = useChats((s) => s.disconnected);
  const { selected, created, notice } = panel;
  if (disconnected || !notice) return null;
  return (
    <>
      {notice.unconfirmed && (
        <div className="error-strip" role="alert">
          Couldn’t confirm the side chat. Check Side chats before sending again.
          <IconButton
            title="Dismiss connection notice"
            icon={X}
            run={() => updateNotice(host, selected, { unconfirmed: false })}
          />
        </div>
      )}
      {notice.error && (
        <div className="error-strip" role="alert">
          {notice.error}
          <IconButton
            title="Dismiss side chat notice"
            icon={X}
            run={() => updateNotice(host, selected, { error: undefined })}
          />
        </div>
      )}
      {created && (
        <div className="error-strip" role="status">
          <button className="soft-btn" onClick={() => panel.open(created)}>
            Open side chat
          </button>
          <bdi className="created-side-title">{panel.labelFor(created)}</bdi>
          <IconButton
            title="Dismiss side chat notice"
            icon={X}
            run={() => updateNotice(host, selected, { created: undefined })}
          />
        </div>
      )}
    </>
  );
}

function ChatIcon({ thread }: { thread: Thread }) {
  if (thread.waiting)
    return <ShieldQuestion className="needs-review" aria-label="Needs attention" />;
  if (thread.busy) return <LoaderCircle className="spin" aria-label="Working" />;
  return <AgentIcon provider={thread.provider} />;
}

const subagentHistoryLimit = 32;

function recentSubagents(thread: Thread, chat: Conversation | undefined) {
  type Subagent = Extract<Entry, { type: "subagent" }>;
  const live: Subagent[] = [];
  const history: Subagent[] = [];
  const pending = new Set(chat?.liveChildren);
  const entries = chat?.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type !== "subagent") continue;
    if (inCurrentSession(thread, entry) && pending.delete(entry.sessionId)) live.push(entry);
    else if (history.length < subagentHistoryLimit) history.push(entry);
    if (!pending.size && history.length === subagentHistoryLimit) break;
  }
  return { live, history };
}

const Markdown = recoverable(() => import("react-markdown"));
const ResultPreview = memo(function ResultPreview({ text }: { text: string }) {
  // The server may cut a link destination or an inline delimiter at the preview limit.
  const preview = text.endsWith("…")
    ? text.replace(/!?\[([^\]\n]*)\]\([^)\n]*…$/u, "$1…").replace(/\*\*|\x60+/gu, "")
    : text;
  return (
    <Suspense fallback={null}>
      <Markdown allowedElements={[]} unwrapDisallowed skipHtml>
        {preview}
      </Markdown>
    </Suspense>
  );
});

export function ThreadAccess({ thread, chat }: { thread: Thread; chat: Conversation }) {
  const { setBrowserAccess, setWorkspaceTools } = useChatActions();
  const grant = chat.workspaceTools ?? chat.pendingWorkspaceTools;
  const schedules = usePreferences((s) => s.labScheduledTasks);
  const limited = chat.options.some(
    (o) => o.id === "mode" && (o.value === "plan" || o.value === "read-only"),
  );
  return (
    <section className="thread-access" aria-label="Agent access">
      <h3>Agent access</h3>
      {chat.suggestionFailed && (
        <p role="status">
          The last prompt suggestion failed. Check the account or choose another model in Settings →
          Chat &amp; dictation.
        </p>
      )}

      <p>
        {thread.archived
          ? "Restore this archived thread to change access."
          : "Shared by everyone viewing this thread until the agent disconnects."}
      </p>
      <label>
        <input
          type="checkbox"
          aria-label="Browser control for this session"
          aria-describedby="browser-help"
          checked={chat.browserAccess}
          disabled={thread.archived}
          onChange={(e) => void setBrowserAccess(thread.id, e.target.checked)}
        />
        Browser control
      </label>
      <p id="browser-help">
        Use websites and local services in separate tabs, fill forms and upload project files.
        Turning this off still allows HTML previews.
      </p>
      <label>
        <input
          type="checkbox"
          aria-label="Workspace tools for this session"
          aria-describedby="workspace-help"
          checked={grant?.enabled ?? false}
          disabled={!grant || thread.archived}
          onChange={(e) => {
            if (grant) setWorkspaceTools(thread.id, grant.revision, e.target.checked);
          }}
        />
        Workspace tools
      </label>
      <div id="workspace-help">
        {!thread.archived && !chat.workspaceTools && (
          <p role="status">
            {chat.pendingWorkspaceTools
              ? "You can set access now. It takes effect only if the agent connects and supports these tools."
              : chat.status === "idle"
                ? "Connect an agent that supports workspace tools."
                : "Workspace tools are unavailable for this connection."}
          </p>
        )}
        <p>
          Read other chats in this folder, change shared settings and start tasks. Turning this off
          blocks new requests. Running tasks{schedules && " and saved schedules"} continue.
        </p>
        {limited && (
          <p>
            In plan and read-only modes the agent can change shared settings, but cannot start tasks
            or edit queues.
          </p>
        )}
        <details>
          <summary>More about workspace tools</summary>
          <p>
            Agents can manage projects and worktrees, edit queues, {schedules && "schedule work, "}
            read GitHub data and send messages with attachments. GitHub changes and credential
            requests need approval. Agents may also ask before starting a task or waiting for
            results.
          </p>
        </details>
      </div>
    </section>
  );
}

export function ThreadDetails({ panel }: { panel: Panel }) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const { threads, selected, saved, scratch, create, open } = panel;
  const thread = threads[selected]!;
  const chat = useChats((s) => s.chats[selected]);
  const agent = useAgents((s) => s.all.find((a) => a.enabled && a.id === thread.provider));
  const project = useProjectLabel();
  const main = useChats((s) => primaryRoot(s.projectFolders, thread.workspace));
  const model = chat?.options.find((option) => option.id === "model");
  const modelName =
    model?.choices.find((choice) => choice.id === model.value)?.name ?? model?.value;
  const parent = thread.parentId && threads[thread.parentId];
  const tasks = chat?.delegatedTasks ?? [];
  const groups = new Map<string, typeof tasks>();
  for (const task of tasks) {
    const id = task.groupId ?? task.taskId;
    const batch = groups.get(id);
    if (batch) batch.push(task);
    else groups.set(id, [task]);
  }
  const linked = new Set(tasks.map((task) => task.childId));
  const { live, history } = recentSubagents(thread, chat);
  const children = Object.values(threads)
    .filter(
      (other) =>
        other.parentId === selected && !other.sideChat && !other.archived && !linked.has(other.id),
    )
    .sort((a, b) => b.updated - a.updated);
  const links = thread.githubLinks ?? [];
  const canCreate = !thread.archived && !thread.sideChat;
  const canLinkTasks = !scratch && canCreate && host.platform.capabilities.manageHost;
  const status = thread.archived
    ? "Archived"
    : thread.waiting
      ? "Needs attention"
      : thread.busy
        ? "Working"
        : chat?.status === "ready"
          ? "Ready"
          : "Idle";
  return (
    <section className="thread-details" aria-label="Thread details">
      <h2 dir="auto">{panel.labelFor(selected)}</h2>
      <dl>
        <dt>Project</dt>
        <dd dir="auto" title={thread.workspace}>
          {project(thread.worktreeBranch ? main : thread.workspace)}
        </dd>
        {thread.worktreeBranch && (
          <>
            <dt>Worktree</dt>
            <dd dir="auto">{thread.worktreeBranch}</dd>
            <dt>Checkout</dt>
            <dd dir="auto" title={thread.workspace}>
              {thread.workspace}
            </dd>
          </>
        )}
        <dt>Status</dt>
        <dd>{status}</dd>
        {agent && (
          <>
            <dt>Agent</dt>
            <dd>
              <AgentIcon provider={agent.id} /> {agent.name}
            </dd>
            {modelName && (
              <>
                <dt>Model</dt>
                <dd>{modelName}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {host.platform.capabilities.manageHost && chat && (
        <ThreadAccess thread={thread} chat={chat} />
      )}
      {panel.profiler && <Activity key={selected} threadId={selected} open={open} />}
      {(tasks.length > 0 || canLinkTasks) && (
        <section aria-label="Delegated tasks">
          <div className="row">
            <h3>Delegated tasks</h3>
            {canLinkTasks && (
              <TaskDependencies
                key={JSON.stringify([selected, thread.workspace])}
                threadId={selected}
                root={thread.workspace}
              />
            )}
          </div>
          {Array.from(groups, ([id, batch], index) => (
            <div className="task-launch" key={id}>
              {(groups.size > 1 || batch.length > 1) && (
                <p>
                  Launch {index + 1} · {batch.length} {batch.length === 1 ? "task" : "tasks"}
                </p>
              )}
              {batch.map(({ taskId, childId, title, status, model, preview }) => {
                const child = threads[childId];
                const Icon =
                  status === "waiting"
                    ? ShieldQuestion
                    : status === "completed"
                      ? CheckCircle2
                      : status === "failed" || status === "interrupted"
                        ? CircleAlert
                        : GitBranch;
                return (
                  <button
                    key={taskId}
                    className="detail-link task-link"
                    data-state={status}
                    disabled={!child || !!child.archived || status === "unavailable"}
                    onClick={() => void selectThread(childId)}
                  >
                    <Icon aria-hidden="true" />
                    <span>
                      <bdi>{title}</bdi>
                      <small>
                        {taskLabels[status]}
                        {model && (
                          <>
                            {" "}
                            · <bdi>{model}</bdi>
                          </>
                        )}
                      </small>
                      {preview && (
                        <small dir="auto">
                          {status === "completed" ? <ResultPreview text={preview} /> : preview}
                        </small>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </section>
      )}
      {(live.length > 0 || history.length > 0) && (
        <section aria-label="Provider subagents">
          <h3>Provider subagents</h3>
          {live.map((entry) => (
            <p key={entry.position}>
              <bdi>{entry.title ?? entry.sessionId}</bdi> · {entry.state || "Active"}
            </p>
          ))}
          {history.map((entry) => (
            <p key={entry.position}>
              <bdi>{entry.title ?? entry.sessionId}</bdi> · History
            </p>
          ))}
        </section>
      )}
      {!scratch && host.platform.capabilities.manageHost && (
        <section>
          <div className="row">
            <h3>Linked resources</h3>
            <Github threadId={selected} disabled={!!thread.archived} />
          </div>
          {links.length === 0 && <p>No linked pull requests or issues.</p>}
          {links.map((link) => (
            <Github
              key={JSON.stringify([link.trackedId, link.repo, link.kind, link.id])}
              threadId={selected}
              disabled={!!thread.archived}
              link={link}
              trackedId={link.trackedId}
            />
          ))}
        </section>
      )}
      {(canCreate || saved.length > 0) && (
        <section>
          <div className="row">
            <h3>Side chats</h3>
            {canCreate && (
              <IconButton icon={Plus} title="New side chat" run={() => void create()} />
            )}
          </div>
          {saved.length === 0 && <p>No side chats yet.</p>}
          {saved.map((side) => (
            <button key={side.id} className="detail-link" onClick={() => open(side.id)}>
              <ChatIcon thread={side} />
              <span dir="auto">{panel.labelFor(side.id)}</span>
            </button>
          ))}
        </section>
      )}
      {(parent || children.length > 0) && (
        <section>
          <h3>Related threads</h3>
          {parent && (
            <button className="detail-link" onClick={() => void selectThread(parent.id)}>
              <CornerUpLeft />
              <span>
                <bdi>{title(parent)}</bdi>
                <small>Parent thread</small>
              </span>
            </button>
          )}
          {children.map((child) => (
            <button
              key={child.id}
              className="detail-link"
              onClick={() => void selectThread(child.id)}
            >
              <GitBranch />
              <span>
                <bdi>{title(child)}</bdi>
                <small>Subthread</small>
              </span>
            </button>
          ))}
        </section>
      )}
    </section>
  );
}

export function SideMenu({
  panel,
  mode = "chats",
  dock,
  onActions,
}: {
  panel: Panel;
  dock?: Dock;
  mode?: "chats" | "add" | "tools";
  onActions?: () => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const { threads, selected, saved, create, open } = panel;
  const bindings = useBindings();
  const shortcuts: Partial<Record<Side, string>> = {
    files: bindings.files,
    changes: bindings.changes,
    browser: bindings.browser,
    terminal: bindings.terminal,
  };
  const parent = threads[selected]!;
  const label = mode === "tools" ? "Tools" : mode === "add" ? "Add tab" : "Side chats";
  const attention = saved.some((t) => t.waiting || t.unread);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className={mode === "tools" ? "text-action tools-menu side-trigger" : "icon side-trigger"}
        aria-label={label}
        title={label}
        data-attention={attention}
      >
        {mode === "tools" ? label : mode === "add" ? <Plus /> : <MessagesSquare />}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="popup side-menu"
          sideOffset={6}
          align="end"
          onCloseAutoFocus={preserveNewFocus}
        >
          <Menu.Item
            aria-keyshortcuts={bindings.sideChat ? ariaKeys(bindings.sideChat) : undefined}
            disabled={!!parent.archived || !!parent.sideChat}
            onSelect={() => void create("", null, dock)}
          >
            <MessagesSquare />
            New side chat
            {bindings.sideChat && <ShortcutLabel>{menuKeys(bindings.sideChat)}</ShortcutLabel>}
          </Menu.Item>
          {onActions && (
            <Menu.Item onSelect={onActions}>
              <Play />
              Project actions
            </Menu.Item>
          )}
          {mode !== "chats" &&
            (Object.keys(tools) as Side[]).map((id) => {
              if (!canOpenTool(host, id)) return null;
              if (panel.scratch && id === "changes") return null;
              if (!panel.profiler && id === "timeline") return null;
              const Icon = toolIcons[id];
              const addPage = id === "browser" && mode === "add";
              const keys = addPage ? bindings.tab : shortcuts[id];
              return (
                <Menu.Item
                  key={id}
                  aria-keyshortcuts={keys ? ariaKeys(keys) : undefined}
                  onSelect={() => (addPage ? panel.newPage(dock) : open(id, selected, dock))}
                >
                  <Icon />
                  {addPage ? "New browser page" : tools[id]}
                  {keys && <ShortcutLabel>{menuKeys(keys)}</ShortcutLabel>}
                </Menu.Item>
              );
            })}
          {saved.length > 0 && (
            <>
              <Menu.Separator />
              <Menu.Label>Side chats</Menu.Label>
              {saved.map((t) => (
                <Menu.Item
                  key={t.id}
                  title={panel.labelFor(t.id)}
                  textValue={title(t) + " " + t.id}
                  onClick={(event) => {
                    if (event.ctrlKey || event.metaKey) void selectThread(t.id);
                    else open(t.id, selected, dock);
                  }}
                >
                  <ChatIcon thread={t} />
                  <span dir="auto">{panel.labelFor(t.id)}</span>
                </Menu.Item>
              ))}
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function PageNotice({ id, dialog }: { id: string; dialog: boolean }) {
  const challenge = useSyncExternalStore(browser.onChallenge, () => browser.challenge(id));
  return dialog || challenge ? <MessageSquare aria-label="Website message" /> : null;
}

export function PanelTabs({ panel, dock = "right" }: { panel: Panel; dock?: Dock }) {
  const { threads, close, selectTab, labelFor, panes, compact } = panel;
  const { active } = panes[dock];
  const tabs = compact ? panel.tabs : panes[dock].tabs;
  const index = active ? panes[dock].tabs.indexOf(active) : -1;
  const closePress = useRef<{ touch: boolean; focus: HTMLElement | null } | null>(null);
  const { strip, tabProps, focusTab, closeButtons } = useTabStrip(
    tabs,
    active,
    labelFor,
    selectTab,
    closeTab,
    (id) => ({
      ...tabDrag(id),
      onPointerDownCapture(event) {
        // Canceling the press would also cancel a drag from the icon.
        const owner = document.activeElement;
        closePress.current = {
          touch: event.pointerType === "touch",
          focus: isPage(id) && id !== active && owner instanceof HTMLElement ? owner : null,
        };
      },
      onClickCapture(event) {
        const press = closePress.current;
        closePress.current = null;
        if (!event.detail || !press) return;
        // Hybrid screens can report a fine mouse even during a touch tap.
        if (press.touch) {
          event.stopPropagation();
          selectTab(id);
        } else if (event.currentTarget.contains(document.activeElement)) {
          press.focus?.focus({ preventScroll: true });
        }
      },
    }),
  );
  const [insertion, setInsertion] = useState<number>();
  function tabDrag(id: string) {
    return {
      draggable: !compact && !panel.maximized,
      onDragStart(event: DragEvent) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-tuki-panel", "tab");
        panel.dragTab(id);
      },
      onDragEnd() {
        setInsertion(undefined);
        panel.dragTab();
      },
    };
  }
  function dropIndex(x: number) {
    const buttons = strip.current!.querySelectorAll<HTMLElement>(".panel-tab");
    for (const [position, tab] of buttons.entries()) {
      const box = tab.getBoundingClientRect();
      if (x < box.left + box.width / 2) return position;
    }
    return buttons.length;
  }
  function closeTab(id: string, via?: "middle") {
    if (isPage(id)) {
      panel.closePage(id, via);
      return;
    }
    const target = close(id, via);
    if (target) focusTab(tabs.indexOf(target));
  }
  useLayoutEffect(() => {
    if (active === "details" || active === "timeline")
      strip.current
        ?.querySelector<HTMLElement>('[aria-selected="true"]')
        ?.focus({ preventScroll: true });
  }, [active]);
  return (
    <div className="panel-head row">
      <div
        className="panel-tabs"
        data-moving={panel.moving ? true : undefined}
        ref={strip}
        onDragOver={(event) => {
          if (!panel.moving) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const strip = event.currentTarget;
          const box = strip.getBoundingClientRect();
          if (event.clientX < box.left + 16) strip.scrollLeft -= 12;
          if (event.clientX > box.right - 16) strip.scrollLeft += 12;
          setInsertion(dropIndex(event.clientX));
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setInsertion(undefined);
        }}
        onDrop={(event) => {
          if (!panel.moving) return;
          event.preventDefault();
          setInsertion(undefined);
          panel.move(panel.moving, dock, tabs[dropIndex(event.clientX)]);
        }}
      >
        <div role="tablist" aria-label={dock === "right" ? "Right panel" : "Bottom panel"}>
          {tabs.map((id, index) => {
            const label = labelFor(id);
            const page = panel.pageMap.get(id);
            const Icon = page
              ? page.loading
                ? LoaderCircle
                : page.kind === "html"
                  ? CodeXml
                  : Globe
              : isTool(id)
                ? toolIcons[id]
                : null;
            return (
              <button
                key={id}
                {...tabProps(id, index)}
                data-page={page ? true : undefined}
                data-agent={page?.agentOwned}
                aria-description={page?.agentOwned ? "Agent tab" : undefined}
                {...tabDrag(id)}
                data-insertion={
                  panel.moving && insertion !== undefined
                    ? insertion === index
                      ? "before"
                      : insertion === tabs.length && index === tabs.length - 1
                        ? "after"
                        : undefined
                    : undefined
                }
              >
                {page?.agentOwned ? (
                  <AgentIcon />
                ) : Icon ? (
                  <Icon className={page?.loading ? "bp-spin" : undefined} />
                ) : (
                  <ChatIcon thread={threads[id]!} />
                )}
                <X className="tab-close-hint" aria-hidden="true" />
                <span dir="auto">{label}</span>
                {page && id !== active && <PageNotice id={page.id} dialog={!!page.dialog} />}
              </button>
            );
          })}
        </div>
        {closeButtons}
      </div>
      {active && (
        <Menu.Root modal={false}>
          <Menu.Trigger className="icon" aria-label="Tab actions" title="Tab actions">
            <Ellipsis />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content
              className="popup"
              sideOffset={6}
              align="end"
              onCloseAutoFocus={preserveNewFocus}
            >
              {panel.tabs.length > 1 && (
                <>
                  <Menu.Label>Open tabs</Menu.Label>
                  {panel.tabs.map((tab) => (
                    <Menu.Item key={tab} onSelect={() => selectTab(tab)}>
                      {labelFor(tab)}
                    </Menu.Item>
                  ))}
                  <Menu.Separator />
                </>
              )}
              <Menu.Item
                disabled={index <= 0}
                onSelect={() => panel.move(active, dock, panes[dock].tabs[index - 1])}
              >
                Move left
              </Menu.Item>
              <Menu.Item
                disabled={index >= panes[dock].tabs.length - 1}
                onSelect={() => panel.move(active, dock, panes[dock].tabs[index + 2])}
              >
                Move right
              </Menu.Item>
              <Menu.Item onSelect={() => panel.move(active, dock === "right" ? "bottom" : "right")}>
                {dock === "right" ? "Move to bottom" : "Move to right"}
              </Menu.Item>
              <Menu.Separator />
              <Menu.Item onSelect={() => closeTab(active)}>Close tab</Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      )}
      {(!compact || panel.maximized) && (
        <IconButton
          icon={panel.maximized ? Minimize2 : Maximize2}
          title={panel.maximized ? "Restore layout" : "Maximize tab"}
          run={() => panel.maximize(panel.maximized ? undefined : active)}
        />
      )}
      <SideMenu panel={panel} mode="add" dock={dock} />
      <IconButton
        icon={dock === "right" ? PanelRightClose : PanelBottomClose}
        title="Close panel"
        run={() => panel.dismiss(dock)}
      />
    </div>
  );
}

export function SideChatActions({ thread, parent }: { thread: Thread; parent: Thread }) {
  const { returnToParent, selectThread } = useChatActions();
  const chat = useChats((s) => s.chats[thread.id]);
  return (
    <div className="side-actions row">
      {thread.parentId === parent.id && (
        <button
          className="text-action"
          title="Append the last answer to the main draft"
          disabled={!chat || busy(chat) || !thread.answerRevision}
          onClick={() => void returnToParent(parent, thread)}
        >
          <CornerUpLeft />
          Add to chat
        </button>
      )}
      <div className="spacer" />
      <button className="text-action" onClick={() => void selectThread(thread.id)}>
        <ArrowUpLeft />
        Open in main view
      </button>
    </div>
  );
}

export type Side = keyof typeof tools;
export const toolIcons = {
  details: Info,
  timeline: ChartGantt,
  files: FolderOpen,
  changes: GitCompareArrows,
  browser: Globe,
  terminal: SquareTerminal,
  sidebar: PanelLeft,
  export: FileDown,
};
