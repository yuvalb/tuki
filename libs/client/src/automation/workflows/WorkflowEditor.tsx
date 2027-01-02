import { observeRequest } from "../../observeRequest";
import { previewFor, useModelPreviews } from "../../chat/modelPreviews";
import { editorDrafts, useDiscard } from "../../host/editorDrafts";
import { useLayoutEffect, useEffect, useId, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  CircleCheck,
  CodeXml,
  ListOrdered,
  Plus,
  SquareTerminal,
  Trash2,
  X,
} from "lucide-react";
import type {
  ProjectActions,
  WorkflowAction,
  WorkflowAgent,
  WorkflowCondition,
  WorkflowDefinition,
  WorkflowStep,
  WorkflowTrigger,
} from "@tuki/protocol";
import { AgentIcon } from "../../agents/AgentIcon";
import { useAgents } from "../../agents/agents";
import { useChats } from "../../chat/store";
import { defaultTiming, TimingFields } from "../timing/TimingFields";
import { useProjectChoices, useProjectLabel, useProjectProvider } from "../../preferences/store";
import {
  canMoveStep,
  inputWarning,
  parseWorkflow,
  renameStep,
  workflowIssue,
} from "./workflowDraft";
import "../automation.css";
import "./workflow-editor.css";
import { useHost } from "../../host/host";

const kinds = {
  agents: { name: "Agents", icon: AgentIcon },
  approval: { name: "Approval", icon: CircleCheck },
  projectAction: { name: "Project action", icon: SquareTerminal },
};
const conditions = {
  success: "On success",
  failure: "On failure",
  always: "Always",
};
function newStep(
  type: WorkflowAction["type"],
  steps: WorkflowStep[],
  provider: string,
): WorkflowStep {
  const prefix = type === "projectAction" ? "action" : type;
  let id = prefix;
  for (let n = 2; steps.some((s) => s.id === id); n++) id = prefix + n;
  switch (type) {
    case "agents":
      return { id, run: { type, agents: [{ provider, prompt: "" }] } };
    case "approval":
      return { id, run: { type, question: "" } };
    case "projectAction":
      return { id, run: { type, actionId: "" } };
  }
}

function Trigger({
  value,
  change,
}: {
  value: WorkflowTrigger;
  change: (value: WorkflowTrigger) => void;
}) {
  return (
    <>
      <div className="schedule-pair">
        <label>
          Trigger
          <select
            value={value.type === "github" ? value.event : value.type}
            onChange={(e) => {
              switch (e.target.value) {
                case "manual":
                case "webhook":
                  return change({ type: e.target.value });
                case "schedule":
                  return change({ type: "schedule", timing: defaultTiming("interval") });
                case "issueOpened":
                case "pullRequestOpened":
                  return change({
                    type: "github",
                    event: e.target.value,
                    repo: value.type === "github" ? value.repo : "",
                  });
              }
            }}
          >
            <option value="manual">Run manually</option>
            <option value="schedule">Schedule</option>
            <option value="webhook">Signed webhook</option>
            <option value="issueOpened">GitHub issue opened</option>
            <option value="pullRequestOpened">GitHub pull request opened</option>
          </select>
        </label>
        {value.type === "github" && (
          <label>
            GitHub repository
            <input
              placeholder="owner/repository"
              value={value.repo}
              onChange={(e) => change({ ...value, repo: e.target.value })}
            />
          </label>
        )}
      </div>
      {value.type === "schedule" && (
        <TimingFields
          value={value.timing}
          onChange={(timing) => change({ type: "schedule", timing })}
        />
      )}
      {value.type !== "manual" && (
        <p>
          Automatic triggers start paused.
          {value.type !== "schedule" &&
            " Set up a signing key on the host before enabling this trigger."}
        </p>
      )}
    </>
  );
}

function ActionField({
  root,
  value,
  change,
}: {
  root: string;
  value: string;
  change: (id: string) => void;
}) {
  const host = useHost();
  const threadId = useChats((s) =>
    s.threads[s.selected]?.workspace === root ? s.selected : undefined,
  );
  const list = useId();
  const [catalog, setCatalog] = useState<ProjectActions | null>();
  useEffect(() => {
    setCatalog(undefined);
    if (!threadId || !host.platform?.remote) return;
    return observeRequest(
      host.platform.remote.request({
        type: "projectActions",
        root,
        threadId,
        operation: { type: "inspect" },
      }),
      setCatalog,
      () => setCatalog(null),
    );
  }, [root, threadId]);
  const actions = catalog && !catalog.conflict ? [...catalog.local, ...catalog.shared] : [];
  const action = actions.find((a) => a.id === value);
  return (
    <>
      <label>
        Action ID
        <input
          list={list}
          value={value}
          placeholder="check"
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <datalist id={list}>
        {actions.map((a) => (
          <option key={a.id} value={a.id}>
            {a.label}
          </option>
        ))}
      </datalist>
      {(catalog === null || !threadId) && (
        <p>Action suggestions unavailable. Enter the ID from Project actions.</p>
      )}
      {catalog?.conflict && <p>Resolve the conflict in Project actions before running.</p>}
      {action && (
        <p>
          <bdi>{action.label}</bdi> · <code>{action.command}</code>
        </p>
      )}
      <p>
        {action && catalog?.trusted.includes(value)
          ? "Trusted when last checked. Tuki checks again before running."
          : "Review this ID and choose Trust command in Project actions before running."}{" "}
        A nonzero exit code runs failure steps.
      </p>
    </>
  );
}

function AgentFields({
  root,
  agents,
  defaultProvider,
  sources,
  change,
}: {
  root: string;
  agents: WorkflowAgent[];
  defaultProvider: string;
  sources: string[];
  change: (agents: WorkflowAgent[]) => void;
}) {
  const installed = useAgents((s) => s.all);
  const prefixId = useId();
  // Agent entries have no wire ID and can have identical providers and prompts.
  const [keys, setKeys] = useState(() => agents.map((_, i) => i));
  const agentId = (key: number) => prefixId + "-agent-" + key;
  function remove(index: number) {
    const neighbor = keys[index + 1] ?? keys[index - 1]!;
    document.getElementById(agentId(neighbor))?.focus();
    setKeys(keys.toSpliced(index, 1));
    change(agents.toSpliced(index, 1));
  }
  const liveProvider = useChats((s) =>
    s.threads[s.selected]?.workspace === root ? s.threads[s.selected]?.provider : undefined,
  );
  const liveModel = useChats((s) => s.chats[s.selected]?.options.find((o) => o.id === "model"));
  const previews = useModelPreviews((s) =>
    s.data?.workspace === root ? s.data.providers : undefined,
  );
  const available = installed.filter((a) => a.enabled);
  return (
    <>
      {agents.map((agent, i) => {
        const inputs = agent.inputs ?? [];
        const choices = (
          (agent.provider === liveProvider ? liveModel : undefined) ??
          previewFor(
            previews,
            available.find((a) => a.id === agent.provider),
          ).find((o) => o.id === "model")
        )?.choices;
        const id = agentId(keys[i]!);
        const models = id + "-models";
        const update = (patch: Partial<WorkflowAgent>) =>
          change(agents.with(i, { ...agent, ...patch }));
        return (
          <div className="workflow-agent" key={id}>
            <div className="workflow-agent-head">
              <label>
                Agent {i + 1}
                <select
                  id={id}
                  value={agent.provider}
                  onChange={(e) => update({ provider: e.target.value, model: undefined })}
                >
                  {!available.some((a) => a.id === agent.provider) && (
                    <option disabled value={agent.provider}>
                      {agent.provider} (unavailable)
                    </option>
                  )}
                  {available.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Model {i + 1}
                <input
                  list={models}
                  value={agent.model ?? ""}
                  placeholder="Agent default"
                  onChange={(e) => update({ model: e.target.value || undefined })}
                />
                <datalist id={models}>
                  {choices?.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </datalist>
              </label>
              {agents.length > 1 && (
                <button
                  type="button"
                  className="workflow-icon"
                  aria-label={"Remove agent " + (i + 1)}
                  onClick={() => remove(i)}
                >
                  <X />
                </button>
              )}
            </div>
            <label>
              Prompt {i + 1}
              <textarea
                rows={2}
                placeholder="Describe the task for this agent"
                dir="auto"
                value={agent.prompt}
                onChange={(e) => update({ prompt: e.target.value })}
              />
            </label>
            {sources.length > 0 && (
              <div
                className="workflow-inputs"
                role="group"
                aria-label={"Inputs for agent " + (i + 1)}
              >
                <span>Include replies from</span>
                {sources.map((id) => {
                  const position = inputs.indexOf(id);
                  const included = position !== -1;
                  return (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={included}
                      disabled={!included && inputs.length >= 16}
                      onClick={() =>
                        update({
                          inputs: included ? inputs.toSpliced(position, 1) : [...inputs, id],
                        })
                      }
                    >
                      {included && <Check />}
                      {id}
                    </button>
                  );
                })}
                {inputs.length > 1 && (
                  <p className="workflow-reply-order">
                    Reply order <strong>{inputs.join(" → ")}</strong>
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="workflow-add-agent"
        disabled={agents.length >= 8 || !available.length}
        onClick={() => {
          setKeys([...keys, Math.max(-1, ...keys) + 1]);
          change([...agents, { provider: defaultProvider, prompt: "" }]);
        }}
      >
        <Plus />
        Add parallel agent
      </button>
    </>
  );
}

type EditorProps = {
  initial: {
    root: string;
    definition: WorkflowDefinition;
    target?: import("@tuki/protocol").WorkflowTarget;
  };
  pending: boolean;
  error: string;
  clearError: () => void;
  cancel: () => void;
  save: (root: string, definition: WorkflowDefinition) => void;
};

export const useWorkflowDraft = editorDrafts<{
  initial: EditorProps["initial"];
  root: string;
  draft: WorkflowDefinition;
  raw?: string;
  invalidId?: string;
  open: number;
}>();
export function WorkflowEditor({ initial, pending, error, clearError, cancel, save }: EditorProps) {
  const projects = useProjectChoices();
  const installed = useAgents((s) => s.all);
  const [saved, write] = useWorkflowDraft("editor");
  const [root, setRoot] = useState(saved?.root ?? initial.root);
  const projectLabel = useProjectLabel();
  const preferredProvider = useProjectProvider();
  const preferred = preferredProvider(root);
  const defaultProvider = installed.some((a) => a.enabled && a.id === preferred)
    ? preferred
    : (installed.find((a) => a.enabled)?.id ?? preferred);
  const [draft, setDraft] = useState(saved?.draft ?? initial.definition);
  // A row keeps its focus when its editable ID or its position changes.
  const [rowKeys, setRowKeys] = useState(() => draft.steps.map((_, i) => i));
  const [raw, setRaw] = useState(saved?.raw);
  const [invalidId, setInvalidId] = useState(saved?.invalidId);
  const [open, setOpen] = useState(saved?.open ?? 0);
  const [reviewed, setReviewed] = useState(false);
  const dirty =
    root !== initial.root ||
    invalidId !== undefined ||
    JSON.stringify(draft) !== JSON.stringify(initial.definition) ||
    (raw !== undefined && raw !== JSON.stringify(initial.definition, null, 2));
  useLayoutEffect(() => {
    write(dirty ? { initial, root, draft, raw, invalidId, open } : undefined);
  }, [dirty, initial, root, draft, raw, invalidId, open, write]);
  const guard = useDiscard(dirty, true);
  const dismiss = () => guard.confirm(cancel);
  const visual = raw === undefined;
  const { steps, trigger } = draft;
  const selected = steps[open];
  let definition = draft;
  let parseError = "";
  if (!visual && raw !== JSON.stringify(draft, null, 2)) {
    try {
      definition = parseWorkflow(raw);
    } catch (e) {
      parseError = (e as Error).message;
    }
  }
  const unavailable = definition.steps.find(
    (s) =>
      s.run.type === "agents" &&
      s.run.agents.some((a) => !installed.some((i) => i.id === a.provider && i.enabled)),
  );
  const issue =
    parseError ||
    (invalidId !== undefined &&
      "Use a unique step ID with 1 to 48 letters, digits, hyphens or underscores.") ||
    (!projects.includes(root) && "Choose an open project.") ||
    workflowIssue(definition) ||
    (unavailable && "Choose an enabled agent for step " + unavailable.id + ".");
  const warning = !issue && inputWarning(definition.steps);
  function resetReview() {
    setReviewed(false);
    clearError();
  }
  function change(patch: Partial<WorkflowDefinition>) {
    resetReview();
    setDraft({ ...draft, ...patch });
  }
  function updateStep(patch: Partial<WorkflowStep>) {
    if (selected) change({ steps: steps.with(open, { ...selected, ...patch }) });
  }
  function move(index: number, delta: -1 | 1) {
    const other = index + delta;
    const next = steps.with(index, steps[other]!).with(other, steps[index]!);
    setRowKeys(rowKeys.with(index, rowKeys[other]!).with(other, rowKeys[index]!));
    change({ steps: next });
    setOpen(next.indexOf(selected!));
  }
  function remove(index: number) {
    const next = steps.filter((_, i) => i !== index);
    setRowKeys(rowKeys.filter((_, i) => i !== index));
    setOpen(open === index ? Math.min(index, next.length - 1) : next.indexOf(selected!));
    change({ steps: next });
  }
  function rename(id: string) {
    if (!selected) return;
    const next = renameStep(steps, open, id);
    setInvalidId(next === steps && id !== selected.id ? id : undefined);
    change({ steps: next });
  }
  return (
    <form
      className="schedule-form workflow-editor"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          if (!pending) dismiss();
        }
      }}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!reviewed || pending || issue) return;
        const currentIssue = workflowIssue(definition);
        if (currentIssue) {
          setReviewed(false);
          return;
        }
        save(root, definition);
      }}
    >
      {guard.dialog}
      <fieldset disabled={pending}>
        <div className="workflow-editor-bar">
          <h2>{initial.target ? "Edit workflow" : "Workflow template"}</h2>
          <div role="group" aria-label="Editor mode" className="workflow-modes">
            <button
              type="button"
              aria-pressed={visual}
              disabled={!!parseError}
              onClick={() => {
                if (visual) return;
                setDraft(definition);
                setRowKeys(definition.steps.map((_, i) => i));
                setOpen(
                  Math.max(
                    0,
                    definition.steps.findIndex((s) => s.id === selected?.id),
                  ),
                );
                setRaw(undefined);
              }}
            >
              <ListOrdered />
              Visual
            </button>
            <button
              type="button"
              aria-pressed={!visual}
              disabled={invalidId !== undefined}
              onClick={() => {
                if (visual) setRaw(JSON.stringify(draft, null, 2));
              }}
            >
              <CodeXml />
              JSON
            </button>
          </div>
        </div>
        <div className={visual ? "schedule-pair" : undefined}>
          {visual && (
            <label>
              Workflow name
              <input
                dir="auto"
                value={draft.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
          )}
          <label>
            Project
            <select
              disabled={!!initial.target}
              value={root}
              onChange={(e) => {
                resetReview();
                setRoot(e.target.value);
              }}
            >
              {!projects.includes(root) && (
                <option disabled value={root}>
                  {root} (unavailable)
                </option>
              )}
              {projects.map((path) => (
                <option key={path} value={path}>
                  {projectLabel(path)} — {path}
                </option>
              ))}
            </select>
          </label>
        </div>
        {visual ? (
          <>
            <Trigger value={trigger} change={(trigger) => change({ trigger })} />
            <div className="workflow-step-title">
              <h2>Steps</h2>
              <small>{steps.length} / 16</small>
            </div>
            <ol className="workflow-path">
              {steps.map(({ id, run, when }, index) => {
                const expanded = index === open;
                const { name, icon: Icon } = kinds[run.type];
                const consumers = steps.filter(
                  (s) =>
                    s.run.type === "agents" && s.run.agents.some((a) => a.inputs?.includes(id)),
                );
                const summary =
                  run.type === "agents"
                    ? run.agents
                        .map(
                          (agent) =>
                            installed.find((a) => a.id === agent.provider)?.name ?? agent.provider,
                        )
                        .join(" + ")
                    : run.type === "approval"
                      ? run.question
                      : run.actionId;
                const locked = invalidId !== undefined;
                return (
                  <li key={rowKeys[index]} className={expanded ? "is-open" : undefined}>
                    <div className="workflow-node">
                      <button
                        type="button"
                        className="workflow-toggle"
                        aria-expanded={expanded}
                        disabled={locked}
                        onClick={() => setOpen(expanded ? -1 : index)}
                      >
                        <span className="workflow-symbol">
                          <Icon />
                        </span>
                        <span className="workflow-title">
                          <strong>{id}</strong>
                          <small>
                            {name}
                            {summary && " · " + summary}
                          </small>
                        </span>
                        <span className="workflow-when" data-when={when}>
                          {conditions[when ?? "success"]}
                        </span>
                        <ChevronDown className="workflow-expand" />
                      </button>
                      <div className="workflow-order">
                        <button
                          className="workflow-icon"
                          type="button"
                          aria-label={"Move " + id + " up"}
                          title="Move up"
                          disabled={locked || !canMoveStep(steps, index, -1)}
                          onClick={() => move(index, -1)}
                        >
                          <ArrowUp />
                        </button>
                        <button
                          className="workflow-icon"
                          type="button"
                          aria-label={"Move " + id + " down"}
                          title="Move down"
                          disabled={locked || !canMoveStep(steps, index, 1)}
                          onClick={() => move(index, 1)}
                        >
                          <ArrowDown />
                        </button>
                        <button
                          className="workflow-icon"
                          type="button"
                          aria-label={"Remove " + id}
                          title={
                            consumers.length
                              ? "Replies are used by " + consumers.map((s) => s.id).join(", ")
                              : "Remove step"
                          }
                          disabled={locked || !!consumers.length}
                          onClick={() => remove(index)}
                        >
                          <Trash2 />
                        </button>
                      </div>
                    </div>
                    {expanded && (
                      <div className="workflow-fields">
                        <div className="schedule-pair">
                          <label>
                            Step ID
                            <input
                              spellCheck={false}
                              value={invalidId ?? id}
                              aria-invalid={locked}
                              onChange={(e) => rename(e.target.value)}
                            />
                          </label>
                          <label>
                            Run when
                            <select
                              value={when ?? "success"}
                              onChange={(e) =>
                                updateStep({ when: e.target.value as WorkflowCondition })
                              }
                            >
                              {Object.entries(conditions).map(([key, label]) => (
                                <option key={key} value={key}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                        {when === "failure" && (
                          <p>Runs if any earlier step failed. The run still counts as failed.</p>
                        )}
                        {when === "always" && (
                          <p>
                            Runs after success or failure. Cancellation, rejection or interruption
                            stops the run.
                          </p>
                        )}
                        {run.type === "approval" && (
                          <label>
                            Approval question
                            <textarea
                              rows={2}
                              dir="auto"
                              value={run.question}
                              onChange={(e) =>
                                updateStep({ run: { type: "approval", question: e.target.value } })
                              }
                            />
                          </label>
                        )}
                        {run.type === "projectAction" && (
                          <ActionField
                            key={root}
                            root={root}
                            value={run.actionId}
                            change={(actionId) =>
                              updateStep({ run: { type: "projectAction", actionId } })
                            }
                          />
                        )}
                        {run.type === "agents" && (
                          <AgentFields
                            root={root}
                            agents={run.agents}
                            defaultProvider={defaultProvider}
                            sources={steps
                              .slice(0, index)
                              .filter((s) => s.run.type === "agents")
                              .map((s) => s.id)}
                            change={(agents) => updateStep({ run: { type: "agents", agents } })}
                          />
                        )}
                        {!!consumers.length && (
                          <p>
                            Replies used by {consumers.map((s) => s.id).join(", ")}. Unlink them
                            there before removing this step.
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
            <div className="workflow-add" role="group" aria-label="Add a step">
              {(Object.keys(kinds) as WorkflowAction["type"][]).map((type) => (
                <button
                  key={type}
                  type="button"
                  disabled={
                    steps.length >= 16 ||
                    invalidId !== undefined ||
                    (type === "agents" && !installed.some((a) => a.enabled))
                  }
                  onClick={() => {
                    change({ steps: [...steps, newStep(type, steps, defaultProvider)] });
                    setOpen(steps.length);
                    setRowKeys([...rowKeys, Math.max(-1, ...rowKeys) + 1]);
                  }}
                >
                  <Plus />
                  Add {kinds[type].name.toLowerCase()}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <label>
              Template JSON
              <textarea
                className="workflow-code"
                rows={18}
                spellCheck={false}
                value={raw}
                onChange={(e) => {
                  resetReview();
                  setRaw(e.target.value);
                }}
              />
            </label>
            {parseError && (
              <button
                className="workflow-revert"
                type="button"
                onClick={() =>
                  guard.confirm(() => {
                    resetReview();
                    setRaw(undefined);
                  })
                }
              >
                Discard JSON edits
              </button>
            )}
            <details>
              <summary>Template syntax and trigger examples</summary>
              <p>
                Use <code>when</code> to choose <code>success</code>, <code>failure</code> or{" "}
                <code>always</code>. Put up to eight agents in a step and add <code>inputs</code> to
                include earlier replies.
              </p>
              <p>
                Choose <strong>Trust command</strong> in Project actions before using an action ID.
              </p>
              <pre>
                {JSON.stringify({
                  id: "verify",
                  run: { type: "projectAction", actionId: "check" },
                } satisfies WorkflowStep)}
              </pre>
              <p>
                Automatic triggers start paused. Replace the trigger object with one of these
                examples.
              </p>
              <pre>
                {[
                  { type: "schedule", timing: { type: "interval", minutes: 60 } },
                  { type: "webhook" },
                  { type: "github", repo: "owner/repo", event: "issueOpened" },
                  { type: "github", repo: "owner/repo", event: "pullRequestOpened" },
                ]
                  .map((item) => JSON.stringify(item))
                  .join("\n")}
              </pre>
            </details>
          </>
        )}
        <p>
          Agents share the project folder and can change files. Keep secrets out of templates. Check
          which command each action ID runs in this project.
        </p>
        {(issue || error || warning) && <p role="alert">{issue || error || warning}</p>}
        {initial.target && (
          <p>
            Saving keeps earlier runs and pauses automatic triggers. Review the changes before
            enabling a trigger again.
          </p>
        )}
        <label className="workflow-review">
          <input
            type="checkbox"
            disabled={!!issue}
            checked={reviewed && !issue}
            onChange={(e) => setReviewed(e.target.checked)}
          />
          I reviewed the steps and destination project.
        </label>
        <div className="schedule-buttons">
          <button type="button" onClick={dismiss}>
            Cancel
          </button>
          <button className="schedule-primary" disabled={!!issue || !reviewed}>
            {initial.target ? "Save changes" : "Save template"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
