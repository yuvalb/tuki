import {
  automationHistory,
  automationIndex,
  type History,
  type HistoryRow,
} from "../model/automationHistory";
import { failed, needsAttention, waitingWorkflows } from "../model/attention";
import { MarkAllRead, ThreadList, openWorkflowApproval } from "./AttentionList";
import { FileItems } from "../workspace/FileActions";
import type { BookmarkMenu } from "./useBookmarks";
import { ariaKeys, menuKeys } from "../platform/keys";
import { useBindings } from "./bindings";
import type { Action } from "./Palette";
import { actionList } from "./commands";
import type { InstalledAgent } from "../platform/session";
import { chatActions } from "../chat/store";
import { threadUpdated, hasDraft } from "../model/model";
import { sidebarThreads } from "./sidebarThreads";
import { sideChatLabels } from "../model/chatLabels";
import { sideChatParent, sideChatsByParent } from "../model/sideChats";
import { SideChatGroup } from "./SideChatGroup";
import { DisclosureBody } from "./DisclosureBody";
import { useStore } from "zustand";
import { dictationReviews } from "../chat/dictationReview";
import { useAgents, useProviderName } from "../agents/agents";
import { AgentIcon } from "../agents/AgentIcon";
import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Bookmark,
  Globe,
  TriangleAlert,
  Archive,
  ArchiveRestore,
  CalendarClock,
  CheckCircle,
  ChartNoAxesCombined,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderX,
  FolderOpen,
  FolderPlus,
  GitFork,
  GitBranch,
  MessagesSquare,
  Inbox,
  LoaderCircle,
  Link2,
  Network,
  LogOut,
  PanelRightOpen,
  Pencil,
  Pin,
  PinOff,
  Mail,
  MailOpen,
  ShieldOff,
  ShieldCheck,
  Plus,
  Search,
  Settings2,
  ShieldQuestion,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { type Thread } from "../chat/history";
import { usePreferences, useProjectLabel } from "../preferences/store";
import { useEnabledFeatures, type WorkspaceView } from "../preferences/lab";
import { useChats, useChatActions } from "../chat/store";
import logo from "../marks/tuki.svg";
import smallLogo from "../marks/tuki-small.svg";
import { UpdateButton } from "./DesktopUpdates";
import { ViewerEdits } from "../host/HostSwitcher";
import { IconButton } from "./IconButton";
import { RemoveProject, type ProjectRemoval } from "../projects/RemoveProject";
import { ProjectResources } from "../projects/ProjectResources";
import type { Page } from "./Navigation";
import { ProjectSnoozeDialog, type ProjectTarget, type Selection } from "./ThreadDialog";
import { snoozeOptions } from "./snooze";
import { ThreadProject, ThreadViews } from "./ThreadViews";
import { useHost } from "../host/host";
import { preserveNewFocus } from "./focusPrompt";
import { DeviceNotifications } from "../preferences/DeviceNotifications";
import { RelativeTime, WakeTime } from "./RelativeTime";
import { LinkedProjects, LocalHostLabel } from "../host/LinkedProjects";

type WaitingWorkflow = ReturnType<typeof waitingWorkflows>[number];

interface SidebarProps {
  folds?: readonly [string[], (next: string[]) => void];
  view?: WorkspaceView;
  bookmarks?: BookmarkMenu;
  onProjectSettings?: (id: string) => void;
  onActivity?: (id: string) => void;
  onChat?: () => void;
  onOpenProject: () => void;
  onNewProject?: () => void;
  onClose?: () => void;
  onPage: (page: Page | WorkspaceView) => void;
  onSearch: (button: HTMLButtonElement) => void;
  onEdit: (selection: Selection) => void;
  onOpenBeside?: (id: string) => void;
  onSideChat?: (parent: string, chat: string) => void;
  activeSide?: string;
  onStart?: (start: ThreadStart) => void;
}

const ThreadItem = memo(function ThreadItem({
  thread,
  project,
  sideCurrent,
  onSideChat,
  unavailable,
  label,
  depth,
  onEdit,
  onStart,
  onOpenBeside,
  onClose,
}: {
  thread: Thread;
  project?: { title: string; icon?: string; scratch: boolean };
  sideCurrent?: boolean;
  onSideChat?: SidebarProps["onSideChat"];
  unavailable?: boolean;
  label?: string;
  depth: number;
  onEdit: SidebarProps["onEdit"];
  onStart?: SidebarProps["onStart"];
  onOpenBeside?: SidebarProps["onOpenBeside"];
  onClose?: SidebarProps["onClose"];
}) {
  const host = useHost();
  const { selectThread, subthread } = useChatActions();
  const [menu, setMenu] = useState(false);
  const t = useChats((s) => (menu ? (s.threads[thread.id] ?? thread) : thread));
  const focus = useMenuFocus();
  const providerName = useProviderName();
  const side = sideCurrent !== undefined;
  const active = useChats((s) => sideCurrent ?? s.selected === t.id);
  const identified = useAgents(
    (s) => !!t.sessionId || s.all.some((agent) => agent.id === t.provider),
  );
  const sameProject = useChats((s) => s.threads[s.selected]?.workspace === t.workspace);
  const canOpen = !side && !active && !t.archived && sameProject && onOpenBeside;
  const title = side ? (label ?? thread.title) : thread.title;
  const name = !side && label ? label + " · " + providerName(t.provider) : title;
  const tooltip = identified ? providerName(t.provider) + " · " + title : title;
  const disconnected = useChats((s) => s.disconnected);
  const waiting = !disconnected && t.waiting;
  const working = t.busy;
  const Icon = waiting
    ? ShieldQuestion
    : failed(t)
      ? TriangleAlert
      : working
        ? LoaderCircle
        : t.pinned
          ? Pin
          : side
            ? MessagesSquare
            : null;
  return (
    <div
      className={side ? "thread-line side-chat-row" : "thread-line"}
      data-menu-open={menu || undefined}
      {...contextActions(() => setMenu(true), focus)}
      data-active={active}
      style={{ marginLeft: Math.min(depth, 5) * 10 }}
    >
      <button
        className="thread-name"
        aria-current={active ? (side ? "true" : "page") : undefined}
        title={project ? project.title + " · " + tooltip : tooltip}
        aria-description={project?.title}
        onClick={(event) => {
          onClose?.();
          if (side && thread.parentId && onSideChat) onSideChat(thread.parentId, thread.id);
          else if (canOpen && (event.ctrlKey || event.metaKey)) onOpenBeside(t.id);
          else void selectThread(t.id);
        }}
      >
        {project && <ThreadProject icon={project.icon} scratch={project.scratch} />}
        {Icon ? (
          <Icon
            aria-label={waiting ? "Needs attention" : failed(t) ? "Turn failed" : undefined}
            role={waiting || failed(t) ? "img" : undefined}
            className={waiting ? "needs-review" : failed(t) ? "turn-failed" : working ? "spin" : ""}
          />
        ) : (
          !project && <AgentIcon provider={identified ? t.provider : undefined} />
        )}
        {t.forkOrigin && <GitFork aria-label="Fork" role="img" />}
        <span dir="auto">
          <span>
            {!side && t.sideChat && "Side chat · "}
            {name}
          </span>
          {t.organization?.type === "settled" && t.settledReason && (
            <small className="row-branch">{t.settledReason}</small>
          )}
          {unavailable && (
            <small className="row-branch folder-warning" title={t.workspace}>
              <FolderX aria-hidden="true" />
              Folder unavailable
            </small>
          )}
          {t.worktreeBranch && (
            <small className="row-branch" title={t.worktreeBranch}>
              <GitBranch aria-label="Git worktree" />
              {t.worktreeBranch}
            </small>
          )}
        </span>
        {t.wokeAt && !t.organization && <small className="wake-label">Woke</small>}
        {t.unread && <i aria-label="Unread" />}
        {t.organization?.type === "snoozed" ? (
          <WakeTime until={t.organization.until} />
        ) : (
          (project || (!t.scheduleId && !t.workflowRunId)) && (
            <RelativeTime timestamp={threadUpdated(t)} />
          )
        )}
      </button>
      <Menu.Root modal={false} open={menu} onOpenChange={setMenu}>
        <Menu.Trigger className="icon thread-more" aria-label={"Actions for " + name}>
          <Ellipsis />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content className="popup" sideOffset={6} align="start" {...focus.content}>
            {canOpen && (
              <Menu.Item onSelect={() => onOpenBeside(t.id)}>
                <PanelRightOpen />
                Open in right panel
              </Menu.Item>
            )}
            {!side && (active || host.platform.capabilities.manageHost) && (
              <Menu.Item onSelect={() => subthread(t)}>
                <Plus />
                New subthread
              </Menu.Item>
            )}
            <Menu.Item onSelect={() => onEdit({ type: "rename", thread: t })}>
              <Pencil />
              Rename
            </Menu.Item>
            {!side && onStart && (active || host.platform.capabilities.manageHost) && (
              <ThreadStarts thread={t} onStart={onStart} />
            )}
            <Menu.Separator />
            <OrganizationItems thread={t} onEdit={onEdit} />
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {!side &&
        !disconnected &&
        !t.archived &&
        !t.organization &&
        !t.transient &&
        !working &&
        !waiting && (
          <button
            className="icon thread-settle"
            title="Settle"
            aria-label={"Settle " + name}
            onClick={() => {
              const live = host.chats.getState().threads[t.id];
              if (live) onEdit({ type: "settle", thread: live });
            }}
          >
            <CheckCircle />
          </button>
        )}
    </div>
  );
});

export type ThreadStart = {
  thread: Thread;
  action: "worktrees" | "side" | "fork" | "continue";
  provider?: string;
};

export function ThreadStarts({
  thread,
  onStart,
}: {
  thread: Thread;
  onStart: (start: ThreadStart) => void;
}) {
  const host = useHost();
  const scratch = useChats(
    (s) => s.projectFolders?.find((f) => f.root === thread.workspace)?.kind === "scratch",
  );
  const hasMessages = useChats(
    (s) => !!thread.hasLocalTurn || s.chats[thread.id]?.entries.some((e) => e.type === "user"),
  );
  const agents = useAgents((s) => s.all);
  return (
    <>
      {renderActions(
        startActions(
          thread,
          onStart,
          !!host.platform.capabilities.manageHost,
          scratch,
          !!hasMessages,
          agents,
        ),
      )}
    </>
  );
}

export function renderActions(actions: Action[]) {
  return actions.map(({ title, icon: Icon, disabled, danger, run }) => (
    <Menu.Item
      key={title}
      disabled={disabled}
      className={danger ? "danger" : undefined}
      onSelect={run}
    >
      <Icon />
      {title}
    </Menu.Item>
  ));
}

export function startActions(
  thread: Thread,
  onStart: (start: ThreadStart) => void,
  manage: boolean,
  scratch: boolean,
  hasMessages: boolean,
  agents: InstalledAgent[],
  sideKey?: string,
) {
  const { actions, add } = actionList();
  if (thread.archived || thread.sideChat) return actions;
  add("New side chat", MessagesSquare, () => onStart({ thread, action: "side" }), { key: sideKey });
  if (manage && !scratch)
    add("Git worktrees", GitBranch, () => onStart({ thread, action: "worktrees" }));
  if (manage && thread.canFork)
    add("Fork agent session", GitFork, () => onStart({ thread, action: "fork" }), {
      disabled: thread.busy,
    });
  if (hasMessages)
    for (const agent of agents) {
      if (agent.enabled && agent.id !== thread.provider)
        add("Continue with " + agent.name, GitFork, () =>
          onStart({ thread, action: "continue", provider: agent.id }),
        );
    }
  add("Continue in new thread", GitFork, () => onStart({ thread, action: "continue" }));
  return actions;
}

export function OrganizationItems({
  thread,
  onEdit,
}: {
  thread: Thread;
  onEdit: SidebarProps["onEdit"];
}) {
  const host = useHost();
  const disconnected = useChats((s) => s.disconnected);
  return (
    <>
      {organizationHint(thread)}
      {renderActions(organizationActions(host, thread, onEdit, disconnected))}
    </>
  );
}

export function organizationHint(t: Thread) {
  if (t.transient || t.sideChat || !(t.waiting || t.busy)) return null;
  return (
    <Menu.Label className="action-hint">
      {t.waiting
        ? "Answer the pending request first."
        : "Wait for the turn to finish to settle, archive or delete."}
    </Menu.Label>
  );
}

export function organizationActions(
  host: ReturnType<typeof useHost>,
  t: Thread,
  onEdit: SidebarProps["onEdit"],
  disconnected: boolean | undefined,
  palette = false,
) {
  const { actions, add } = actionList();
  if (t.transient) return actions;
  const { setUnread, setPinned, setOrganization, setNeverSettle, restoreThread } =
    chatActions(host);
  add(
    t.unread ? "Mark as read" : "Mark as unread",
    t.unread ? MailOpen : Mail,
    () => void setUnread(t),
    { disabled: disconnected },
  );
  if (t.sideChat) return actions;
  const blocked = t.busy || t.waiting;
  add(t.pinned ? "Unpin" : "Pin", t.pinned ? PinOff : Pin, () => void setPinned(t.id, !t.pinned));
  if (!t.archived) {
    if (t.organization)
      add(
        t.organization.type === "settled" ? "Reopen" : "Wake now",
        Inbox,
        () => void setOrganization(t, { type: "active" }).catch(host.report),
      );
    if (t.organization?.type !== "settled")
      add("Settle", CheckCircle, () => onEdit({ type: "settle", thread: t }), {
        disabled: blocked,
      });
    add(
      t.neverSettle ? "Allow automatic settling" : "Never settle automatically",
      t.neverSettle ? ShieldCheck : ShieldOff,
      () => void setNeverSettle(t),
    );
    add("Snooze…", CalendarClock, () => onEdit({ type: "snooze", thread: t }), {
      disabled: t.waiting || disconnected,
    });
    if (palette)
      for (const option of snoozeOptions)
        add(
          option.command,
          CalendarClock,
          () =>
            void setOrganization(t, { type: "snoozed", until: option.until() }).catch(host.report),
          { disabled: t.waiting || disconnected },
        );
    if (t.wokeAt && !t.organization)
      add(
        "Dismiss Woke",
        CalendarClock,
        () => void setOrganization(t, { type: "active" }).catch(host.report),
        { disabled: disconnected },
      );
    if (hasDraft(t)) add("Discard draft", Trash2, () => onEdit({ type: "discard", thread: t }));
  }
  add(
    t.archived ? "Restore" : "Archive",
    t.archived ? ArchiveRestore : Archive,
    () => {
      if (t.archived) void restoreThread(t.id);
      else onEdit({ type: "archive", thread: t });
    },
    { disabled: t.busy || (!t.archived && t.waiting) },
  );
  if (host.platform.capabilities.manageHost)
    add("Delete", Trash2, () => onEdit({ type: "delete", thread: t }), {
      disabled: blocked,
      danger: true,
    });
  return actions;
}

// The menu trigger can disappear as soon as the menu closes. Escape
// should return to the row that received the keyboard shortcut.
function useMenuFocus() {
  const origin = useRef<HTMLElement | null>(null);
  const escape = useRef(false);
  return {
    origin,
    content: {
      onEscapeKeyDown() {
        escape.current = true;
      },
      onCloseAutoFocus(event: Event) {
        preserveNewFocus(event);
        if (!event.defaultPrevented && escape.current && origin.current?.isConnected) {
          event.preventDefault();
          origin.current.focus();
        }
        escape.current = false;
        origin.current = null;
      },
    },
  };
}

function contextActions(open: () => void, focus: ReturnType<typeof useMenuFocus>) {
  return {
    onContextMenu(event: React.MouseEvent) {
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      open();
    },
    onKeyDown(event: React.KeyboardEvent) {
      if (!event.currentTarget.contains(event.target as Node)) return;
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        focus.origin.current = event.target as HTMLElement;
        open();
      }
    },
  };
}

function nestedThreads(items: Thread[]) {
  const children = new Map<string, Thread[]>();
  const visible = new Set(items.map((t) => t.id));
  for (const t of items) {
    const key = t.parentId && visible.has(t.parentId) ? t.parentId : "";
    const group = children.get(key) ?? [];
    group.push(t);
    children.set(key, group);
  }
  const result: { thread: Thread; depth: number }[] = [];
  function visit(key: string, depth: number) {
    for (const thread of children.get(key) ?? []) {
      result.push({ thread, depth });
      visit(thread.id, depth + 1);
    }
  }
  visit("", 0);
  return result;
}

function RunHistory({
  history,
  sideChats,
  gates,
  selected,
  activeSide,
  render,
}: {
  history: History;
  sideChats: ReadonlyMap<string, Thread[]>;
  gates: ReadonlyMap<string, WaitingWorkflow>;
  selected: string;
  activeSide?: string;
  render: (row: HistoryRow) => ReactNode;
}) {
  const host = useHost();
  const { runs, title } = history;
  const active = runs.some((run) => run.rows.some((row) => row.thread.id === selected));
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    if (active) setExpanded(true);
  }, [active, selected, activeSide]);
  const pending = runs.find((run) => gates.has(run.id));
  const approval = pending && gates.get(pending.id);
  const anyThread = (matches: (thread: Thread) => boolean) =>
    runs.some((run) =>
      run.rows.some(({ thread }) => matches(thread) || sideChats.get(thread.id)?.some(matches)),
    );
  const waiting = anyThread((t) => !!t.waiting);
  const failure = anyThread(failed);
  const busy = runs.some(
    (run) => run.status === "running" || run.rows.some((row) => row.thread.busy),
  );
  const queued = runs.some((run) => run.status === "queued");
  const unread = anyThread((t) => !!t.unread);
  return (
    <div className="automation-history">
      <button
        className="thread-name"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronDown className={expanded ? "" : "fold"} />
        <span dir="auto">{title}</span>
        {unread && <i aria-label="Unread" />}
        <small>
          {runs.length} {runs.length === 1 ? "run" : "runs"}
        </small>
        {(approval || waiting || failure || busy || queued) && (
          <strong
            className={approval || waiting ? "needs-review" : failure ? "turn-failed" : undefined}
          >
            {approval && !approval.paused
              ? "Needs approval"
              : approval || waiting
                ? "Needs attention"
                : failure
                  ? "Turn failed"
                  : busy
                    ? "Running"
                    : "Queued"}
          </strong>
        )}
      </button>
      <DisclosureBody open={expanded}>
        {expanded &&
          runs.map((run) => (
            <div className="automation-run" key={run.id}>
              <time>{new Date(run.started).toLocaleString()}</time>
              {approval?.gate.runId === run.id ? (
                <button
                  className="text-action"
                  onClick={() => openWorkflowApproval(host, approval.gate)}
                >
                  {approval.paused ? approval.review : "Review approval"}
                </button>
              ) : (
                !run.rows.length && <small>{run.status}</small>
              )}
              {run.rows.map(render)}
            </div>
          ))}
      </DisclosureBody>
    </div>
  );
}

function SidebarActions({
  bookmarks,
  features,
  view,
  onPage,
  onSearch,
  workflowCount,
}: Pick<SidebarProps, "view" | "onPage" | "onSearch" | "bookmarks"> & {
  features: ReturnType<typeof useEnabledFeatures>;
  workflowCount: number;
}) {
  const { newActiveThread } = useChatActions();
  const bindings = useBindings();
  const bar = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(Infinity);
  const fixed = bookmarks ? 3 : 2;
  useLayoutEffect(() => {
    const row = bar.current!;
    const button = row.querySelector("button")!;
    function measure() {
      if (button.offsetWidth) setCapacity(Math.floor(row.clientWidth / button.offsetWidth) - fixed);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(button);
    return () => observer.disconnect();
  }, [fixed]);
  const visible = features.length > capacity ? Math.max(0, capacity - 1) : features.length;
  const extra = features.slice(visible);
  const count = workflowCount > 0 ? <b className="workflow-count">{workflowCount}</b> : null;
  const shortcuts = features.slice(0, visible).map(({ id, title, icon: Icon }) => (
    <button
      key={id}
      aria-label={id === "workflows" && count ? title + " " + workflowCount : title}
      aria-current={view === id ? "page" : undefined}
      data-tooltip={view === id && id === "contexts" ? "Close contexts" : title}
      onClick={() => onPage(id)}
    >
      <Icon />
      {id === "workflows" && count}
    </button>
  ));
  // Home gets the first available slot but sits next to New thread in tab order.
  const home = features[0]?.id === "home" ? shortcuts.shift() : null;
  return (
    <div className="shortcuts" ref={bar} role="group" aria-label="Workspace shortcuts">
      <button
        aria-label="Search"
        data-tooltip={
          bindings.search ? "Search · Full search " + menuKeys(bindings.search) : "Search"
        }
        onClick={(event) => onSearch(event.currentTarget)}
      >
        <Search />
      </button>
      {bookmarks && (
        <button
          aria-label="Bookmarks"
          aria-haspopup="dialog"
          data-tooltip={
            bindings.bookmarks
              ? "Bookmarks · Switch to last site " + menuKeys(bindings.bookmarks)
              : "Bookmarks"
          }
          aria-current={bookmarks.active ? "page" : undefined}
          onClick={bookmarks.show}
        >
          <Bookmark />
        </button>
      )}
      {shortcuts}
      {extra.length > 0 && (
        <Menu.Root>
          <Menu.Trigger
            aria-label={
              extra.some((f) => f.id === "workflows") && count
                ? "More workspace actions, Workflows " + workflowCount
                : "More workspace actions"
            }
            data-tooltip="More workspace actions"
            data-current={extra.some((f) => f.id === view)}
          >
            <Ellipsis />
            {extra.some((f) => f.id === "workflows") && count}
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content className="popup" sideOffset={4} onCloseAutoFocus={preserveNewFocus}>
              {extra.map(({ id, title, icon: Icon }) => (
                <Menu.Item
                  key={id}
                  aria-current={view === id ? "page" : undefined}
                  onSelect={() => onPage(id)}
                >
                  <Icon />
                  {title}
                  {id === "workflows" && count}
                </Menu.Item>
              ))}
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
      )}
      {home}
      <button
        aria-label="New thread"
        data-tooltip={
          bindings.newThread ? "New thread · " + menuKeys(bindings.newThread) : "New thread"
        }
        aria-keyshortcuts={bindings.newThread ? ariaKeys(bindings.newThread) : undefined}
        onClick={newActiveThread}
      >
        <SquarePen />
      </button>
    </div>
  );
}

export const Sidebar = memo(function Sidebar({
  bookmarks,
  folds,
  view,
  onChat,
  onNewProject,
  onOpenProject,
  onActivity,
  onProjectSettings,
  onClose,
  onPage,
  onSearch,
  onEdit,
  onStart,
  onOpenBeside,
  onSideChat,
  activeSide,
}: SidebarProps) {
  const host = useHost();
  const warningCount = useChats(
    (s) =>
      Number(!!s.hostWarning && !s.hostWarning.acknowledged) +
      Number(!!s.backupWarning && !s.backupWarning.acknowledged),
  );
  const { newScratch, newThread } = useChatActions();
  const dictations = useStore(dictationReviews(host).store);
  const selectedThread = useChats((s) => s.selected);
  const [resources, setResources] = useState<string>();
  const [projectMenu, setProjectMenu] = useState<string>();
  const projectFocus = useMenuFocus();
  const [removal, setRemoval] = useState<ProjectRemoval>();
  const revision = useChats((s) => s.resourceRevision);
  const snoozes = useChats((s) => s.projectSnoozes);
  const [snoozing, setSnoozing] = useState<ProjectTarget>();
  const projects = useChats((s) => s.projects);
  const features = useEnabledFeatures();
  const projectLabel = useProjectLabel("distinct");
  const icons = usePreferences((s) => s.projectIcons);
  const threads = useChats(useMemo(sidebarThreads, []));
  const folders = useChats((s) => s.projectFolders);
  const unavailable = useChats((s) => s.unavailableFolders);
  const workflows = useChats((s) => s.workflows);
  const schedules = useChats((s) => s.schedules);
  const index = useMemo(() => automationIndex(schedules, workflows), [schedules, workflows]);
  const children = useMemo(() => sideChatsByParent(threads), [threads]);
  const labels = useMemo(() => sideChatLabels(Object.entries(threads)), [threads]);
  const current = threads[selectedThread]?.sideChat ? selectedThread : activeSide;
  function renderRow({ thread, depth, label }: HistoryRow) {
    const chats = children.get(thread.id);
    const parent = (
      <ThreadItem
        key={thread.id}
        unavailable={
          unavailable?.has(thread.workspace) &&
          groups.get(owners.get(thread.workspace) ?? thread.workspace)?.root !== thread.workspace
        }
        depth={chats ? 0 : depth}
        label={label}
        thread={thread}
        onClose={onChat}
        onEdit={onEdit}
        onStart={onStart}
        onOpenBeside={onOpenBeside}
      />
    );
    if (!chats) return parent;
    return (
      <div key={thread.id} style={{ marginLeft: Math.min(depth, 5) * 10 }}>
        <SideChatGroup
          title={thread.title}
          parent={parent}
          count={chats.length}
          attention={!disconnected && chats.some(needsAttention)}
          current={chats.find((t) => t.id === current)?.id}
        >
          {chats.map((chat) => (
            <ThreadItem
              key={chat.id}
              thread={chat}
              label={labels.get(chat.id)}
              depth={0}
              onClose={onChat}
              onEdit={onEdit}
              sideCurrent={chat.id === current}
              onSideChat={onSideChat}
            />
          ))}
        </SideChatGroup>
      </div>
    );
  }
  const localFolds = useState<string[]>([]);
  const [folded, setFolded] = folds ?? localFolds;
  const [expanded, setExpanded] = useState<string>();
  const disconnected = useChats((s) => s.disconnected);
  const boards = useChats((s) => (s.disconnected ? undefined : s.pendingBoards));
  const gates = new Map<string, WaitingWorkflow>();
  for (const item of waitingWorkflows(workflows)) gates.set(item.gate.runId, item);
  const list = Object.values(threads)
    .filter(
      (t) =>
        (!t.transient || dictations[t.id]) &&
        (!t.sideChat || (!sideChatParent(threads, t) && !disconnected && needsAttention(t))),
    )
    .map((t) => (t.sideChat ? { ...t, title: labels.get(t.id)! } : t))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || threadUpdated(b) - threadUpdated(a));
  const groups = new Map<string, { root?: string; title: string; items: Thread[] }>();
  groups.set("", { title: "No Project", items: [] });
  const owners = new Map<string, string>();
  for (const folder of folders ?? []) {
    owners.set(folder.root, folder.id ?? "");
    if (folder.id && folder.primary)
      groups.set(folder.id, {
        root: folder.root,
        title: projectLabel(folder.root),
        items: [],
      });
  }
  if (!folders)
    for (const root of projects) groups.set(root, { root, title: projectLabel(root), items: [] });
  for (const item of list)
    groups.get(owners.get(item.workspace) ?? item.workspace)?.items.push(item);
  const projectFlows = new Map<string, typeof workflows>();
  if (features.some((feature) => feature.id === "workflows")) {
    for (const flow of workflows) {
      const id = owners.get(flow.root) ?? flow.root;
      const flows = projectFlows.get(id) ?? [];
      flows.push(flow);
      projectFlows.set(id, flows);
    }
  }
  const emptyArchive = !list.some((t) => t.archived);
  const asleep = (id: string) => snoozes?.[id]?.type === "snoozed";
  const section = (t: Thread) =>
    t.archived
      ? "archived"
      : needsAttention(t) || children.get(t.id)?.some(needsAttention)
        ? "active"
        : (t.organization?.type ?? (asleep(owners.get(t.workspace) ?? "") ? "snoozed" : "active"));
  const owner = current && sideChatParent(threads, threads[current]);
  const ownerSection = owner && section(owner);
  const project = owner ? (owners.get(owner.workspace) ?? owner.workspace) : "";
  const revealKey = ownerSection === "active" ? project : ownerSection + ":" + project;
  const lastSide = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!owner || !ownerSection || !current) {
      lastSide.current = undefined;
      return;
    }
    if (lastSide.current === current) return;
    lastSide.current = current;
    if ((ownerSection === "active" || ownerSection === "archived") && folded.includes(revealKey))
      setFolded(folded.filter((key) => key !== revealKey));
    if (ownerSection !== "active") setExpanded(ownerSection);
  }, [current, owner, ownerSection, revealKey, folded, setFolded]);
  const snoozed = Array.from(groups).reduce(
    (n, [id, { items }]) =>
      n + (asleep(id) ? 1 : items.filter((t) => section(t) === "snoozed").length),
    0,
  );
  const settled = list.filter((t) => section(t) === "settled").length;
  const archived = list.filter((t) => t.archived).length;
  const toggle = (key: string) => setExpanded(expanded === key ? undefined : key);
  const archiveButton = (
    <button
      className="archive-toggle archive-button"
      title="Archived"
      aria-description={String(archived)}
      aria-label="Archived"
      aria-expanded={expanded === "archived"}
      onClick={() => toggle("archived")}
    >
      <Archive aria-hidden="true" />
      {archived > 0 && <span aria-hidden="true" data-count={archived} />}
    </button>
  );
  if ((expanded === "snoozed" && !snoozed) || (expanded === "settled" && !settled))
    setExpanded(undefined);
  function flatThread(t: Thread) {
    const id = owners.get(t.workspace) ?? t.workspace;
    const parent = groups.get(id);
    const root = parent?.root ?? t.workspace;
    return (
      <ThreadItem
        key={t.id}
        thread={t}
        project={{
          title: parent?.title ?? projectLabel(root),
          icon: icons[root],
          scratch: id === "",
        }}
        unavailable={unavailable?.has(t.workspace) || unavailable?.has(root)}
        depth={0}
        label={t.sideChat ? labels.get(t.id) : undefined}
        sideCurrent={t.sideChat ? t.id === current : undefined}
        onSideChat={onSideChat}
        onClose={onChat}
        onEdit={onEdit}
        onStart={onStart}
        onOpenBeside={onOpenBeside}
      />
    );
  }
  function projectList(group: string, label: string) {
    const flat = group === "settled" || group === "snoozed";
    const grouped = group !== "active";
    return (
      <nav className="project-list" aria-label={label}>
        {!grouped && <LocalHostLabel />}
        {!grouped && !!boards?.length && (
          <ThreadList
            label="Whiteboard requests"
            empty=""
            items={boards.map(({ id, threadId, title, host, requested }) => ({
              board: id,
              threadId,
              title,
              host,
              updated: requested,
            }))}
            onOpen={onChat}
          />
        )}
        {Array.from(groups, ([id, { root, title, items }]) => {
          const rows = flat ? [] : items.filter((t) => section(t) === group);
          const sleep = snoozes?.[id];
          const sleeping = sleep?.type === "snoozed";
          const showSleep = sleeping && group === "snoozed";
          const gatesWaiting =
            sleeping && !grouped && waitingWorkflows(projectFlows.get(id) ?? []).length;
          if (!rows.length && (grouped ? !showSleep : sleeping && !gatesWaiting)) return null;
          const wakeProject = () =>
            void host.platform.remote
              .request({
                type: "setProjectSnooze",
                projectId: id,
                revision: revision!,
                change: { type: "wake" },
              })
              .catch(host.report);
          const key = grouped ? group + ":" + id : id;
          const closed = folded.includes(key);
          const attention =
            closed && !grouped && !disconnected
              ? rows.reduce(
                  (count, t) =>
                    count +
                    Number(!!needsAttention(t)) +
                    (children.get(t.id)?.filter(needsAttention).length ?? 0),
                  0,
                ) + waitingWorkflows(projectFlows.get(id) ?? []).length
              : 0;
          function startThread() {
            setFolded(folded.filter((r) => r !== id));
            if (root) newThread(root);
            else newScratch();
          }
          const active =
            items.find((t) => t.id === selectedThread && !t.archived) ??
            items.find((t) => !t.archived) ??
            items[0];
          return (
            <section key={key}>
              <div
                className="project"
                {...(root &&
                  host.platform.capabilities.manageHost &&
                  contextActions(() => setProjectMenu(key), projectFocus))}
              >
                {showSleep && root ? (
                  <div className="project-wake">
                    <span className="project-label" title={title}>
                      <ThreadProject icon={icons[root]} scratch={false} />
                      <span dir="auto">{title}</span>
                    </span>
                    <WakeTime until={sleep.until} />
                    {revision && host.platform.capabilities.manageHost && (
                      <button
                        disabled={disconnected}
                        onClick={wakeProject}
                        aria-description={title}
                      >
                        Wake now
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    title={root ?? "Each new thread gets its own folder"}
                    aria-expanded={!closed}
                    aria-description={attention ? attention + " need attention" : undefined}
                    onClick={() =>
                      setFolded(closed ? folded.filter((r) => r !== key) : [...folded, key])
                    }
                  >
                    <span className="project-label">
                      <ChevronDown className={closed ? "fold" : ""} />
                      {!root ? (
                        <Inbox />
                      ) : icons[root] ? (
                        <b aria-hidden="true">{icons[root]}</b>
                      ) : closed ? (
                        <Folder />
                      ) : (
                        <FolderOpen />
                      )}
                      <span dir="auto">{title}</span>
                      {!grouped && sleep?.type === "woke" && (
                        <small className="wake-label">Woke</small>
                      )}
                      {attention > 0 && (
                        <b className="workflow-count" aria-hidden="true">
                          {attention}
                        </b>
                      )}
                    </span>
                  </button>
                )}
                {root && host.platform.capabilities.manageHost && (
                  <Menu.Root
                    modal={false}
                    open={projectMenu === key}
                    onOpenChange={(open) => setProjectMenu(open ? key : undefined)}
                  >
                    <Menu.Trigger
                      className="icon project-more"
                      aria-label={"Project actions for " + title}
                    >
                      <Ellipsis />
                    </Menu.Trigger>
                    <Menu.Portal>
                      <Menu.Content
                        className="popup"
                        sideOffset={6}
                        align="start"
                        {...projectFocus.content}
                      >
                        <Menu.Item onSelect={startThread}>
                          <Plus />
                          New thread
                        </Menu.Item>
                        {revision && folders && (
                          <>
                            {sleep && (
                              <Menu.Item disabled={disconnected} onSelect={wakeProject}>
                                <Inbox />
                                {sleeping ? "Wake now" : "Dismiss Woke"}
                              </Menu.Item>
                            )}
                            <Menu.Item
                              disabled={disconnected}
                              onSelect={() => setSnoozing({ id, title, revision })}
                            >
                              <CalendarClock />
                              Snooze project…
                            </Menu.Item>
                          </>
                        )}
                        <FileItems root={root} path="" folder />
                        {folders && active && onActivity && (
                          <Menu.Item onSelect={() => onActivity(active.id)}>
                            <Network />
                            Project activity
                          </Menu.Item>
                        )}
                        {folders && (
                          <Menu.Item onSelect={() => setResources(id)}>
                            <Link2 />
                            Linked resources
                          </Menu.Item>
                        )}
                        {folders && root && onProjectSettings && (
                          <Menu.Item onSelect={() => onProjectSettings(id)}>
                            <Settings2 />
                            Project settings
                          </Menu.Item>
                        )}
                        {folders && revision && (
                          <>
                            <Menu.Separator />
                            <Menu.Item
                              className="danger"
                              onSelect={() => setRemoval({ id, title, root, revision })}
                            >
                              <Folder />
                              Remove project
                            </Menu.Item>
                          </>
                        )}
                      </Menu.Content>
                    </Menu.Portal>
                  </Menu.Root>
                )}
                {!grouped && root && folders && active && onActivity && (
                  <IconButton
                    icon={Network}
                    title={"Project activity in " + title}
                    run={() => onActivity(active.id)}
                  />
                )}
                {!grouped && root && folders && host.platform.capabilities.manageHost && (
                  <IconButton
                    title={"Linked resources in " + title}
                    icon={Link2}
                    run={() => setResources(id)}
                  />
                )}
                {!grouped && (
                  <IconButton icon={Plus} title={"New thread in " + title} run={startThread} />
                )}
              </div>
              {root && unavailable?.has(root) && (
                <small className="folder-warning" title={root}>
                  <FolderX aria-hidden="true" />
                  Folder unavailable
                </small>
              )}
              {!flat && (
                <DisclosureBody open={!closed}>
                  {automationHistory(
                    nestedThreads(rows),
                    index,
                    grouped ? undefined : projectFlows.get(id),
                  ).map((item) =>
                    "runs" in item ? (
                      <RunHistory
                        key={item.key}
                        history={item}
                        sideChats={children}
                        gates={gates}
                        selected={
                          sideChatParent(threads, threads[selectedThread])?.id ?? selectedThread
                        }
                        activeSide={current}
                        render={renderRow}
                      />
                    ) : (
                      renderRow(item)
                    ),
                  )}
                </DisclosureBody>
              )}
            </section>
          );
        })}
        {flat &&
          list.map(
            (t) =>
              section(t) === group && (
                <Fragment key={t.id}>
                  {flatThread(t)}
                  {children.get(t.id)?.map(flatThread)}
                </Fragment>
              ),
          )}
        {!grouped && <LinkedProjects />}
        {group === "archived" && !list.some((t) => t.archived) && (
          <p className="empty-hint">No archived threads</p>
        )}
      </nav>
    );
  }
  return (
    <aside
      className="sidebar"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing ||
          !event.currentTarget.contains(event.target as Node)
        )
          return;
        event.preventDefault();
        if (expanded) setExpanded(undefined);
        else onClose?.();
      }}
    >
      {snoozing && <ProjectSnoozeDialog project={snoozing} close={() => setSnoozing(undefined)} />}
      {removal && <RemoveProject project={removal} close={() => setRemoval(undefined)} />}
      {resources && groups.has(resources) && (
        <ProjectResources
          key={resources}
          projectId={resources}
          title={groups.get(resources)!.title}
          close={() => setResources(undefined)}
        />
      )}
      <div className="brand">
        <picture>
          <source media="(max-resolution: 1.5dppx)" srcSet={smallLogo} />
          <img src={logo} alt="" width="26" height="26" />
        </picture>
        tuki
        {onClose && <IconButton icon={X} title="Close sidebar" run={onClose} />}
      </div>
      <SidebarActions
        bookmarks={bookmarks}
        features={features}
        view={view}
        onPage={onPage}
        onSearch={onSearch}
        workflowCount={gates.size}
      />
      {bookmarks && bookmarks.items.some((item) => item.pinned) && (
        <div className="pinned-sites" role="group" aria-label="Pinned bookmarks">
          {bookmarks.items
            .filter((item) => item.pinned)
            .map((item) => (
              <button
                key={item.id}
                className="icon"
                aria-label={item.name}
                title={item.name}
                aria-current={bookmarks.active === item.id ? "page" : undefined}
                onClick={() => bookmarks.launch(item.id)}
              >
                {item.icon ? <img width="18" height="18" alt="" src={item.icon} /> : <Globe />}
              </button>
            ))}
        </div>
      )}
      <div className="viewer-edits">
        <ViewerEdits />
      </div>
      <div className="projects-head">
        <span>Projects</span>
        <MarkAllRead />
        {onNewProject && <IconButton icon={FolderPlus} title="New project" run={onNewProject} />}
        {host.platform.capabilities.manageHost && (
          <IconButton icon={FolderOpen} title="Open project" run={onOpenProject} />
        )}
      </div>
      {projectList("active", "Projects")}
      <div className="archive-section">
        {(
          [
            ["snoozed", "Snoozed", snoozed],
            ["settled", "Settled", settled],
            ["archived", "Archived", archived],
          ] as const
        ).map(([key, label, count]) =>
          count > 0 || expanded === key ? (
            <DisclosureBody key={key} open={expanded === key}>
              {() => projectList(key, label)}
            </DisclosureBody>
          ) : null,
        )}
        <ThreadViews snoozed={snoozed} settled={settled} selected={expanded} toggle={toggle}>
          {archived || snoozed || settled ? archiveButton : null}
        </ThreadViews>
      </div>
      <div className="sidebar-foot">
        {host.platform.capabilities.manageHost && (
          <button
            className="text-action settings-link"
            data-tooltip="Open settings"
            aria-description={
              warningCount
                ? warningCount + " unacknowledged warning" + (warningCount === 1 ? "" : "s")
                : undefined
            }
            onClick={() => onPage("settings")}
          >
            <Settings2 />
            Settings
            {warningCount > 0 && (
              <span className="warning-count" aria-hidden>
                {warningCount}
              </span>
            )}
          </button>
        )}
        {emptyArchive && !snoozed && !settled && (
          <button
            className="icon archive-empty"
            aria-label="Archived"
            title="Archived"
            aria-expanded={expanded === "archived"}
            onClick={() => setExpanded(expanded === "archived" ? undefined : "archived")}
          >
            <Archive />
          </button>
        )}
        {host.platform.pairedHost && (
          <>
            <DeviceNotifications />
            <span className="workspace-host" title={host.platform.pairedHost.origin}>
              {new URL(host.platform.pairedHost.origin).host}
            </span>
            <Dialog.Trigger
              className="icon"
              title="Disconnect this device"
              aria-label="Disconnect this device"
            >
              <LogOut />
            </Dialog.Trigger>
          </>
        )}
        {host.platform.capabilities.manageHost && (
          <IconButton
            icon={ChartNoAxesCombined}
            title="Usage"
            tooltip="View usage"
            run={() => onPage("usage")}
          />
        )}
        {host.platform.updates && <UpdateButton updates={host.platform.updates} />}
      </div>
    </aside>
  );
});
