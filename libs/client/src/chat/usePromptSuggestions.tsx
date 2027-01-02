import { observeRequest } from "../observeRequest";
import { sideChatLabels } from "../model/chatLabels";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { GithubItem, GithubPullMatch } from "@tuki/protocol";
import { GitPullRequest, FileText, MessageSquare, Slash, Sparkles } from "lucide-react";
import type { usePromptEditor } from "./usePromptEditor";
import { commandText, type Thread } from "./history";
import { useChats, type Conversation, useChatActions } from "./store";
import type { WorkspacePage } from "../platform/workspace";
import { usePathSearch } from "../workspace/usePathSearch";
import { useHost, type Host } from "../host/host";

type Paths = Extract<WorkspacePage, { type: "paths" }>;
type Match = { label: string; detail: string; value: string; child?: Thread; thread?: boolean };
type Pulls = {
  id: string;
  workspace: string;
  repo: string;
  items: GithubItem[];
  error?: string;
};
function invalidOrigin(source: Pulls): Pulls {
  return {
    ...source,
    repo: "",
    items: [],
    error: "Check the GitHub repository and type # again.",
  };
}

async function projectRepo(host: Host, threadId: string) {
  const { repo } = await host.platform.remote.request({
    type: "github",
    threadId,
    repo: "",
    action: { type: "project" },
  });
  return repo;
}

export function usePromptSuggestions(
  thread: Thread,
  commands: Conversation["commands"],
  inputId: string,
  sideChats: boolean,
  { projection: editor, complete }: ReturnType<typeof usePromptEditor>,
) {
  const host = useHost();
  const { returnToParent } = useChatActions();
  const { id, workspace, draft } = thread;
  const [cursor, setCursor] = useState<{ id: string; text: string; end: number }>();
  const [index, setIndex] = useState(0);
  const end = cursor?.end ?? 0;
  // A pasted file is a token boundary, even though the plain draft omits it.
  const segment = editor.labels.findLast((label) => label.end <= end)?.end ?? 0;
  const before =
    cursor?.id === id && cursor.text === editor.value ? editor.value.slice(segment, end) : "";
  const match =
    /(?:^|\s)(@[^\s"@]*|#\d*|\$[\w.:-]*)$/.exec(before)?.[1] ??
    (/^\/[\w.:-]*$/.test(before) ? before : "");
  const token =
    (!host.platform.capabilities.browseProject && match.startsWith("@")) ||
    (!host.platform.capabilities.manageHost && match.startsWith("#"))
      ? ""
      : match;
  const pull = token.startsWith("#");
  const mention = token.startsWith("@");
  const skill = token.startsWith("$");
  const needle = token.slice(1).replaceAll("\\", "/").toLowerCase();
  const threads = useChats((s) => (mention ? s.threads : null));
  const [pulls, setPulls] = useState<Pulls>();
  useEffect(() => {
    setPulls(undefined);
    if (!pull) return;
    let current = true;
    async function load() {
      const repo = await projectRepo(host, id);
      if (!current) return;
      const { items } = await host.platform.remote.request({
        type: "github",
        threadId: id,
        repo,
        action: { type: "list", kind: "pull", state: "open", page: 1 },
      });
      if (current) setPulls({ id, workspace, repo, items });
    }
    void load().catch(() => {
      if (current)
        setPulls({
          id,
          workspace,
          repo: "",
          items: [],
          error: "Could not load pull requests. Check GitHub access.",
        });
    });
    return () => {
      current = false;
    };
  }, [host, pull, id, workspace]);
  const results = pull && pulls?.id === id && pulls.workspace === workspace ? pulls : undefined;
  // Never infer a GitHub search from free-form text following a # in a draft.
  const searchBox = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<{ source: Pulls; text: string }>();
  const phrase = token === "#" && filter?.source === results ? (filter?.text ?? "") : "";
  const title = phrase.trim();
  const [lookup, setLookup] = useState<{
    source: Pulls;
    number: string;
    title: string;
    items?: GithubPullMatch[];
    item?: GithubItem;
    error?: string;
  }>();
  const search = results?.repo && /^[1-9]\d{0,19}$/.test(needle) ? needle : "";
  useEffect(() => {
    setLookup(undefined);
    if (!results || (!search && !title)) return;
    let current = true;
    const timer = setTimeout(
      () => {
        const request = { type: "github", threadId: results.id, repo: results.repo } as const;
        const target = { source: results, number: search, title };
        async function findPulls() {
          if (title) {
            const items = await host.platform.remote.request({
              ...request,
              action: { type: "searchPulls", title },
            });
            if (current) setLookup({ ...target, items });
          } else {
            const item = await host.platform.remote.request({
              ...request,
              action: { type: "lookupPull", id: search },
            });
            if (current)
              setLookup({
                ...target,
                item: item?.id === search && item.state === "open" ? item : undefined,
              });
          }
        }
        void findPulls().catch(async () => {
          if (!current) return;
          // A changed origin also rejects the lookup. Never fall back to the old list.
          const repo = await projectRepo(host, results.id).catch(() => undefined);
          if (!current) return;
          if (repo !== results.repo) setPulls(invalidOrigin(results));
          else
            setLookup({
              ...target,
              error: title
                ? "Could not search GitHub. Check access and try a shorter title without quotes or backslashes."
                : "Could not check #" + search + ". Check the number and GitHub access.",
            });
        });
      },
      title ? 350 : 200,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [host, results, search, title]);
  const checked =
    lookup && lookup.source === results && lookup.number === search && lookup.title === title
      ? lookup
      : undefined;
  const checking = !!(search || title) && !checked;
  const [files, setFiles] = useState<{
    workspace: string;
    pending?: boolean;
    page?: Paths;
    error?: string;
  }>();
  useEffect(() => {
    setFiles((previous) =>
      previous?.workspace === workspace && previous.page
        ? { ...previous, pending: true }
        : undefined,
    );
    if (!mention) return;
    return observeRequest(
      host.platform.workspace.query(workspace, { type: "paths" }),
      (page) => {
        if (page.type === "paths") setFiles({ workspace, page });
      },
      () => setFiles({ workspace, error: "Could not read project files." }),
    );
  }, [workspace, id, mention]);
  const result = files?.workspace === workspace ? files : undefined;
  const found = usePathSearch(workspace, mention ? result?.page : undefined, needle);
  const matches: Match[] = [];
  const labels = sideChats && threads ? sideChatLabels(Object.entries(threads)) : undefined;
  if (mention && result && !result.pending) {
    for (const t of Object.values(threads ?? {})) {
      if (
        sideChats &&
        t.parentId === id &&
        t.sideChat &&
        !t.archived &&
        !t.busy &&
        t.answerRevision &&
        (labels?.get(t.id) ?? t.title).toLowerCase().includes(needle)
      )
        matches.push({ label: t.title, detail: "Append last answer", value: "", child: t });
    }
    for (const t of Object.values(threads ?? {})) {
      if (
        t.id === id ||
        t.workspace !== workspace ||
        t.sideChat ||
        t.transient ||
        t.archived ||
        !t.title.toLowerCase().includes(needle)
      )
        continue;
      matches.push({
        label: t.title,
        detail: "Thread " + t.id.slice(0, 8),
        value:
          "Thread " + t.id + " (" + t.title.replaceAll('@"', '@\\"').replace(/[\r\n]/g, " ") + ")",
        thread: true,
      });
      if (matches.length >= 20) break;
    }
  }
  if (mention) {
    for (const path of found?.paths ?? []) {
      const normalized = path.replaceAll("\\", "/");
      if (!normalized.toLowerCase().includes(needle)) continue;
      const split = normalized.lastIndexOf("/") + 1;
      matches.push({
        label: normalized.slice(split),
        detail: normalized.slice(0, split),
        value: "@" + JSON.stringify(path),
      });
    }
  } else if (pull && results && !checking) {
    // The exact lookup supersedes the recent row, even if the pull has since closed.
    const items = title
      ? (checked?.items ?? [])
      : results.items.filter((item) => item.id !== needle);
    if (checked?.item) items.unshift(checked.item);
    for (const item of items) {
      if (item.id.startsWith(needle))
        matches.push({
          label: "#" + item.id + " " + item.title,
          detail: results.repo,
          value: "https://github.com/" + results.repo + "/pull/" + item.id,
        });
    }
  } else if (token && !pull && !mention) {
    for (const c of commands) {
      const label = commandText(c.name);
      if (
        label[0] === token[0] &&
        (label.toLowerCase().includes(needle) || c.description?.toLowerCase().includes(needle))
      )
        matches.push({ label, detail: c.description || c.hint || "", value: label });
    }
  }
  if (needle && !mention && !pull) {
    const rank = (item: Match) => {
      const name = item.label.slice(1).toLowerCase();
      return name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3;
    };
    matches.sort((a, b) => rank(a) - rank(b));
  } else if (needle)
    matches.sort(
      (a, b) =>
        Number(b.label.toLowerCase().startsWith(needle)) -
          Number(a.label.toLowerCase().startsWith(needle)) ||
        Number(!!(a.child || a.thread)) - Number(!!(b.child || b.thread)),
    );
  if (mention && matches.length > 80) matches.length = 80;
  const active = Math.min(index, matches.length - 1);
  const listId = inputId + "-options";
  const optionId = active >= 0 ? listId + "-" + active : undefined;
  useEffect(() => {
    if (optionId) document.getElementById(optionId)?.scrollIntoView({ block: "nearest" });
  }, [optionId]);
  function dismiss() {
    setCursor(undefined);
    setIndex(0);
    setFilter(undefined);
  }
  function update(input: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">) {
    if (input.selectionStart !== input.selectionEnd) return dismiss();
    setFilter(undefined);
    setCursor({ id, text: input.value, end: input.selectionStart });
    setIndex(0);
  }
  const selection = useRef(0);
  useLayoutEffect(() => {
    if (!results) return;
    return () => {
      selection.current++;
    };
  }, [results, cursor, index, phrase, editor.value, thread.draftFiles]);
  async function insert(item: Match) {
    const input = document.getElementById(inputId) as HTMLTextAreaElement | null;
    if (results) {
      // The remote can be replaced while the list is open. Only the most recent
      // choice at this caret may change the draft after checking the origin.
      const ticket = ++selection.current;
      const repo = await projectRepo(host, id).catch(() => undefined);
      if (
        ticket !== selection.current ||
        !input?.isConnected ||
        (document.activeElement !== input && document.activeElement !== searchBox.current) ||
        input.value !== editor.value ||
        input.selectionStart !== end ||
        input.selectionEnd !== end
      )
        return;
      if (document.activeElement === searchBox.current) input.focus();
      if (repo !== results.repo) return setPulls(invalidOrigin(results));
    }
    const current = host.chats.getState().threads[id];
    if (current?.draft !== draft || current.workspace !== workspace) return dismiss();
    const start = end - token.length;
    const boundary =
      editor.labels.find((label) => label.start >= end)?.start ?? editor.value.length;
    const after = editor.value
      .slice(end, boundary)
      .replace(mention ? /^[^\s"@]*/ : pull ? /^\d*/ : /^[\w.:-]*/, "");
    const text = item.value && !/^\s/.test(after) ? item.value + " " : item.value;
    const next = editor.value.slice(0, start) + text + after + editor.value.slice(boundary);
    if (!input || input.value !== editor.value) return dismiss();
    if (item.child) {
      dismiss();
      void returnToParent(thread, item.child, editor.plain(start));
      return;
    }
    complete(input, start, boundary - after.length, text);
    dismiss();
    const position = start + text.length + Number(!!item.value && /^\s/.test(after));
    requestAnimationFrame(() => {
      if (input?.isConnected && input.value === next) input.setSelectionRange(position, position);
    });
  }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (
      event.key === "Tab" &&
      event.shiftKey &&
      searchBox.current &&
      event.currentTarget !== searchBox.current
    ) {
      event.preventDefault();
      searchBox.current.focus();
      return true;
    }
    if (
      !token ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    )
      return false;
    if (event.key === "Escape") {
      dismiss();
      if (event.currentTarget === searchBox.current) document.getElementById(inputId)?.focus();
    } else if (active < 0) return false;
    else if (event.key === "Tab" || event.key === "Enter") {
      if (!event.repeat) void insert(matches[active]!);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown")
      setIndex((active + matches.length + (event.key === "ArrowUp" ? -1 : 1)) % matches.length);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const label = pull
    ? "Open pull requests"
    : mention
      ? "Project files, threads and side chats"
      : skill
        ? "Skills"
        : "Agent commands";
  const empty = pull
    ? (results?.error ??
      checked?.error ??
      (!results
        ? "Loading pull requests..."
        : checking
          ? title
            ? "Searching GitHub…"
            : "Checking #" + search + "…"
          : "No matching open pull requests"))
    : mention
      ? (result?.error ?? (result?.page ? "No matching files or chats" : "Reading project…"))
      : skill
        ? "No matching skills"
        : "No matching commands";
  return {
    update,
    dismiss,
    searchBox,
    handleKey,
    attributes: token
      ? {
          "aria-controls": listId,
          "aria-autocomplete": "list" as const,
          "aria-activedescendant": optionId,
        }
      : {},
    popup: token && (
      <div className="slash" data-title-search={!!results?.repo && token === "#"}>
        <div className="row">
          <small>{label}</small>
          <span className="spacer" />
          <small>{active >= 0 ? "↑ ↓   Enter to insert   Esc" : "Esc to dismiss"}</small>
        </div>
        {results?.repo && token === "#" && (
          <input
            ref={searchBox}
            className="pull-title-search"
            dir="auto"
            aria-label="Search open pull requests by title"
            placeholder="Search GitHub by title · Shift+Tab"
            aria-controls={listId}
            aria-activedescendant={optionId}
            aria-autocomplete="list"
            maxLength={120}
            value={phrase}
            onChange={(event) => {
              setIndex(0);
              setFilter({ source: results, text: event.target.value });
            }}
            onBlur={(event) => {
              if (event.relatedTarget !== document.getElementById(inputId)) dismiss();
            }}
            onKeyDown={handleKey}
          />
        )}
        <div role="listbox" id={listId} aria-label={label}>
          {matches.map((item, i) => {
            const Icon = pull
              ? GitPullRequest
              : item.child || item.thread
                ? MessageSquare
                : mention
                  ? FileText
                  : skill
                    ? Sparkles
                    : Slash;
            const optionLabel = item.child
              ? (labels?.get(item.child.id) ?? item.label)
              : item.label;
            return (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                key={item.child?.id ?? item.value}
                id={listId + "-" + i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void insert(item)}
                title={
                  item.child
                    ? optionLabel + " · " + item.detail
                    : mention && !item.thread
                      ? item.detail + item.label
                      : item.detail
                }
              >
                <Icon />
                <strong dir="auto">{optionLabel}</strong>
                <span dir="auto">{item.detail}</span>
              </button>
            );
          })}
        </div>
        {active < 0 && <small role="status">{empty}</small>}
        {active >= 0 && checked?.error && <small role="status">{checked.error}</small>}
        {mention && found?.truncated && <small>Partial list · Browse all folders in Files</small>}
      </div>
    ),
  };
}
