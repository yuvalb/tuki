import * as Popover from "@radix-ui/react-popover";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { ModelMenu, ModelMenuContent, providerKey, remembered } from "./ModelMenu";
import { preparing } from "../model/state";
import { useAgents } from "../agents/agents";
import { AgentIcon } from "../agents/AgentIcon";
import { useChats, useFolder } from "./state";
import type { Thread } from "./history";
import { busy, type Conversation, useChatActions } from "./store";
import { displayName, effortOption, modelName } from "./modelChoices";
import { previewFor, useModelPreviews } from "./modelPreviews";
import { approvalName, isFullAccess, SessionOption } from "./SessionOption";
import { useHost } from "../host/host";

export type PickerVisibility = [boolean, (open: boolean) => void];

type Props = {
  anchor?: RefObject<HTMLElement | null>;
  visibility?: PickerVisibility;
  thread: Thread;
  chat: Conversation;
  onAgents: () => void;
  promptId?: string;
  onChoosing?: (model: string, name: string, request: Promise<unknown>) => void;
};

// Both the picker and the read-only phone summary describe the next send.
// Permission warnings follow the confirmed mode, even during a pending change.
export function modelSummary(chat: Conversation, thread: Thread) {
  const model = chat.options.find((o) => o.id === "model");
  const effort = effortOption(chat.options);
  const mode = chat.options.find((o) => o.id === "mode");
  const next = chat.nextModel;
  const selectedId =
    next?.model ??
    model?.value ??
    (!thread.sessionId && chat.status === "idle" ? (thread.initialModel ?? undefined) : undefined);
  const last =
    chat.status === "idle" && thread.sessionId && typeof thread.lastModel === "string"
      ? displayName({ id: thread.lastModel, name: thread.lastModel })
      : undefined;
  const current = selectedId ? modelName(model, selectedId) : last;
  const levelId = next?.effort ?? (selectedId === model?.value ? effort?.value : undefined);
  const level = effort?.choices.find((c) => c.id === levelId)?.name || levelId;
  const warning = mode && isFullAccess(mode.value) && "Full access";
  const summary = [next && "Next", current, level].filter(Boolean).join(" ");
  return { model, effort, mode, next, selectedId, current, levelId, level, warning, summary };
}

// Providers can offer non-ordinal modes such as Auto. Keep their labels without a meter.
function EffortBars({ level }: { level: string }) {
  const count = ["low", "medium", "high", "xhigh", "max"].indexOf(level.toLowerCase()) + 1;
  if (!count) return null;
  return (
    <svg className="effort-bars" viewBox="0 0 19 16" aria-hidden="true">
      {[1, 2, 3, 4, 5].map((bar) => (
        <rect
          key={bar}
          x={(bar - 1) * 4}
          y={16 - bar * 3}
          width="2.5"
          height={bar * 3}
          rx="1"
          fill="currentColor"
          opacity={bar <= count ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}

export function ModelEffort({ level }: { level: string }) {
  return <span className="model-effort">{" " + level}</span>;
}

function focusOption(menu: HTMLElement, label: "Effort" | "Access") {
  if (label === "Access") {
    const access = menu.querySelector<HTMLSelectElement>('select[aria-label="Access"]:enabled');
    access?.focus();
    return !!access;
  }
  const group = menu.querySelector('[role="group"][aria-label="' + label + '"]');
  const selected =
    group?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:enabled') ??
    group?.querySelector<HTMLButtonElement>("button:enabled");
  selected?.focus();
  return !!selected;
}

export function ModelPicker({
  anchor,
  thread,
  chat,
  onAgents,
  promptId,
  visibility,
  onChoosing,
}: Props) {
  const host = useHost();
  const { selectModel, setNextModel, setOption } = useChatActions();
  const local = useState(false);
  const [open, setOpen] = visibility ?? local;
  const [filter, setFilter] = useState<string>();
  const returnToPrompt = useRef(false);
  const optionFocus = useRef<"Effort" | "Access" | undefined>(undefined);
  // Radix can replace the anchored trigger after mount. Follow the actual button.
  const trigger = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      const choose = (event: Event) => {
        if (!(event instanceof CustomEvent) || button.disabled) return;
        const label = event.detail === "effort" ? "Effort" : "Access";
        if (open) {
          const menu = document.getElementById(button.getAttribute("aria-controls") ?? "");
          if (menu) focusOption(menu, label);
        } else {
          optionFocus.current = label;
          button.click();
        }
      };
      button.addEventListener("tuki:choose-option", choose);
      return () => button.removeEventListener("tuki:choose-option", choose);
    },
    [open],
  );
  const staging = useRef<{ model: string }[]>([]);
  const disconnected = useChats((s) => s.disconnected);
  const all = useAgents((state) => state.all);
  const { provider, workspace } = thread;
  const previews = useModelPreviews((state) =>
    state.data?.workspace === workspace ? state.data.providers : undefined,
  );
  const folder = useFolder(workspace);
  // No Project creates a new folder for each draft. Share only the display
  // list, never a selection. The new session verifies the requested model.
  const project = folder?.kind === "scratch" ? null : (folder?.id ?? workspace);
  const { model, effort, mode, next, selectedId, current, levelId, level, warning, summary } =
    modelSummary(chat, thread);
  const other = chat.options.filter((o) => o !== model && o !== effort && o !== mode);
  const applying = !!chat.applyingModel;
  const changing = !!chat.pendingModel;
  const working = chat.status === "working" && !applying;
  const defer = working || !!next;
  // Acknowledgements can arrive before the updated chat. Keep model clicks
  // in order so a late patch for an earlier choice can't redirect effort.
  const live = working || chat.status === "ready";
  useLayoutEffect(() => {
    staging.current = [];
  }, [thread.id, provider, thread.sessionId, thread.handoffPosition, live, applying, disconnected]);
  useLayoutEffect(() => {
    const seen = staging.current.findIndex((choice) => choice.model === selectedId);
    // A snapshot may skip intermediate choices. An unrelated selection
    // from another viewer supersedes the local sequence.
    staging.current = seen < 0 ? [] : staging.current.slice(seen + 1);
  }, [selectedId]);
  function pendingModel() {
    return staging.current.at(-1)?.model;
  }
  function stage(id: string, level?: string) {
    const pending = { model: id };
    if (id !== (pendingModel() ?? selectedId)) staging.current.push(pending);
    void setNextModel(thread, id, level).catch((error) => {
      staging.current = staging.current.filter((choice) => choice !== pending);
      host.report(error);
    });
  }
  const history = open && chat.entries.some((e) => e.type === "user" || e.type === "agent");
  const canSwitch =
    !applying &&
    !defer &&
    (history
      ? chat.canHandoff === true
      : !thread.pendingSession && (!thread.sessionId || preparing(chat)));
  const activeAgent = all.find((a) => a.id === provider);
  const key = providerKey(host, project, provider, activeAgent?.revision);
  useEffect(() => {
    if (chat.status !== "ready") return;
    try {
      if (!model) {
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(key + ":effort");
        return;
      }
      sessionStorage.setItem(key, JSON.stringify(model.choices));
      sessionStorage.setItem(key + ":effort", JSON.stringify(effort?.choices ?? []));
    } catch {
      /* The live list still works when storage is full. */
    }
  }, [key, model, effort, chat.status]);
  const providers = all.filter((a) => a.enabled || a.id === provider);
  const available = providers.some((a) => a.enabled);
  const label = activeAgent?.name ?? "Select model";
  const filtered = providers.some((a) => a.id === filter) ? filter : undefined;
  const awaitingSettings = changing && !model;
  const noteId = useId();
  const paused = chat.paused && chat.queue.length > 0;
  const showNote =
    (history || paused) && canSwitch && providers.some((a) => a.enabled && a.id !== provider);
  // Show choices immediately. Only the live session may enable controls or
  // supply the selected effort, provider defaults and approval permissions.
  const inspecting =
    open && (chat.status === "idle" || chat.status === "starting" || awaitingSettings);
  const previewAgent = inspecting
    ? (providers.find((a) => a.id === (changing ? provider : filtered)) ??
      activeAgent ??
      (providers.length === 1 ? providers[0] : undefined))
    : undefined;
  const preview = previewFor(previews, previewAgent);
  const speed = preview.find((option) => option.id === "fast");
  const levels = inspecting
    ? (effortOption(preview)?.choices ??
      (previewAgent?.enabled
        ? remembered(providerKey(host, project, previewAgent.id, previewAgent.revision) + ":effort")
        : []))
    : (chat.status === "ready" || (working && model)) && effort
      ? effort.choices
      : [];
  function changeOpen(value: boolean) {
    setOpen(value);
    if (value) returnToPrompt.current = false;
    else setFilter(undefined);
  }
  const account = chat.accountState && "Account " + chat.accountState.replaceAll("_", " ");
  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      {anchor && <Popover.Anchor virtualRef={anchor} />}
      <Popover.Trigger
        ref={trigger}
        data-model-trigger=""
        className="text-action provider"
        aria-label={[activeAgent && "Select model", label, activeAgent && summary, warning]
          .filter(Boolean)
          .join(", ")}
        title={[label, next && "Next message", current, level, warning, account]
          .filter(Boolean)
          .join(" / ")}
        disabled={applying || (busy(chat) && !working && !preparing(chat))}
      >
        <AgentIcon provider={provider} />
        <span className="model-label">{current || "Select model"}</span>
        {current && level && <ModelEffort level={level} />}
      </Popover.Trigger>
      <ModelMenuContent
        side="top"
        onOpenAutoFocus={(event) => {
          const label = optionFocus.current;
          optionFocus.current = undefined;
          if (label && event.target instanceof HTMLElement && focusOption(event.target, label))
            event.preventDefault();
        }}
        aria-label="Select model"
        aria-describedby={showNote ? noteId : undefined}
        promptId={promptId}
        returnToPrompt={returnToPrompt}
      >
        {!available ? (
          <section className="no-providers">
            <span>No providers available</span>
            <button
              className="soft-btn"
              onClick={() => {
                changeOpen(false);
                onAgents();
              }}
            >
              Manage providers
            </button>
          </section>
        ) : (
          <>
            {open && chat.modelError && (
              <div role="alert" className="model-error">
                {chat.modelError}
              </div>
            )}
            <ModelMenu
              providers={providers}
              provider={provider}
              selectedId={selectedId}
              project={project}
              previews={previews}
              model={model}
              liveProvider={
                !awaitingSettings && (chat.status === "working" || chat.status === "ready")
                  ? provider
                  : undefined
              }
              session={{
                thread,
                chat,
                current,
                levelId,
                canSwitch,
                showNote,
                disabled: (agent) =>
                  changing || (agent === provider ? busy(chat) && !working : !canSwitch),
                connectionDisabled: (agent) =>
                  applying ||
                  changing ||
                  (agent === provider ? chat.status !== "idle" : !canSwitch),
                filter: [filter, setFilter],
                onReset: next && model ? () => stage(model.value) : undefined,
                onDone: () => {
                  returnToPrompt.current = true;
                  if (promptId) document.getElementById(promptId)?.focus({ preventScroll: true });
                },
              }}
              onClose={() => changeOpen(false)}
              onProvider={(agent) => {
                void selectModel(thread, agent, null, agent !== provider && history).catch(
                  host.report,
                );
              }}
              onSelect={({ agent: { id: agent }, choice: { id }, name, selected }, keyboard) => {
                const active = agent === provider;
                const handoff = !active && history;
                if (keyboard) {
                  returnToPrompt.current = true;
                  changeOpen(false);
                }
                if (selected && !pendingModel() && !chat.modelError) return;
                if (defer || (active && pendingModel())) stage(id);
                else {
                  const request = selectModel(thread, agent, id, handoff);
                  if (onChoosing) onChoosing(id, name, request);
                  else void request.catch(host.report);
                }
              }}
            >
              {levels.length > 0 && (
                <section className="model-options" role="group" aria-label="Effort">
                  <span>Effort</span>
                  <div>
                    {levels.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        title={choice.group ?? undefined}
                        aria-pressed={!inspecting && choice.id === levelId}
                        disabled={applying || changing || inspecting}
                        onClick={() => {
                          if (inspecting || !effort) return;
                          const pending = pendingModel();
                          if (choice.id === levelId && !pending) return;
                          const target = pending ?? (defer && selectedId);
                          if (target) stage(target, choice.id);
                          else void setOption(thread.id, effort.id, choice.id);
                        }}
                      >
                        <EffortBars level={choice.name} />
                        {choice.name}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </ModelMenu>
            {chat.status !== "ready" && (
              <footer className="model-footer">
                <div className="session-choice">
                  <span>Access</span>
                  {chat.status === "idle" &&
                  activeAgent?.enabled &&
                  !thread.pendingSession &&
                  !thread.newWorktree &&
                  !chat.queue.length ? (
                    <button
                      type="button"
                      className="text-action"
                      disabled={disconnected || changing}
                      onClick={() =>
                        void selectModel(thread, provider, null, false).catch(host.report)
                      }
                    >
                      Connect to choose access
                    </button>
                  ) : (
                    <span>
                      {working
                        ? mode
                          ? approvalName(mode)
                          : "Available between turns"
                        : chat.status === "starting"
                          ? "Connecting\u2026"
                          : "Start a session to choose access"}
                    </span>
                  )}
                </div>
                {speed && <SessionOption thread={thread} option={speed} pending />}
              </footer>
            )}
            {thread.quotaPause && (
              <small className="handoff-note">
                Similar models are estimates. Models on one account may share a limit.
              </small>
            )}
            {showNote && (
              <small id={noteId} className="handoff-note">
                {paused
                  ? history
                    ? "Switching providers resets access. Queued messages stay paused. Resuming sends them and conversation history to the provider you choose."
                    : "Queued messages stay paused. Resuming sends them to the provider you choose."
                  : "Switching providers resets access and shares history on your next message."}
              </small>
            )}
            {chat.status === "ready" && (
              <footer className="model-footer">
                {!mode && <small>Access unavailable for this session</small>}
                {mode && (
                  <SessionOption
                    thread={thread}
                    option={mode}
                    revision={chat.approvalRevision}
                    pending={disconnected || applying || changing || !!chat.pendingMode}
                  />
                )}
                {other.map((option) => (
                  <SessionOption
                    key={option.id}
                    thread={thread}
                    option={option}
                    pending={applying || changing}
                  />
                ))}
              </footer>
            )}
          </>
        )}
      </ModelMenuContent>
    </Popover.Root>
  );
}
