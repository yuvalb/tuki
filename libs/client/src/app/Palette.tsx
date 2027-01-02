import { runLabel, scheduleRows, type ScheduleRow } from "../model/automationHistory";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import type { MessageMatch, SearchScope } from "@tuki/protocol";
import { ariaKeys, menuKeys } from "../platform/keys";
import { ShortcutLabel } from "../ShortcutLabel";
import { LabelFilters, LabelDots } from "./Labels";
import { labelQuery, labelToken } from "../model/labels";
import { MessageSearch } from "./MessageSearch";
import { hasDraft, hasWork, threadUpdated } from "../model/model";
import { AgentIcon } from "../agents/AgentIcon";
import { Archive, ArrowLeft, Maximize2, Search, X, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { Command, defaultFilter, useCommandState } from "cmdk";
import { basename } from "../chat/history";
import { primaryRoot } from "../chat/state";
import { usePreferences } from "../preferences/store";
import { useChats, useChatActions } from "../chat/store";
import { IconButton } from "./IconButton";
import { useHost } from "../host/host";
import { useSwitcher } from "../host/HostSwitcher";

function keepButtonEnter(event: KeyboardEvent) {
  if (event.key === "Enter" && event.target instanceof HTMLButtonElement) event.stopPropagation();
}

export interface Action {
  title: string;
  key?: string;
  icon: LucideIcon;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
}
function MatchedText({ text }: { text: string }) {
  const query = useCommandState((state) => state.search.trim());
  const index = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  return index < 0 ? (
    text
  ) : (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length)}
    </>
  );
}

export function Palette({
  actions,
  close,
  onNavigate,
  inline,
  onExpand,
  expandKey,
  onDismiss = close,
  onMessage,
}: {
  inline?: HTMLElement | null;
  onExpand?: () => void;
  expandKey?: string;
  onDismiss?: () => void;
  onMessage?: (match: MessageMatch) => void;
  actions: Action[];
  close: () => void;
  onNavigate?: () => void;
}) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const threads = useChats((s) => s.threads);
  const folders = useChats((s) => s.projectFolders);
  const titles = usePreferences((s) => s.projectTitles);
  const selected = useChats((s) => s.selected);
  const current = threads[selected];
  const [expanded, setExpanded] = useState<string>();
  const [messages, setMessages] = useState(false);
  const [query, setQuery] = useState("");
  const labels = usePreferences((s) => s.threadLabels);
  const [any, setAny] = useState(false);
  const filter = labelQuery(query, labels, any);
  const input = useRef<HTMLInputElement>(null);
  const hidden = useSwitcher()?.hidden.has(host.id);
  const canSearch = onMessage && current && !hidden;
  const scopeState = useState<SearchScope>("project");
  useLayoutEffect(() => {
    if (inline) input.current?.focus();
  }, [inline]);
  const options = {
    shouldFilter: !messages || !canSearch,
    filter: (value: string, search: string, keywords?: string[]) =>
      keywords?.length
        ? defaultFilter(
            keywords.join(" "),
            search === query ? filter.text : labelQuery(search, labels).text,
          )
        : Number(value.toLowerCase() === search.trim().toLowerCase()),
    label: "Commands and threads",
  };
  const field = (
    <Command.Input
      ref={input}
      dir="auto"
      value={query}
      onValueChange={setQuery}
      placeholder={
        inline
          ? "Search…"
          : messages
            ? "Search threads and messages…"
            : "Search threads or run a command…"
      }
    />
  );
  function mode(label: string, active: boolean, next: boolean) {
    return (
      <button
        className={inline ? "text-action message-filter" : "soft-btn message-filter"}
        aria-pressed={active}
        onKeyDown={keepButtonEnter}
        onClick={() => {
          setMessages(next);
          input.current?.focus();
        }}
      >
        {label}
      </button>
    );
  }
  const results = (
    <>
      {!messages && <LabelFilters query={query} setQuery={setQuery} any={any} setAny={setAny} />}
      {messages && canSearch ? (
        <MessageSearch
          key={JSON.stringify([selected, current.workspace])}
          scopeState={scopeState}
          threadId={selected}
          root={current.workspace}
          query={query}
          openThread={(id) => {
            close();
            onNavigate?.();
            void selectThread(id);
          }}
          choose={(match) => {
            close();
            onNavigate?.();
            onMessage(match);
          }}
        />
      ) : (
        <>
          <Command.Empty>
            {canSearch ? (
              <>
                <span role="status">No matching commands or threads</span>{" "}
                <button
                  className="soft-btn"
                  onKeyDown={keepButtonEnter}
                  onClick={() => {
                    setMessages(true);
                    input.current?.focus();
                  }}
                >
                  Search messages
                </button>
              </>
            ) : (
              <span role="status">No matches</span>
            )}
          </Command.Empty>
          <Command.List>
            {query.trim() && (
              <Command.Group heading="Actions">
                {actions.map(({ title, key, icon: Icon, run, disabled, danger }) => (
                  <Command.Item
                    value={title}
                    disabled={disabled}
                    className={danger ? "danger" : undefined}
                    key={title}
                    onSelect={() => {
                      close();
                      onNavigate?.();
                      run();
                    }}
                  >
                    <Icon />
                    <span>
                      <MatchedText text={title} />
                    </span>
                    {key && <ShortcutLabel>{menuKeys(key)}</ShortcutLabel>}
                  </Command.Item>
                ))}
              </Command.Group>
            )}
            <Command.Group heading="Threads">
              {scheduleRows(
                Object.values(threads)
                  .filter(
                    (t) =>
                      !t.transient &&
                      (hasWork(t) || t.labelIds?.length) &&
                      filter.matches(t.labelIds),
                  )
                  .sort((a, b) => threadUpdated(b) - threadUpdated(a)),
                (root) => primaryRoot(folders, root),
              )
                .flatMap<ScheduleRow>((row) =>
                  row.id === expanded && row.scheduleRuns ? row.scheduleRuns : [row],
                )
                .map((t) => {
                  const runs =
                    t.scheduleRuns && t.scheduleRuns.length > 1 ? t.scheduleRuns.length : 0;
                  const when = t.scheduleId && !runs ? runLabel(t) : "";
                  const project =
                    titles[primaryRoot(folders, t.workspace)] ??
                    folders?.find((f) => f.root === t.workspace)?.name ??
                    basename(t.workspace);
                  return (
                    <Command.Item
                      key={t.id}
                      value={t.id}
                      keywords={[
                        t.title,
                        project,
                        ...labels.filter((l) => t.labelIds?.includes(l.id)).map((l) => l.name),
                        when,
                        ...(t.scheduleRuns?.map((r) => r.title) ?? []),
                      ]}
                      onSelect={() => {
                        if (runs) {
                          setExpanded(t.id);
                          input.current?.focus();
                          return;
                        }
                        close();
                        onNavigate?.();
                        void selectThread(t.id);
                      }}
                    >
                      {t.archived ? <Archive /> : <AgentIcon provider={t.provider} />}
                      <div className="palette-thread">
                        <span dir="auto">
                          <MatchedText text={t.title} />
                        </span>
                        {runs || when ? <small>{runs ? runs + " runs" : when}</small> : null}
                      </div>
                      {!!t.labelIds?.length &&
                        (inline ? (
                          <LabelDots ids={t.labelIds} />
                        ) : (
                          <div className="result-labels">
                            {labels
                              .filter((l) => t.labelIds?.includes(l.id))
                              .map((l) => (
                                <button
                                  key={l.id}
                                  aria-label={"Filter by " + l.name}
                                  onKeyDown={keepButtonEnter}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (!filter.include.includes(l.id))
                                      setQuery((query + " " + labelToken(l.name)).trim());
                                    input.current?.focus();
                                  }}
                                >
                                  <i className="label-dot" style={{ backgroundColor: l.color }} />
                                  {l.name}
                                </button>
                              ))}
                          </div>
                        ))}
                      <small dir="auto">
                        <MatchedText text={project} />
                        {hasDraft(t) && " · Draft"}
                      </small>
                    </Command.Item>
                  );
                })}
            </Command.Group>
          </Command.List>
        </>
      )}
    </>
  );
  if (inline)
    return createPortal(
      <Command
        {...options}
        vimBindings={false}
        className="palette sidebar-search"
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            !event.nativeEvent.isComposing &&
            !event.repeat &&
            !event.defaultPrevented
          ) {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <div className="sidebar-field" onKeyDown={keepButtonEnter}>
          <IconButton icon={ArrowLeft} title="Close search" run={onDismiss} />
          {field}
          {query && (
            <IconButton
              icon={X}
              title="Clear search"
              run={() => {
                setQuery("");
                input.current?.focus();
              }}
            />
          )}
          {onExpand && (
            <button
              className="icon"
              aria-label="Open full search"
              aria-keyshortcuts={expandKey ? ariaKeys(expandKey) : undefined}
              data-tooltip={expandKey ? "Open full search · " + menuKeys(expandKey) : undefined}
              onClick={onExpand}
            >
              <Maximize2 />
            </button>
          )}
        </div>
        {canSearch && (
          <div className="sidebar-modes">
            {mode("Quick", !messages, false)}
            {mode("Messages", messages, true)}
          </div>
        )}
        {results}
      </Command>,
      inline,
    );
  return (
    <Command.Dialog
      {...options}
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
      overlayClassName="shade"
      contentClassName="dialog palette"
    >
      <div className="row" onKeyDown={keepButtonEnter}>
        <Search />
        {field}
        {canSearch && mode("Messages", messages, !messages)}
        <IconButton icon={X} title="Close" run={onDismiss} />
      </div>
      {results}
    </Command.Dialog>
  );
}
