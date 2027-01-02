import { useProjectSymbol } from "../projects/ProjectIconPicker";
import { FileOrigin } from "../workspace/FileActions";
import { TurnAnnouncements } from "./TurnAnnouncements";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Inbox,
  LoaderCircle,
} from "lucide-react";
import { observeElementOffset, useVirtualizer } from "@tanstack/react-virtual";
import { preparing, startingFirstSend } from "../model/state";
import { groupCommands } from "../model/transcript";
import { TerminalPanel } from "../workspace";
import type { ActionTab } from "../projects/ProjectActions";
import { useThreadSearch } from "../chat/FindInThread";
import { isStreaming, replyView } from "../chat/streaming";
import { useStreamingMode } from "../preferences/StreamingMode";
import type { TranscriptJump } from "../chat/Timeline";
import { Composer } from "../chat/Composer";
import { ArchivedConversation } from "../chat/AgentFailure";
import { useReadingAttachments } from "../chat/PromptAttachments";
import { SecretPrompt } from "../chat/SecretPrompt";
import { BackgroundWork } from "../chat/LiveWork";
import { Message, ToolStatus } from "../chat/Message";
import { CheckpointDialog, messagePoints, type CheckpointReview } from "../chat/MessageCheckpoint";
import { ReplySuggestions, type ReplyList } from "../chat/ReplySuggestions";
import { usePlanReview } from "../chat/PlanReview";
import type { Step } from "../chat/planComments";
import type { Thread, UserPrompt } from "../chat/history";
import { busy, useChats, type Conversation, useChatActions } from "../chat/store";
import { progressText, useFolder } from "../chat/state";
import { ParrotScene } from "../parrot/ParrotScene";
import { useProjectChoices, useProjectLabel } from "../preferences/store";
import { useHost } from "../host/host";
import { useAgents } from "../agents/agents";
import { CopyButton } from "../chat/MessageActions";
import type { EditResult } from "@tuki/protocol";
import { canReview } from "../workspace/diffProgress";
import { useWorkspaceRefresh } from "../workspace/useWorkspaceRefresh";
import { useReadingPosition } from "./useReadingPosition";

interface ResultActions {
  onReview?: (turn?: string) => void;
  onOpenFiles?: () => void;
  onRunProject?: () => void;
}

function GitReview({ root, open }: { root: string; open: () => void }) {
  const host = useHost();
  const [revision] = useWorkspaceRefresh(root);
  const [count, setCount] = useState<number>();
  useEffect(() => {
    let active = true;
    void host.platform.workspace
      .query(root, { type: "changes" })
      .then((page) => {
        if (active && page.type === "changes") {
          const paths = page.changes.filter((file) =>
            canReview(file.revision, host.platform.capabilities.browseProject),
          );
          setCount(new Set(paths.map((file) => file.path)).size);
        }
      })
      .catch(() => {
        if (active) setCount(undefined);
      });
    return () => {
      active = false;
    };
  }, [host, root, revision]);
  if (!count) return null;
  return (
    <button type="button" className="text-action" onClick={open}>
      Review changes ({count} {host.platform.capabilities.browseProject ? "in Git" : "available"})
    </button>
  );
}

function WorkResult({
  result,
  turn,
  root,
  onReview,
  onOpenFiles,
  onRunProject,
}: ResultActions & {
  result?: EditResult;
  turn?: import("@tuki/protocol").TurnSummary;
  root: string;
}) {
  return (
    <section className="work-result" aria-label="Work summary">
      <strong>{result?.partial ? "Partial work" : turn ? "Last turn" : "Agent edits"}</strong>{" "}
      {turn
        ? turn.incomplete
          ? "Some files were skipped."
          : null
        : result && result.files > 0
          ? (result.incomplete ? "At least " : "") +
            result.files +
            (result.files === 1 ? " file reported" : " files reported")
          : "File count unavailable"}
      <div className="row">
        {onReview &&
          (turn ? (
            <button type="button" className="text-action" onClick={() => onReview(turn.id)}>
              Review changes ({turn.files} {turn.files === 1 ? "file" : "files"})
            </button>
          ) : (
            <GitReview root={root} open={() => onReview()} />
          ))}
        {onOpenFiles && (
          <button type="button" className="text-action" onClick={onOpenFiles}>
            Open files
          </button>
        )}
        {onRunProject && (
          <button type="button" className="text-action" onClick={onRunProject}>
            Run project
          </button>
        )}
      </div>
    </section>
  );
}

interface ChatProps extends ResultActions {
  onNewProject?: () => void;
  visible?: boolean;
  onAgents?: () => void;
  onSetup?: () => void;
  thread: Thread;
  chat: Conversation;
  onFile?: (path?: string) => void;
  closeSearch?: () => void;
  jump?: TranscriptJump;
  onJumped?: () => void;
  sidePromptRef?: React.RefCallback<HTMLTextAreaElement>;
  onSideChat?: (draft: string, command?: string) => Promise<void>;
}
function StartupStatus({ chat }: { chat: Conversation }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const delay = Math.max(0, 10_000 - (Date.now() - (chat.startingAt ?? Date.now())));
    const timer = window.setTimeout(() => setSlow(true), delay);
    return () => window.clearTimeout(timer);
  }, [chat.startingAt]);
  if (!slow) return <>Thinking…</>;
  return chat.queue.length && !chat.paused ? (
    <>Still connecting. Your message is queued. Stop keeps it in the queue.</>
  ) : (
    <>Still connecting…</>
  );
}

function TurnProgress({ chat, threadId }: { chat: Conversation; threadId: string }) {
  const { status, workState } = chat;
  const request = chat.permissions[0];
  const background = workState?.background ?? [];
  // The permission panel announces its own status beside the decision.
  const message =
    request?.type === "permission"
      ? null
      : (progressText(chat) ??
        (status === "starting" && !preparing(chat) ? <StartupStatus chat={chat} /> : null));
  return (
    <>
      {message && (
        <div className="progress-label" role="status" aria-live="off">
          {busy(chat) && !request && <LoaderCircle className="spin" />}
          <div>{message}</div>
        </div>
      )}
      <BackgroundWork threadId={threadId} jobs={chat.activity} labels={background} />
    </>
  );
}

function ForkOrigin({ origin }: { origin: NonNullable<Thread["forkOrigin"]> }) {
  const source = useChats((s) => s.threads[origin.threadId]);
  const { selectThread } = useChatActions();
  return (
    <div className="fork-origin">
      {source && !source.archived ? (
        <button className="text-action" onClick={() => void selectThread(source.id)}>
          Forked from <bdi>{source.title}</bdi>
        </button>
      ) : source ? (
        <span>
          Forked from archived thread <bdi>{source.title}</bdi>
        </span>
      ) : (
        <span>Forked from an unavailable thread</span>
      )}
      <small>
        {origin.checkpoint ? "At a checkpoint" : "At the end of the session"}
        {origin.excerpt && (
          <>
            {" "}
            · <bdi>{origin.excerpt.replaceAll("`", "")}</bdi>
          </>
        )}
      </small>
    </div>
  );
}

function SideOrigin({ parentId }: { parentId: string }) {
  const parent = useChats((s) => s.threads[parentId]?.title);
  return (
    <div className="side-origin">
      <CornerDownRight aria-hidden="true" />
      Started from {parent || "the main conversation"}
    </div>
  );
}

const Transcript = memo(function Transcript({
  sessionId,
  visible,
  sent,
  result,
  onSuggestions,
  id,
  onComment,
  sideParent,
  chat,
  onFile,
  closeSearch,
  jump,
  onJumped,
  reuse,
}: Pick<ChatProps, "chat" | "onFile" | "closeSearch" | "jump" | "onJumped"> & {
  sessionId?: string;
  visible: boolean;
  sent: number;
  result?: React.ReactNode;
  onSuggestions?: (list: ReplyList) => void;
  id: string;
  onComment?: (step: Step) => void;
  sideParent?: string;
  reuse?: (entry: UserPrompt) => void;
}) {
  const host = useHost();
  const { loadHistory } = useChatActions();
  const { entries, historyStart, commandGroups: groups = groupCommands(entries, sessionId) } = chat;
  const [review, setReview] = useState<CheckpointReview>();
  const canFork = useChats((s) => s.threads[id]?.canFork);
  const boundary = useChats(
    (s) => s.threads[id]?.handoffPosition ?? s.threads[id]?.restoredThrough,
  );
  const revision =
    host.platform.capabilities.manageHost && reuse ? chat.checkpointRevision : undefined;
  const points = useMemo(
    () => messagePoints(chat.cursors, revision, canFork),
    [chat.cursors, revision, canFork],
  );
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  // Ungrouped rows already use entry indices. Text edits preserve this mapping.
  const { indices, nested } = useMemo(() => {
    if (!groups.size && !groups.linked.size) return {};
    const rows: number[] = [];
    const nested = new Set<number>();
    let end = 0;
    for (let i = 0; i < entries.length;) {
      if (groups.visibleIndex(i) !== i) {
        i++;
        continue;
      }
      rows.push(i);
      const group = groups.get(i);
      if (group && !expanded.has(group.position)) {
        i = group.end;
        continue;
      }
      if (group) end = group.end;
      if (i < end) nested.add(i);
      i++;
    }
    rows.push(entries.length); // Turn progress
    return { indices: rows, nested };
  }, [entries.length, expanded, groups]);
  const scroll = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const priorEnd = useRef<number | null>(null);
  const mode = useStreamingMode();
  const from = chat.streamingFrom;
  const display = useMemo(() => replyView(from, mode), [from, mode]);
  const searchEntries = useMemo(
    () => (closeSearch && from !== undefined && mode !== "tokens" ? entries.map(display) : entries),
    [entries, closeSearch, from, mode, display],
  );
  const { controls, match: active, needle } = useThreadSearch(searchEntries, closeSearch);
  const [highlight, setHighlight] = useState<{ position: number; index: number }>();
  const loading = useChats((s) => s.loadingHistory?.has(id));
  const searching = active !== undefined;
  // Virtual rows keep the same absolute offset across prepends and streaming
  // edits. A replacement message at that offset gets its own component state.
  const rowKey = useCallback(
    (row: number) => (indices?.[row] ?? row) + (historyStart ?? 0),
    [indices, historyStart],
  );
  const list = useVirtualizer({
    count: indices?.length ?? entries.length + 1,
    getItemKey: rowKey,
    getScrollElement: () => scroll.current,
    estimateSize: () => 96,
    // Hidden workspace views report zero-sized rows to ResizeObserver.
    useCachedMeasurements: !visible,
    // A delayed scroll-end read can see scrollTop=0 while display:none.
    // Keep the same range mounted until the browser can report the real offset.
    observeElementOffset: (instance, notify) =>
      observeElementOffset(instance, (offset, scrolling) => {
        if (!instance.options.useCachedMeasurements) notify(offset, scrolling);
        else if (!scrolling) notify(instance.scrollOffset ?? 0, false);
      }),
    anchorTo: "end",
    followOnAppend: !searching && !highlight,
    paddingStart: 16,
    paddingEnd: 12,
    overscan: 6,
  });
  const { recovery, cancel, measureEarlier } = useReadingPosition(
    id,
    chat,
    list,
    indices,
    pinned,
    visible,
    loading,
  );
  const readerInput = () => {
    cancel();
    priorEnd.current = null;
  };
  const follow = useCallback(() => {
    cancel();
    pinned.current = true;
    list.scrollToEnd();
  }, [cancel, list]);
  useLayoutEffect(() => {
    if (sent) setHighlight(undefined);
    follow();
  }, [follow, sent]);
  const size = list.getTotalSize();
  useLayoutEffect(() => {
    // Measuring shorter rows can clamp the end. An append can hide that
    // intermediate size from both ResizeObserver and the next scroll event.
    if (!visible || !pinned.current || searching || highlight) return;
    const height = list.scrollRect?.height;
    if (!height || size - height >= lastTop.current) return;
    const el = scroll.current!;
    if (el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1)
      lastTop.current = el.scrollTop;
  }, [size, list, visible, searching, highlight]);
  useLayoutEffect(() => {
    // The keyboard, composer or an approval can resize the viewport in the
    // same frame as new output. Keep following only an already-pinned reader.
    const element = scroll.current!;
    let height = element.clientHeight;
    const resize = new ResizeObserver(() => {
      const previous = height;
      height = element.clientHeight;
      if (!pinned.current || !height || searching || highlight) return;
      // While a pending attachment becomes a saved one the viewport can
      // briefly grow back to its previous size, clamping scrollTop. Ignore
      // just that old end position during the resize, not a reader's scroll.
      if (height !== previous)
        priorEnd.current = height < previous ? element.scrollHeight - previous : null;
      if (element.scrollHeight - height - element.scrollTop > 1)
        element.scrollTop = element.scrollHeight;
      // A growing viewport can clamp the end before its scroll event arrives.
      // If it shrinks again first, that event must not look like reader input.
      lastTop.current = element.scrollTop;
    });
    resize.observe(element);
    resize.observe(element.firstElementChild!);
    return () => {
      priorEnd.current = null;
      resize.disconnect();
    };
  }, [searching, highlight]);
  useLayoutEffect(() => {
    if (!searching) return;
    const latest = list.isAtEnd();
    const offset = list.scrollOffset ?? 0;
    return () => {
      if (latest) list.scrollToEnd();
      else list.scrollToOffset(offset);
    };
  }, [searching, list]);
  const matchRow = active === undefined ? -1 : (indices?.indexOf(active) ?? active);
  useLayoutEffect(() => {
    if (matchRow >= 0) list.scrollToIndex(matchRow, { align: "center" });
  }, [list, matchRow]);
  // A tool's position may belong to a collapsed run. Expose that row before
  // scrolling and keep the rest of the transcript virtualized.
  useLayoutEffect(() => {
    if (!jump) return;
    cancel();
    onJumped?.();
    if (jump.threadId !== id) return;
    const index = entries.findIndex((entry) => entry.position === jump.position);
    if (index < 0) return;
    const target = groups.visibleIndex(index);
    for (const [start, group] of groups) {
      if (start <= target && target < group.end) {
        setExpanded((old) => new Set(old).add(group.position));
        break;
      }
    }
    pinned.current = false;
    setHighlight({ position: jump.position, index: index + (historyStart ?? 0) });
  }, [jump, onJumped, id, entries, groups, historyStart, cancel]);
  const highlightedRow = useMemo(() => {
    if (!highlight) return;
    const index = highlight.index - (historyStart ?? 0);
    return indices?.indexOf(groups.visibleIndex(index)) ?? index;
  }, [highlight, historyStart, indices, groups]);
  useLayoutEffect(() => {
    if (highlightedRow === undefined || highlightedRow < 0) return;
    list.scrollToIndex(highlightedRow, { align: "center" });
  }, [list, highlightedRow, highlight]);
  useEffect(() => {
    if (!highlight) return;
    const timeout = window.setTimeout(() => setHighlight(undefined), 4000);
    return () => window.clearTimeout(timeout);
  }, [highlight]);
  const focusRow = useCallback(
    (node: HTMLDivElement | null) => {
      list.measureElement(node);
      node?.focus({ preventScroll: true });
    },
    [list],
  );

  return (
    <div className="scrollbox">
      {controls}
      {recovery}
      {review && review.entry.threadId === id && (
        <CheckpointDialog
          review={review}
          current={points?.get(review.entry.type + ":" + review.entry.messageId)}
          chat={chat}
          close={() => setReview(undefined)}
        />
      )}
      <div
        className="transcript-scroll"
        ref={scroll}
        onWheel={readerInput}
        onPointerDown={readerInput}
        onKeyDown={readerInput}
        onScroll={({ currentTarget: el }) => {
          if (!visible) return;
          // An append or resize may already have moved the end by the time
          // this event arrives. Only upward movement releases the reader.
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 8) pinned.current = true;
          else if (pinned.current && priorEnd.current === el.scrollTop)
            el.scrollTop = el.scrollHeight;
          else if (el.scrollTop < lastTop.current) pinned.current = false;
          lastTop.current = el.scrollTop;
        }}
      >
        <div className="transcript" style={{ height: size }}>
          {list.getVirtualItems().map(({ index: row, key, start }) => {
            const index = indices?.[row] ?? row;
            const entry = entries[index];
            const paired = groups.linked.get(index);
            const linked = paired === undefined ? undefined : entries[paired];
            const group = groups.get(index);
            const open = entry && expanded.has(entry.position);
            const highlighted =
              highlight &&
              (entry?.position === highlight.position || linked?.position === highlight.position);
            return (
              <div
                key={key}
                ref={highlighted ? focusRow : list.measureElement}
                data-timeline-entry={highlighted ? highlight.position : undefined}
                tabIndex={highlighted ? -1 : undefined}
                data-index={row}
                className={nested?.has(index) ? "transcript-row group-member" : "transcript-row"}
                style={{ transform: "translateY(" + start + "px)" }}
              >
                {index === 0 && !!historyStart && (
                  <button
                    className="soft-btn earlier"
                    ref={measureEarlier}
                    disabled={loading}
                    onClick={() => void loadHistory(id, historyStart).catch(host.report)}
                  >
                    Load earlier messages
                  </button>
                )}
                {index === 0 && !historyStart && sideParent !== undefined && (
                  <SideOrigin parentId={sideParent} />
                )}
                {entry && group && (
                  <button
                    className="command-group row"
                    aria-label={group.label}
                    aria-expanded={open}
                    onClick={() => {
                      setExpanded((previous) => {
                        const next = new Set(previous);
                        if (open) next.delete(entry.position);
                        else next.add(entry.position);
                        return next;
                      });
                    }}
                  >
                    <ToolStatus status={group.problem ?? "completed"} />
                    {/* Allow wrapping only between counts. */}
                    {group.label.replaceAll(/(?<!·) /g, "\u00a0")}
                    <ChevronRight aria-hidden="true" />
                  </button>
                )}
                {entry ? (
                  (!group || open) && (
                    <FileOrigin key={entry.position} value={entry.threadId}>
                      <Message
                        onSuggestions={onSuggestions}
                        onComment={onComment}
                        entry={display(entry)}
                        route={groups.routes.get(index)}
                        linked={linked?.type === "work" ? linked : undefined}
                        onFile={onFile}
                        reuse={reuse}
                        checkpoint={
                          entry.position > (boundary ?? -1) && entry.messageId != null
                            ? points?.get(entry.type + ":" + entry.messageId)
                            : undefined
                        }
                        reviewCheckpoint={setReview}
                        match={active === index ? needle : undefined}
                        streaming={isStreaming(entry, from)}
                      />
                    </FileOrigin>
                  )
                ) : (
                  <>
                    {result}
                    {!chat.historyLater && <TurnProgress chat={chat} threadId={id} />}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {!chat.historyLater && !list.isAtEnd() && (
        <button
          className="jump"
          title="Jump to latest"
          aria-label="Jump to latest"
          onClick={follow}
        >
          <ArrowDown />
        </button>
      )}
    </div>
  );
});

function ProjectChoices({ projects }: { projects: string[] }) {
  const label = useProjectLabel(useHost().platform.phone ? "compact" : "name");
  const symbol = useProjectSymbol();
  const choices = [
    { root: "", name: "No Project" },
    ...projects.map((root) => ({ root, name: label(root) })),
  ];
  const counts = new Map<string, number>();
  for (const { name } of choices) counts.set(name, (counts.get(name) ?? 0) + 1);
  return choices.map(({ root, name }) => (
    <Menu.RadioItem key={root} value={root} textValue={name} title={root || undefined}>
      {!root ? <Inbox /> : symbol(root)}
      <span className="project-choice-name" dir="auto">
        {name}
        {root && counts.get(name)! > 1 && <small dir="ltr">{root}</small>}
      </span>
      <Menu.ItemIndicator>
        <Check />
      </Menu.ItemIndicator>
    </Menu.RadioItem>
  ));
}

function ProjectHeading({
  thread,
  chat,
  secondary,
}: Pick<ChatProps, "thread" | "chat"> & { secondary: boolean }) {
  const { newScratch, newThread } = useChatActions();
  const projects = useProjectChoices();
  const offline = useChats((s) => s.disconnected);
  const reading = useReadingAttachments(thread.id);
  const scratch = useFolder(thread.workspace)?.kind === "scratch";
  const projectLabel = useProjectLabel(useHost().platform.phone ? "compact" : "name");
  const label = scratch ? "What’s on your mind?" : projectLabel(thread.workspace);
  const current = scratch ? "" : thread.workspace;
  if (
    secondary ||
    thread.parentId ||
    thread.archived ||
    thread.worktreeProposal ||
    chat.queue.length ||
    chat.uncertainPrompt ||
    !projects.length
  )
    return label;

  const hasDraft = !!thread.draft || chat.images.length > 0;
  // Leaving a private composer discards it. Wait for the first edit to be saved.
  const disabled = offline || reading || (thread.transient && hasDraft);
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        className="project-trigger"
        dir="auto"
        aria-description="Choose a project for a new thread"
        disabled={disabled}
      >
        {label}
        <ChevronDown aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="popup project-choices"
          aria-labelledby={undefined}
          aria-label="New thread in project"
          sideOffset={6}
          collisionPadding={10}
        >
          <Menu.RadioGroup
            value={current}
            onValueChange={(root) => {
              if (disabled || root === current) return;
              if (root) newThread(root);
              else newScratch();
            }}
          >
            <ProjectChoices projects={projects} />
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function Chat({
  visible = true,
  thread,
  chat,
  onFile,
  onAgents,
  onNewProject,
  onReview,
  onOpenFiles,
  onRunProject,
  onSetup,
  closeSearch,
  jump,
  onJumped,
  sidePromptRef,
  onSideChat,
}: ChatProps) {
  const secondary = !!sidePromptRef;
  const host = useHost();
  const { selectThread } = useChatActions();
  const { id } = thread;
  const replacePrompt = useRef<((value: string | UserPrompt) => void) | null>(null);
  const reuse = useCallback((entry: UserPrompt) => replacePrompt.current?.(entry), []);
  const [quote, setQuote] = useState<{ text: string; x: number; y: number }>();
  useLayoutEffect(() => {
    if (!onSideChat || chat.historyLater) return;
    function update() {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!selection || !text || !selection.rangeCount) return setQuote(undefined);
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      if (!element?.closest(".center .message.agent")) return setQuote(undefined);
      const rect = range.getBoundingClientRect();
      setQuote({
        text,
        x: Math.max(116, Math.min(window.innerWidth - 116, rect.left + rect.width / 2)),
        y: Math.max(5, rect.top - 40),
      });
    }
    const clear = () => setQuote(undefined);
    document.addEventListener("selectionchange", update);
    document.addEventListener("scroll", clear, true);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", clear, true);
    };
  }, [onSideChat, chat.historyLater]);
  const agent = useAgents((s) => s.all.find((a) => a.enabled && a.id === thread.provider)?.name);
  const folder = useFolder(thread.workspace);
  const last =
    !secondary &&
    !chat.historyLater &&
    !thread.sideChat &&
    !thread.archived &&
    !busy(chat) &&
    chat.entries.at(-1);
  const result = last ? last.editResult : undefined;
  const turn =
    host.platform.capabilities.manageHost && last && last.turnChanges?.files
      ? last.turnChanges
      : undefined;
  const empty = !thread.sideChat && chat.entries.length === 0 && !startingFirstSend(chat);
  const [suggestions, chooseSuggestions] = useState<ReplyList>();
  const canChoose = !secondary && !thread.sideChat && !thread.archived && !chat.historyLater;
  const review = usePlanReview(thread, chat.entries, secondary);
  // A handoff resets provider-specific controls. Keep the open picker on
  // this thread so the new agent can offer its effort and speed choices.
  const modelPicker = useState(false);
  const [sent, setSent] = useState(0);
  const composer = chat.historyLater ? (
    <div className="search-window" role="status">
      <span>{thread.archived ? "Archived · Earlier messages" : "Earlier messages"}</span>
      <button className="soft-btn" onClick={() => void selectThread(id)}>
        Jump to latest
      </button>
    </div>
  ) : thread.archived ? (
    <ArchivedConversation thread={thread} chat={chat} />
  ) : (
    <Composer
      replacePrompt={replacePrompt}
      onSent={() => {
        closeSearch?.();
        setSent((n) => n + 1);
      }}
      onComment={review.comment}
      welcome={empty}
      modelPicker={modelPicker}
      visible={visible}
      key={thread.handoffPosition}
      sidePromptRef={sidePromptRef}
      onSideChat={onSideChat}
      thread={thread}
      chat={chat}
      onFiles={onFile}
      onAgents={onAgents}
      onSetup={onSetup}
    />
  );
  return (
    <main className="chat">
      {visible && <TurnAnnouncements key={id} thread={thread} chat={chat} secondary={secondary} />}
      {thread.forkOrigin && <ForkOrigin origin={thread.forkOrigin} />}
      {empty ? (
        <div className="welcome">
          <ParrotScene id={thread.id} />
          <div className="welcome-project">
            <h1 dir="auto" title={thread.workspace}>
              <ProjectHeading thread={thread} chat={chat} secondary={secondary} />
            </h1>
            {onNewProject && (
              <div className="row">
                {agent && <span>{agent} &middot;</span>}
                {folder?.kind === "scratch" ? (
                  <>
                    <span>Files stay with this chat.</span>
                    <button className="text-action" onClick={onNewProject}>
                      Create a project
                    </button>
                  </>
                ) : (
                  <>
                    <bdi dir="ltr">{thread.workspace}</bdi>
                    <CopyButton getText={() => thread.workspace} />
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <Transcript
          sessionId={thread.sessionId}
          key={chat.historyLater ? "earlier" : "live"}
          visible={visible}
          sent={sent}
          result={
            result || turn ? (
              <WorkResult
                turn={turn}
                key={thread.workspace}
                result={result}
                root={thread.workspace}
                onReview={onReview}
                onOpenFiles={onOpenFiles}
                onRunProject={onRunProject}
              />
            ) : null
          }
          onSuggestions={canChoose ? chooseSuggestions : undefined}
          id={id}
          onComment={review.comment}
          sideParent={thread.sideChat ? (thread.parentId ?? "") : undefined}
          chat={chat}
          onFile={onFile}
          reuse={thread.archived || chat.historyLater ? undefined : reuse}
          closeSearch={closeSearch}
          jump={jump}
          onJumped={onJumped}
        />
      )}
      {canChoose && suggestions && suggestions.entry.threadId === id && (
        <ReplySuggestions
          list={suggestions}
          thread={thread}
          chat={chat}
          close={() => chooseSuggestions(undefined)}
        />
      )}
      {empty && <TurnProgress chat={chat} threadId={thread.id} />}
      {quote && onSideChat && !thread.archived && !chat.historyLater && (
        <div
          className="row ask-selection"
          style={{ left: quote.x, top: quote.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {["Quote", "Ask in side chat"].map((label) => (
            <button
              key={label}
              className="soft-btn"
              onClick={() => {
                const text =
                  quote.text
                    .split("\n")
                    .map((line) => "> " + line)
                    .join("\n") + "\n\n";
                if (label === "Quote")
                  replacePrompt.current?.((thread.draft ? thread.draft + "\n\n" : "") + text);
                else void onSideChat(text);
                window.getSelection()?.removeAllRanges();
                setQuote(undefined);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {host.platform.capabilities.enterSecrets && !secondary && chat.secretRequest && (
        <SecretPrompt
          key={chat.secretRequest.requestId}
          thread={thread}
          request={chat.secretRequest}
        />
      )}
      {review.controls}
      {composer}
    </main>
  );
}

// Keep the PTYs mounted while the viewer switches tools or hides the panel.
export function Terminals({
  host,
  workspace,
  terminal,
  action,
  toggleTerminal,
}: {
  host: HTMLElement;
  workspace: string;
  terminal: boolean;
  action?: ActionTab;
  toggleTerminal: () => void;
}) {
  const [shells, setShells] = useState<string[]>([]);
  useLayoutEffect(() => {
    if (terminal)
      setShells((current) => (current.includes(workspace) ? current : [...current, workspace]));
  }, [terminal, workspace]);
  return createPortal(
    shells.map((root) => (
      <div className="terminal-wrap" key={root} hidden={!terminal || root !== workspace}>
        <TerminalPanel
          action={action?.root === root ? action : undefined}
          root={root}
          onClose={toggleTerminal}
        />
      </div>
    )),
    host,
  );
}
