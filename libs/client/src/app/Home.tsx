import { useProjectSymbol } from "../projects/ProjectIconPicker";
import { projectActivity } from "../model/activity";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { createStore } from "zustand";
import { ArrowDown, ArrowUp, Eye, EyeOff, SlidersHorizontal, type LucideIcon } from "lucide-react";
import type { HomePlacement, HomeSection } from "@tuki/protocol";
import { ReplyLost } from "../platform/platform";
import { primaryRoot } from "../model/projects";
import { arrangeHome, homeSections, homeThreads, moveSection } from "../model/home";
import { useChats, useChatActions } from "../chat/store";
import {
  usePreferences,
  useProjectChoices,
  useProjectLabel,
  useViewerPreferences,
} from "../preferences/store";
import { hostStore, perHost, useHost } from "../host/host";
import { useHomePrompt } from "../host/UnsavedEdits";
import { attentionItems } from "../model/attention";
import { ThreadList } from "./AttentionList";
import "./home.css";

const message = (reason: unknown) => String(reason).replace(/^Error: /, "");

// Remember a project chosen before typing without treating it as unsaved text.
const blankPrompt = perHost(() => createStore<{ root?: string }>(() => ({})));
const useBlankPrompt = hostStore(blankPrompt);
type LayoutSave = { expected: HomePlacement[]; layout: HomePlacement[]; error?: string };
const layoutSave = perHost(() => createStore<{ attempt?: LayoutSave }>(() => ({})));
const useLayoutSave = hostStore(layoutSave);

function NewPrompt() {
  const host = useHost();
  const { openHomeDraft } = useChatActions();
  const id = useId();
  const [draft, write, currentDraft] = useHomePrompt("home");
  const { text = "", pending, error, submission } = draft ?? {};
  const blank = useBlankPrompt();
  const projects = useProjectChoices();
  const current = useChats((s) => s.threads[s.selected]?.workspace);
  const disconnected = useChats((s) => s.disconnected);
  const label = useProjectLabel("distinct");
  const symbol = useProjectSymbol();
  const sendKey = useViewerPreferences((s) => s.sendKey);
  // A project can be closed on another device after it was chosen here.
  const chosen =
    draft?.root ?? blank.root ?? (current && projects.includes(current) ? current : "");
  const closed = chosen !== "" && !projects.includes(chosen);
  const ready = !!text.trim() && !pending && !disconnected && !closed;
  const retry = submission?.text === text && submission.root === chosen;
  function edit(text: string, root: string) {
    if (pending) return;
    if (!text || blank.root !== undefined)
      blankPrompt(host).setState({ root: text ? undefined : root });
    write(text ? { text, root, submission } : undefined);
  }
  async function start() {
    if (!ready || !draft || currentDraft() !== draft) return;
    const attempt = retry ? submission : { text, root: chosen, requestId: crypto.randomUUID() };
    const opening = { text, root: chosen, pending: true };
    write(opening, draft);
    try {
      const thread = await openHomeDraft(chosen || null, text, attempt.requestId);
      if (typeof thread !== "string" || !thread.trim()) throw new ReplyLost();
      write(undefined, opening);
    } catch (reason) {
      const lost = reason instanceof ReplyLost;
      write(
        {
          text,
          root: chosen,
          error: lost ? "Tuki couldn’t confirm whether the thread opened." : message(reason),
          submission: lost ? attempt : retry ? { ...attempt, refused: true } : undefined,
        },
        opening,
      );
    }
  }
  return (
    <form
      className="home-prompt"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <textarea
        dir="auto"
        aria-label="New prompt"
        aria-describedby={id}
        placeholder="What should an agent work on?"
        value={text}
        readOnly={pending}
        onChange={(event) => edit(event.target.value, chosen)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          if (sendKey === "mod-enter" && !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          void start();
        }}
      />
      <div className="row">
        {chosen && !closed && symbol(chosen)}
        <select
          aria-label="Project"
          disabled={pending}
          value={chosen}
          onChange={(event) => edit(text, event.target.value)}
        >
          {closed && (
            <option disabled value={chosen}>
              Closed project
            </option>
          )}
          <option value="">No Project</option>
          {projects.map((path) => (
            <option key={path} value={path}>
              {label(path)}
            </option>
          ))}
        </select>
        <button className="primary-btn" disabled={!ready}>
          {pending ? "Opening…" : retry ? "Retry opening" : "Open thread"}
        </button>
      </div>
      <small id={id}>
        {submission && !pending
          ? retry
            ? "Retry opens the original thread if it exists. Nothing is sent."
            : "You changed the prompt or project. Open thread starts a separate draft."
          : "Your prompt opens in a new thread. Nothing is sent until you press Send."}
      </small>
      {closed ? (
        <p role="alert">Choose another project or No Project to open this prompt.</p>
      ) : (
        error && <p role="alert">{error}</p>
      )}
      {retry && submission.refused && !pending && (
        <button
          type="button"
          className="soft-btn"
          onClick={() => write({ text, root: chosen }, draft)}
        >
          Use as a new prompt
        </button>
      )}
    </form>
  );
}

function RowButton({
  icon: Icon,
  title,
  ...props
}: ComponentProps<"button"> & { icon: LucideIcon; title: string }) {
  return (
    <button className="icon" aria-label={title} title={title} {...props}>
      <Icon />
    </button>
  );
}

function Arrange({ saved, close }: { saved: HomePlacement[]; close: () => void }) {
  const host = useHost();
  const { attempt } = useLayoutSave();
  const disconnected = useChats((s) => s.disconnected);
  const group = useRef<HTMLDivElement>(null);
  // Keep the exact saved list across updates and retries. Only the editor fills missing rows.
  const [expected] = useState(attempt?.expected ?? saved);
  const [layout, setLayout] = useState(() => attempt?.layout ?? arrangeHome(expected));
  const [moved, setMoved] = useState("");
  const saving = !!attempt && attempt.error === undefined;
  // Saving disables the focused button. Keep focus here so Escape cannot leave Home.
  useEffect(() => group.current?.focus(), [saving]);
  function move(event: MouseEvent<HTMLButtonElement>, from: number, to: number) {
    const button = event.currentTarget;
    const { section } = layout[from]!;
    flushSync(() => {
      setLayout(moveSection(layout, from, to));
      setMoved(`${homeSections[section]}, position ${to + 1} of ${layout.length}`);
    });
    // Moving the row drops its focus. At either end, continue on the other arrow.
    const target = button.disabled
      ? button.parentElement!.querySelector<HTMLButtonElement>("[data-move]:enabled")
      : button;
    target?.focus();
  }
  async function save() {
    const original = arrangeHome(expected);
    if (
      layout.every(
        ({ section, hidden }, i) =>
          section === original[i]?.section && hidden === original[i]?.hidden,
      )
    )
      return close();

    const store = layoutSave(host);
    store.setState({ attempt: { expected, layout } });
    try {
      await host.platform.remote.request({
        type: "preferences",
        changes: { homeLayout: layout, expectedHomeLayout: expected },
      });
      close();
    } catch (reason) {
      store.setState({ attempt: { expected, layout, error: message(reason) } });
    }
  }
  function cancel(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // Escape would otherwise leave Home.
    event.stopPropagation();
    if (!saving) close();
  }
  return (
    <div
      className="home-arrange"
      role="group"
      aria-label="Customize Home"
      tabIndex={-1}
      ref={group}
      onKeyDown={cancel}
    >
      <p>Move or hide sections. This changes Home on every device connected to this computer.</p>
      <ol>
        {layout.map(({ section, hidden }, at) => {
          const title = homeSections[section];
          return (
            <li key={section} data-hidden={hidden}>
              <span>{title}</span>
              {hidden && <small>Hidden</small>}
              <RowButton
                data-move
                icon={ArrowUp}
                title={"Move " + title + " up"}
                disabled={!at || saving}
                onClick={(event) => move(event, at, at - 1)}
              />
              <RowButton
                data-move
                icon={ArrowDown}
                title={"Move " + title + " down"}
                disabled={at === layout.length - 1 || saving}
                onClick={(event) => move(event, at, at + 1)}
              />
              <RowButton
                icon={hidden ? Eye : EyeOff}
                title={(hidden ? "Show " : "Hide ") + title}
                disabled={saving}
                onClick={() =>
                  setLayout(
                    layout.map((item) =>
                      item.section === section ? { section, hidden: !hidden } : item,
                    ),
                  )
                }
              />
            </li>
          );
        })}
      </ol>
      <p className="home-moved" role="status">
        {moved}
      </p>
      {attempt?.error && <p role="alert">{attempt.error}</p>}
      <div className="row">
        <button className="soft-btn" disabled={saving} onClick={close}>
          Cancel
        </button>
        <button
          className="primary-btn"
          disabled={saving || disconnected}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Done"}
        </button>
      </div>
    </div>
  );
}

/** Requests, running threads and recent work from every project on the current host. */
export function Home({ onChat }: { onChat: () => void }) {
  const host = useHost();
  const selected = useChats((s) => s.selected);
  const { onNavigate } = useChatActions();
  // A previous selection may arrive before either the creation reply or its view.
  // Only the latest navigation can reveal a composer.
  const [opening, setOpening] = useState<{ id?: string; from?: string }>();
  useEffect(() => {
    let latest: Promise<string> | undefined;
    return onNavigate((id, created) => {
      latest = created;
      if (!created) return setOpening({ id, from: host.chats.getState().selected });
      setOpening(undefined);
      void created.then(
        (thread) => {
          if (thread && latest === created) setOpening({ id: thread });
        },
        () => {}, // The caller displays the error and retains the draft.
      );
    });
  }, [host, onNavigate]);
  useEffect(() => {
    if (opening && (opening.id ? opening.id === selected : opening.from !== selected)) onChat();
  }, [opening, selected, onChat]);
  const threads = useChats((s) => s.threads);
  const saved = usePreferences((s) => s.homeLayout);
  const layout = useMemo(() => arrangeHome(saved), [saved]);
  const workflows = useChats((s) => s.workflows);
  const boards = useChats((s) => s.pendingBoards);
  const folders = useChats((s) => s.projectFolders);
  const snoozes = useChats((s) => s.projectSnoozes);
  const lists = useMemo(
    () => ({
      attention: attentionItems(threads, workflows, boards),
      ...homeThreads(projectActivity(threads, folders, snoozes), (root) =>
        primaryRoot(folders, root),
      ),
    }),
    [threads, workflows, boards, folders, snoozes],
  );
  const customize = useRef<HTMLButtonElement>(null);
  const [arranging, setArranging] = useState(false);
  const submitted = useLayoutSave((s) => !!s.attempt);
  const visible = layout.filter((placed) => !placed.hidden);
  // Selecting another thread leaves Home once its conversation arrives.
  const open = (id: string) => {
    if (id === selected) onChat();
  };
  const body: Record<HomeSection, () => ReactNode> = {
    prompt: () => <NewPrompt />,
    attention: () => (
      <ThreadList
        label="Needs attention"
        empty="Nothing needs your attention."
        items={lists.attention}
        onOpen={open}
      />
    ),
    running: () => (
      <ThreadList
        label={homeSections.running}
        empty="No threads are running."
        items={lists.running}
        onOpen={open}
      />
    ),
    recent: () => (
      <ThreadList
        label={homeSections.recent}
        empty="Threads you finish or set down appear here."
        items={lists.recent}
        onOpen={open}
      />
    ),
  };
  return (
    <div className="home">
      {!host.id && (arranging || submitted) ? (
        <Arrange
          saved={saved}
          close={() => {
            flushSync(() => {
              layoutSave(host).setState({ attempt: undefined });
              setArranging(false);
            });
            customize.current?.focus();
          }}
        />
      ) : (
        <>
          {!visible.length && <p className="home-empty">Every section is hidden.</p>}
          {visible.map(({ section }) => (
            <div className="home-section" key={section}>
              <h2>
                {homeSections[section]}
                {section !== "prompt" && section !== "recent" && lists[section].length > 0 && (
                  <b>{lists[section].length}</b>
                )}
              </h2>
              {body[section]()}
            </div>
          ))}
          {!host.id && (
            <button ref={customize} className="text-action" onClick={() => setArranging(true)}>
              <SlidersHorizontal />
              Customize Home
            </button>
          )}
        </>
      )}
    </div>
  );
}
