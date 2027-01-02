import { ThreadProject, ThreadViews, type ThreadView } from "../app/ThreadViews";
import { ThreadDialog, ThreadUndo } from "../app/ThreadDialog";
import { SwipeSettle } from "./SwipeSettle";
import { projectActivity } from "../model/activity";
import { DeviceNotifications } from "../preferences/DeviceNotifications";
import { StreamingMode } from "../preferences/StreamingMode";
import { conversationTitle, sideChatLabels } from "../model/chatLabels";
import { recoverable } from "../host/recovery";
import { SideChatGroup } from "../app/SideChatGroup";
import { sideChatParent, sideChatsByParent } from "../model/sideChats";
import { primaryRoot } from "../model/projects";
import { ScheduleRuns } from "../app/ScheduleRuns";
import { runLabel, scheduleRows } from "../model/automationHistory";
import {
  Fragment,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
} from "react";
import { RelativeTime, WakeTime } from "../app/RelativeTime";
import { hasWork, hasDraft, threadUpdated, type Thread } from "../model/model";
import { Timeline, type TranscriptJump } from "../chat/Timeline";
import {
  ArrowLeft,
  Check,
  Ellipsis,
  FileDiff,
  GitFork,
  House,
  List,
  MessagesSquare,
  Pin,
  Plus,
  ScanLine,
  X,
  Watch,
  Volume2,
  Square,
  Activity,
} from "lucide-react";
import { usePhoneBack } from "./usePhoneBack";
import { disconnectWarning, useDisconnect } from "./useDisconnect";
import { failed, needsAttention } from "../model/attention";
import { MarkAllRead, useAttentionCount } from "../app/AttentionList";
import { ThreadAccount } from "../agents/ThreadAccount";
import { WorkspacePanel } from "../workspace";
import { activity, activityTitle } from "../model/activity";
import { useChats, useChatActions } from "../chat/store";
import { basename, exportMarkdown } from "../chat/history";
import { useAppearance } from "../preferences/appearance";
import {
  usePreferences,
  useProjectIcon,
  useProjectChoices,
  useProjectLabel,
} from "../preferences/store";
import { useButtonTooltips } from "../app/useButtonTooltips";
import { useThreadVisits } from "../app/useThreadVisits";
import { browserName } from "./browserName";
import { pairingLink, loopback } from "./phoneLink";
import mark from "../marks/tuki.svg";
import { ExpiryWarning, renewal } from "./Expiry";
import { useHost } from "../host/host";
import { HostSwitcher, HostPicker, ViewerEdits } from "../host/HostSwitcher";
import { LinkedProjects, LocalHostLabel } from "../host/LinkedProjects";
import { useProviderName } from "../agents/agents";
import { Command } from "cmdk";
import { MessageSearch } from "../app/MessageSearch";

const Home = recoverable(async () => ({ default: (await import("../app/Home")).Home }));
const Chat = recoverable(async () => ({ default: (await import("../app/WorkArea")).Chat }));

function phoneTitle(t: Thread) {
  if (!t.noHistory || t.title !== "New thread") return t.title;
  return hasDraft(t) ? "Draft · " + (t.draft.trim().slice(0, 60) || "Attachments") : "Empty draft";
}

type PairProps = {
  value: string;
  error?: string;
  notice?: string;
  browser: boolean;
  connect: (value: string, name: string) => Promise<void>;
  scan?: () => Promise<string>;
};

export function PairPhone(props: PairProps) {
  useButtonTooltips();
  const [value, setValue] = useState(props.value);
  const [name, setName] = useState(() =>
    props.browser
      ? browserName(navigator.userAgent, crypto.randomUUID().slice(0, 4).toUpperCase())
      : "My phone",
  );
  const [error, setError] = useState(props.error);
  const [pending, setPending] = useState<"scan" | "connect">();
  const busy = !!pending;
  const link = pairingLink(value, props.browser);
  const local = props.browser && loopback(location.origin);
  async function run(scan?: () => Promise<string>) {
    if (busy || (!scan && (!link || !name.trim()))) return;
    setPending(scan ? "scan" : "connect");
    setError("");
    try {
      if (scan) {
        const code = await scan();
        if (code) setValue(code);
      } else await props.connect(value, name.trim());
    } catch (e) {
      setError(
        scan
          ? "Could not scan. Check camera access or paste the link."
          : String(e).replace(/^Error: /, ""),
      );
    } finally {
      setPending(undefined);
    }
  }
  return (
    <main className="pair-phone">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <img width="56" height="56" src={mark} alt="Tuki" />
        <h1>Pair with your computer</h1>
        {props.notice && <p role="status">{props.notice}</p>}
        <p>
          Open <strong>Settings → Clients</strong> in Tuki Desktop
          {local ? " on this computer" : " on the host or an authorized linked computer"}. Choose{" "}
          <strong>
            {local ? "Pair local browser" : props.browser ? "Pair web browser" : "Pair a phone"}
          </strong>{" "}
          or run{" "}
          <code>
            {local ? "tuki pair --local" : props.browser ? "tuki pair --workspace" : "tuki pair"}
          </code>{" "}
          on the host. Paste the one-use link below within five minutes.
        </p>
        {props.scan && (
          <button
            type="button"
            className="soft-btn"
            disabled={busy}
            onClick={() => void run(props.scan)}
          >
            <ScanLine />
            {pending === "scan" ? "Scanning…" : "Scan QR code"}
          </button>
        )}
        <label>
          Private pairing link
          <input
            type="password"
            readOnly={busy}
            autoComplete="off"
            placeholder="Paste link"
            value={value}
            onChange={(e) => {
              setValue(e.target.value.trim());
              setError("");
            }}
          />
        </label>
        {value && !link && (
          <p role="alert">
            Use the complete link from your computer{props.browser ? " for this site" : ""}.
          </p>
        )}
        <label>
          Device name
          <input
            readOnly={busy}
            autoComplete="off"
            dir="auto"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {link && (
          <p>
            Only connect if you recognize <strong>{link.origin}</strong>. This device can read chats
            and direct agents to run commands on your computer.
            {props.browser &&
              " A workspace link also allows file edits, Git changes and, if enabled, terminal access."}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <button className="soft-btn pair-action" disabled={!link || !name.trim() || busy}>
          {pending === "connect" ? "Connecting…" : "Pair device"}
        </button>
        <button
          type="button"
          disabled={busy}
          className="text-action"
          onClick={() => location.reload()}
        >
          Try reconnecting
        </button>
      </form>
    </main>
  );
}

export interface PhoneCompanion {
  enabled(): boolean;
  share(enabled: boolean): Promise<void>;
  speak(text: string): Promise<void>;
  interrupt(): Promise<void>;
}

function PhoneTools({ companion }: { companion: PhoneCompanion }) {
  const host = useHost();
  const [sharing, setSharing] = useState(companion.enabled);
  const [pending, setPending] = useState(false);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const disconnected = useChats((s) => s.disconnected);
  const last = useChats((s) =>
    s.chats[s.selected]?.entries.findLast((entry) => entry.type === "agent" && entry.text.trim()),
  );
  useEffect(() => {
    function suspend() {
      ++generation.current;
      setReading(false);
    }
    window.addEventListener("tuki-suspend", suspend);
    return () => {
      window.removeEventListener("tuki-suspend", suspend);
      ++generation.current;
      void companion.interrupt();
    };
  }, [companion]);

  async function read(text?: string) {
    const current = ++generation.current;
    setReading(true);
    setError("");
    try {
      if (text === undefined) {
        const { threads, projectFolders, projectSnoozes } = host.chats.getState();
        const { running, waiting, completed, recent } = activity(
          projectActivity(threads, projectFolders, projectSnoozes),
        );
        text = [
          `${running} running. ${waiting} awaiting input. ${completed} finished.`,
          ...recent
            .filter((t) => t.busy || t.waiting)
            .slice(0, 5)
            .map((t) => `${activityTitle(t)}. ${t.waiting ? "Needs attention" : "Running"}.`),
        ].join(" ");
      }
      await companion.speak(text);
    } catch {
      if (current === generation.current)
        setError("Could not read aloud. Check your speech settings.");
    } finally {
      if (current === generation.current) setReading(false);
    }
  }
  async function toggle() {
    setPending(true);
    setError("");
    try {
      await companion.share(!sharing);
    } catch {
      setError("Could not update watch access. Try again.");
    } finally {
      setSharing(companion.enabled());
      setPending(false);
    }
  }
  return (
    <>
      {reading ? (
        <button
          onClick={() => {
            ++generation.current;
            void companion.interrupt();
            setReading(false);
          }}
        >
          <Square />
          Stop reading
        </button>
      ) : (
        <>
          <button
            disabled={!last || disconnected}
            onClick={() => {
              if (last?.type === "agent") void read(last.text);
            }}
          >
            <Volume2 />
            Read latest reply
          </button>
          <button disabled={disconnected} onClick={() => void read()}>
            <Activity />
            Read activity summary
          </button>
        </>
      )}
      <button
        aria-pressed={sharing}
        disabled={pending || (!sharing && disconnected)}
        aria-describedby="watch-access"
        onClick={() => void toggle()}
      >
        <Watch />
        <span>Watch and widgets</span>
        {pending ? "Updating…" : sharing ? "On" : "Off"}
      </button>
      <p className="phone-access" id="watch-access">
        Your paired watch can read conversations, send messages and answer requests, even while this
        phone is locked. Tuki keeps a copy of this pairing that needs no unlock until you turn this
        off. Widgets and Live Activities show counts only.
      </p>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

type Screen = "home" | "threads" | "changes" | "menu" | "forget" | "chat" | "timeline";
type PhoneProps = {
  browser?: boolean;
  origin: string;
  expires?: number;
  forget: () => Promise<void>;
  companion?: PhoneCompanion;
};
export function Phone({ forget, ...props }: PhoneProps) {
  const disconnect = useDisconnect(forget);
  return (
    <HostSwitcher>
      <PhoneWorkspace {...props} disconnect={disconnect} />
    </HostSwitcher>
  );
}

// Keep the same focused button across screen changes. Only the badge
// needs to redraw when another thread changes in the background.
function NavigationButton({
  selected,
  onClick,
  expanded,
}: {
  selected?: string;
  onClick: () => void;
  expanded?: boolean;
}) {
  const others = useAttentionCount(selected !== undefined, selected);
  if (selected === undefined)
    return (
      <button className="icon" aria-label="Back to chat" onClick={onClick}>
        <ArrowLeft />
      </button>
    );
  return (
    <button
      className="icon thread-count"
      aria-label="Threads"
      aria-expanded={expanded}
      aria-description={others ? others + " need attention" : undefined}
      onClick={onClick}
    >
      <List />
      {others > 0 && <b>{others}</b>}
    </button>
  );
}

function PhoneWorkspace({
  origin,
  expires,
  disconnect,
  companion,
  browser = false,
}: Omit<PhoneProps, "forget"> & { disconnect: ReturnType<typeof useDisconnect> }) {
  const host = useHost();
  const {
    cancelHistoryAction,
    dismissError,
    onNavigate,
    withHistory,
    setUnread,
    setOrganization,
    newScratch,
  } = useChatActions();
  useAppearance();
  useButtonTooltips();
  const profiler = usePreferences((s) => s.labThreadProfiler);
  const leaving = browser && disconnect.pending;
  const [screen, setScreen] = useState<Screen>(leaving ? "forget" : "chat");
  useLayoutEffect(() => {
    if (screen === "menu") return cancelHistoryAction;
  }, [screen, cancelHistoryAction]);
  const [wide, setWide] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWide(entry!.contentRect.width >= 768));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  if (wide && screen === "threads") {
    setScreen("chat");
    setCollapsed(false);
  }
  const openChat = useCallback(() => setScreen("chat"), []);
  const openHome = useCallback(() => setScreen("home"), []);
  const visits = useThreadVisits(screen === "chat", openChat);
  const home = usePreferences((s) => s.labHome);
  if ((!profiler && screen === "timeline") || (!home && screen === "home")) setScreen("chat");
  const [settling, setSettling] = useState<Thread>();
  const [finding, find] = useState(false);
  const [jump, setJump] = useState<TranscriptJump>();
  const clearJump = useCallback(() => setJump(undefined), []);
  const jumpToEntry = useCallback((target: TranscriptJump) => {
    find(false);
    setJump(target);
    setScreen("chat");
  }, []);
  const closeSearch = useCallback(() => find(false), []);
  const selected = useChats((s) => s.selected);
  const thread = useChats((s) => s.threads[selected]);
  const sideTitle = useChats((s) =>
    thread?.sideChat ? conversationTitle(s.threads, thread) : undefined,
  );
  const parentTitle = useChats((s) =>
    thread?.sideChat && thread.parentId ? s.threads[thread.parentId]?.title : undefined,
  );
  const chat = useChats((s) => s.chats[selected]);
  const loadingHistory = useChats((s) => s.loadingHistory?.has(selected));

  const screenDepth = screen === "forget" ? 2 : screen === "chat" ? 0 : 1;
  usePhoneBack(browser, screenDepth + (finding ? 1 : 0), leaving);
  const projectFolders = useChats((s) => s.projectFolders);
  const error = useChats((s) => s.error);
  const disconnected = useChats((s) => s.disconnected);
  const folder = projectFolders?.find((f) => f.root === thread?.workspace);
  const label = useProjectLabel("compact");
  const icon = useProjectIcon();
  const project = (root: string) => [icon(root), label(root)].filter(Boolean).join(" ");
  useEffect(() => {
    setScreen((current) => (current === "home" || current === "forget" ? current : "chat"));
    find(false);
  }, [selected]);
  useEffect(() => {
    if (disconnected || chat?.historyStart || chat?.historyLater) find(false);
  }, [disconnected, chat?.historyStart, chat?.historyLater]);
  useEffect(() => {
    function back(e: Event) {
      if (e.defaultPrevented) return;
      if (leaving) return e.preventDefault();
      if (screen === "forget") setScreen("menu");
      else if (screen !== "chat") setScreen("chat");
      else if (finding) find(false);
      else return;
      e.preventDefault();
    }
    function reveal() {
      if (leaving) return;
      setScreen("chat");
      find(false);
    }
    const stop = onNavigate((id) => {
      if (id && id === selected) reveal();
    });
    window.addEventListener("tuki-back", back);
    window.addEventListener("tuki-show-chat", reveal);
    return () => {
      stop();
      window.removeEventListener("tuki-back", back);
      window.removeEventListener("tuki-show-chat", reveal);
    };
  }, [screen, finding, selected, onNavigate, leaving]);
  if (!thread || !chat) return <p role="status">{error ?? "Opening Tuki…"}</p>;
  const action = (next: Screen) => () => {
    if (next === "threads" && wide) return setCollapsed(!collapsed);
    setScreen(next);
  };
  const historyDisabled = !chat.entries.length || loadingHistory || !!disconnected;
  const inChat = screen === "chat";
  const split = wide && inChat && !collapsed;
  const showThreads = split || screen === "threads";
  const labels = {
    chat: sideTitle ?? thread.title,
    home: "Home",
    threads: "Threads",
    changes: "Changes",
    timeline: "Timeline",
    menu: "Thread options",
    forget: "Disconnect this device?",
  };
  return (
    <div ref={measure} className="center phone" data-split={split}>
      {visits.preview}
      <header className="topbar">
        {!leaving && (
          <NavigationButton
            selected={inChat ? selected : undefined}
            expanded={wide ? split : undefined}
            onClick={action(inChat ? "threads" : "chat")}
          />
        )}
        {!leaving && <HostPicker />}
        <div className="phone-title">
          {inChat && (
            <div className="phone-project">
              <small dir="auto">
                {project(thread.workspace)}
                {parentTitle && <> · {parentTitle}</>}
              </small>
              <ThreadAccount provider={thread.provider} />
            </div>
          )}
          <strong dir="auto">{labels[screen]}</strong>
        </div>
        {screen === "threads" && (
          <>
            {home && (
              <button className="icon" aria-label="Home" onClick={openHome}>
                <House />
              </button>
            )}
            <MarkAllRead />
            <button className="icon" aria-label="New thread" onClick={() => newScratch()}>
              <Plus />
            </button>
          </>
        )}
        {inChat && (
          <>
            {folder?.kind !== "scratch" && (
              <button className="icon" aria-label="Changes" onClick={action("changes")}>
                <FileDiff />
              </button>
            )}
            <button className="icon" aria-label="Thread options" onClick={action("menu")}>
              <Ellipsis />
            </button>
          </>
        )}
      </header>
      <div className="phone-alerts">
        <ExpiryWarning expires={expires} visible={inChat} />
        {(error || disconnected) && (
          <div className="error-strip" role="alert">
            {error ?? "Reconnecting…"}
            {!disconnected && (
              <button aria-label="Dismiss" className="icon" onClick={dismissError}>
                <X />
              </button>
            )}
          </div>
        )}
      </div>
      {settling && (
        <ThreadDialog
          key={settling.id}
          selection={{ type: "settle", thread: settling }}
          close={() => setSettling(undefined)}
        />
      )}
      {showThreads && (
        <ThreadList
          onHome={openHome}
          split={split}
          onChat={openChat}
          onJump={jumpToEntry}
          onSettle={setSettling}
          pending={!!settling}
        />
      )}
      {!showThreads && <ThreadUndo />}
      {screen === "home" && (
        <Suspense fallback={<p className="empty-hint">Opening Home…</p>}>
          <Home onChat={action("chat")} />
        </Suspense>
      )}
      {screen === "menu" && (
        <div className="phone-list">
          {!thread.transient && (
            <button disabled={disconnected} onClick={() => void setUnread(thread)}>
              {thread.unread ? "Mark as read" : "Mark as unread"}
            </button>
          )}
          {!thread.sideChat &&
            !thread.transient &&
            !thread.archived &&
            thread.organizationRevision &&
            (thread.organization?.type === "settled" ? (
              <button
                disabled={disconnected}
                onClick={() =>
                  void setOrganization(thread, { type: "active" }).then(openChat, host.report)
                }
              >
                Reopen
              </button>
            ) : (
              !thread.organization && (
                <button
                  disabled={disconnected || thread.busy || thread.waiting || !!settling}
                  onClick={() => {
                    setSettling(thread);
                    openChat();
                  }}
                >
                  Settle
                </button>
              )
            ))}
          {visits.previous && <button onClick={visits.previous}>Previous thread</button>}
          <button
            disabled={historyDisabled}
            onClick={() =>
              withHistory(selected, () => {
                find(true);
                setScreen("chat");
              })
            }
          >
            Find in thread
          </button>
          {profiler && <button onClick={action("timeline")}>Timeline</button>}
          <button
            disabled={historyDisabled}
            onClick={() =>
              withHistory(
                selected,
                (c) => void exportMarkdown(host, thread, c.entries).catch(host.report),
              )
            }
          >
            Share conversation
          </button>
          <div className="phone-history" role="status" aria-label="Conversation history">
            {loadingHistory && "Loading earlier messages…"}
          </div>
          {!host.id && companion && <PhoneTools companion={companion} />}
          <StreamingMode />
          {!host.id && <DeviceNotifications text screenReaderOnly={!browser} />}
          <small>{origin}</small>
          {expires && (
            <small>
              Browser access expires {new Date(expires).toLocaleString()}. {renewal}
            </small>
          )}
          <button
            onClick={() => {
              disconnect.reset();
              setScreen("forget");
            }}
          >
            Disconnect this device
          </button>
        </div>
      )}
      {screen === "forget" && (
        <div className="phone-list phone-disconnect">
          <p>{disconnectWarning}</p>
          <p>You’ll need a new pairing link to reconnect to {origin}.</p>
          {disconnect.pending && <p role="status">Waiting for your computer to confirm.</p>}
          {disconnect.error && <p role="alert">{disconnect.error}</p>}
          <button className="danger" disabled={disconnect.pending} onClick={disconnect.confirm}>
            {disconnect.label}
          </button>
          <button disabled={disconnect.pending} onClick={action("chat")}>
            Cancel
          </button>
        </div>
      )}
      {screen === "timeline" && (
        <Timeline key={selected} threadId={selected} onJump={jumpToEntry} />
      )}
      {screen === "changes" && <WorkspacePanel root={thread.workspace} tab="changes" />}
      <div hidden={!inChat} className="phone-chat">
        <Suspense
          fallback={
            <p className="empty-hint" role="status">
              Opening chat…
            </p>
          }
        >
          <Chat
            key={selected}
            visible={inChat}
            onReview={folder?.kind === "scratch" ? undefined : action("changes")}
            jump={jump}
            onJumped={clearJump}
            thread={thread}
            chat={chat}
            closeSearch={finding ? closeSearch : undefined}
          />
        </Suspense>
      </div>
    </div>
  );
}

// Streaming updates to the selected chat should not sort every thread again.
const ThreadList = memo(function ThreadList({
  onChat,
  onHome,
  split,
  onSettle,
  pending,
  onJump,
}: {
  onJump: (target: TranscriptJump) => void;
  onChat: () => void;
  onHome: () => void;
  split: boolean;
  onSettle: (thread: Thread) => void;
  pending: boolean;
}) {
  const { newScratch, newThread, revealThread, selectMessage, selectThread } = useChatActions();
  const providerName = useProviderName();
  const home = usePreferences((s) => s.labHome);
  const selected = useChats((s) => s.selected);
  const projects = useProjectChoices();
  const projectFolders = useChats((s) => s.projectFolders);
  const threads = useChats((s) => s.threads);
  const [view, setView] = useState<ThreadView>();
  const offline = useChats((s) => s.disconnected);
  const [search, setSearch] = useState("");
  const [messages, setMessages] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const snoozes = useChats((s) => s.projectSnoozes);
  const foldersByRoot = new Map(projectFolders?.map((f) => [f.root, f]));
  const projectAsleep = (root: string) => {
    const id = foldersByRoot.get(root)?.id;
    return !!id && snoozes?.[id]?.type === "snoozed";
  };
  const current = threads[selected];
  const label = useProjectLabel("compact");
  const icon = useProjectIcon();
  const project = (root: string) => [icon(root), label(root)].filter(Boolean).join(" ");
  const labels = sideChatLabels(Object.entries(threads));
  const title = (t: Thread) => labels.get(t.id) ?? phoneTitle(t);
  const groups = sideChatsByParent(threads);
  const selectedParent = sideChatParent(threads, current)?.id;
  const matches = (t: Thread) =>
    (title(t) + " " + label(t.workspace) + " " + basename(t.workspace))
      .toLowerCase()
      .includes(search.toLowerCase());
  const attention = (t: Thread) => !!needsAttention(t) || !!groups.get(t.id)?.some(needsAttention);
  const visible = !messages
    ? Object.values(threads)
        .filter(
          (t) =>
            !t.archived &&
            !sideChatParent(threads, t) &&
            (!t.transient || t.id === selected) &&
            (groups.has(t.id) ||
              needsAttention(t) ||
              hasWork(t) ||
              t.pinned ||
              t.organization ||
              t.title !== "New thread" ||
              t.id === selected) &&
            (matches(t) || groups.get(t.id)?.some(matches)),
        )
        .sort(
          (a, b) =>
            Number(!!b.waiting) - Number(!!a.waiting) ||
            Number(attention(b)) - Number(attention(a)) ||
            Number(!!b.pinned) - Number(!!a.pinned) ||
            threadUpdated(b) - threadUpdated(a),
        )
    : [];
  const rowsByView: { active: Thread[]; snoozed: Thread[]; settled: Thread[] } = {
    active: [],
    snoozed: [],
    settled: [],
  };
  const sleeping = new Set(
    projectFolders
      ?.filter(
        (f) =>
          f.primary &&
          f.id &&
          snoozes?.[f.id]?.type === "snoozed" &&
          project(f.root).toLowerCase().includes(search.toLowerCase()),
      )
      .map((f) => f.id),
  );
  let snoozed = 0;
  for (const t of visible) {
    const inherited = projectAsleep(t.workspace);
    const group = attention(t)
      ? "active"
      : (t.organization?.type ?? (inherited ? "snoozed" : "active"));
    rowsByView[group].push(t);
    if (group === "snoozed" && !inherited) snoozed++;
  }
  const count = snoozed + sleeping.size;
  const selectedView = search || messages ? undefined : view;
  if (selectedView && !(selectedView === "snoozed" ? count : rowsByView.settled.length))
    setView(undefined);
  const threadButton = (t: Thread, mode?: "run" | "flat") => (
    <button
      key={t.id}
      aria-current={t.id === selected}
      title={mode === "flat" ? label(t.workspace) : undefined}
      onClick={() => {
        if (t.id === selected) onChat();
        revealThread(t.id);
      }}
    >
      {mode === "flat" && (
        <ThreadProject
          icon={icon(primaryRoot(projectFolders, t.workspace))}
          scratch={foldersByRoot.get(t.workspace)?.kind === "scratch"}
        />
      )}
      <span>
        <strong dir="auto">
          {t.sideChat && <MessagesSquare aria-hidden="true" />}
          {title(t)}
        </strong>
        {t.organization?.type === "settled" && t.settledReason && (
          <small className="thread-info">{t.settledReason}</small>
        )}
        {mode === "run" && <small className="thread-info">{runLabel(t)}</small>}
        <small className="thread-info">
          <bdi>{mode === "flat" ? label(t.workspace) : project(t.workspace)}</bdi> ·{" "}
          <bdi>{providerName(t.provider)}</bdi>
          {t.waiting
            ? " · Needs attention"
            : failed(t)
              ? " · Turn failed"
              : t.busy
                ? " · Working"
                : ""}
        </small>
      </span>
      {t.wokeAt && !t.organization && <small className="wake-label">Woke</small>}
      {t.organization?.type === "snoozed" ? (
        <WakeTime until={t.organization.until} />
      ) : (
        mode !== "run" && <RelativeTime timestamp={threadUpdated(t)} />
      )}
      {t.unread && <i aria-label="Unread" />}
      {t.forkOrigin && <GitFork aria-label="Fork" role="img" />}
      {t.pinned && <Pin aria-label="Pinned" />}
      {t.id === selected && <Check />}
    </button>
  );
  const family = (t: Thread, run = false) => {
    const chats = groups.get(t.id);
    const button = threadButton(t, run ? "run" : undefined);
    const canSettle =
      !offline &&
      !t.archived &&
      !t.sideChat &&
      !t.transient &&
      !t.busy &&
      !attention(t) &&
      !t.organization &&
      !!t.organizationRevision &&
      !projectAsleep(t.workspace);
    const parent = canSettle ? (
      <SwipeSettle key={t.id} settle={pending ? undefined : () => onSettle(t)}>
        {button}
      </SwipeSettle>
    ) : (
      button
    );
    if (!chats) return parent;
    const shown = matches(t) ? chats : chats.filter(matches);
    return (
      <SideChatGroup
        key={t.id}
        parent={parent}
        title={title(t)}
        count={shown.length}
        attention={shown.some(needsAttention)}
        current={search || chats.find((chat) => chat.id === selected)?.id}
      >
        {shown.map((chat) => threadButton(chat))}
      </SideChatGroup>
    );
  };
  return (
    <nav className="phone-directory" aria-label="Threads">
      <div className="phone-list">
        {split && (
          <div className="phone-actions">
            <button onClick={() => newScratch()}>
              <Plus />
              New thread
            </button>
            {home && (
              <button onClick={onHome}>
                <House />
                Home
              </button>
            )}
            <MarkAllRead />
          </div>
        )}
        <ViewerEdits />
        <Command shouldFilter={false} label="Search threads" className="phone-search">
          <div className="row">
            {messages ? (
              <Command.Input
                ref={input}
                dir="auto"
                aria-label="Search threads and messages"
                placeholder="Search messages…"
                value={search}
                onValueChange={setSearch}
              />
            ) : (
              <input
                ref={input}
                dir="auto"
                type="search"
                aria-label="Search threads"
                placeholder="Search threads"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            )}
            <button
              className="soft-btn message-filter"
              disabled={!current && !messages}
              aria-pressed={messages}
              onKeyDown={(event) => event.stopPropagation()}
              onClick={() => {
                setMessages(!messages);
                requestAnimationFrame(() => input.current?.focus());
              }}
            >
              Messages
            </button>
          </div>
          {messages && current && (
            <MessageSearch
              threadId={selected}
              root={current.workspace}
              query={search}
              choose={(match) => void selectMessage(match, onJump)}
              openThread={(id) => void selectThread(id, onChat)}
            />
          )}
        </Command>
        {!messages && (
          <>
            {!selectedView && projects.length > 0 && (
              <label>
                New thread in project
                <select
                  value=""
                  onChange={(e) => {
                    if (e.target.value) newThread(e.target.value);
                  }}
                >
                  <option value="">Choose a project</option>
                  {projects.map((p) => (
                    <option dir="auto" key={p} value={p}>
                      {project(p)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <LocalHostLabel search={search} />
            {projectFolders?.map((f) => {
              const state = f.primary && f.id ? snoozes?.[f.id] : undefined;
              return state &&
                (search ||
                  (state.type === "snoozed" ? selectedView === "snoozed" : !selectedView)) &&
                project(f.root).toLowerCase().includes(search.toLowerCase()) ? (
                <div key={f.root} className="project-wake">
                  <span>
                    {project(f.root)} · {state.type === "woke" ? "Woke" : "Project snoozed"}
                  </span>
                  {state.type === "snoozed" && <WakeTime until={state.until} />}
                </div>
              ) : null;
            })}
            {(["active", "snoozed", "settled"] as const).map((group) => {
              if (!search && group !== (selectedView ?? "active")) return null;
              const rows = rowsByView[group];
              if (!rows.length) return null;
              return (
                <div className="phone-threads" key={group}>
                  {group !== "active" && <h2>{group === "settled" ? "Settled" : "Snoozed"}</h2>}
                  {group !== "active"
                    ? rows.map((t) => (
                        <Fragment key={t.id}>
                          {threadButton(t, "flat")}
                          {groups
                            .get(t.id)
                            ?.map(
                              (chat) => (matches(t) || matches(chat)) && threadButton(chat, "flat"),
                            )}
                        </Fragment>
                      ))
                    : scheduleRows(
                        rows,
                        (root) => primaryRoot(projectFolders, root),
                        (t) =>
                          selectedParent === t.id ||
                          (!!search && groups.has(t.id)) ||
                          !!groups.get(t.id)?.some(needsAttention),
                      ).map((t) =>
                        t.scheduleRuns && t.scheduleRuns.length > 1 ? (
                          <ScheduleRuns
                            key={t.id}
                            title={t.title}
                            runs={t.scheduleRuns}
                            project={project(t.workspace)}
                            renderRun={(thread) => family(thread, true)}
                          />
                        ) : (
                          family(t)
                        ),
                      )}
                </div>
              );
            })}
            {!selectedView && <LinkedProjects search={search} />}
          </>
        )}
      </div>
      <ThreadUndo />
      {!messages && !search && (
        <ThreadViews
          snoozed={count}
          settled={rowsByView.settled.length}
          selected={selectedView}
          toggle={(v) => setView(v === view ? undefined : v)}
        />
      )}
    </nav>
  );
});
