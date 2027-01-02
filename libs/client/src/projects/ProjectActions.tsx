import { observeRequest, requestMessage } from "../observeRequest";
import { useFormDiscard } from "../host/editorDrafts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Play, RefreshCw, X } from "lucide-react";
import type {
  ProjectAction,
  ProjectActions as Catalog,
  ProjectActionCommand,
  VerificationScope,
  WorktreeTarget,
  WorktreeHook,
  WorkspaceCommand,
} from "@tuki/protocol";
import type { TerminalEvent } from "../platform/workspace";
import { useChats } from "../chat/state";
import { usePreferences } from "../preferences/store";
import { ManagedJobs } from "./ManagedJobs";
import "./worktrees.css";
import "./project-actions.css";
import { browser } from "../browser/client";
import { projectUrl } from "../platform/browser";
import { useHost } from "../host/host";

export type ActionTab = { id: string; root: string; label: string; pending: TerminalEvent[] };
export type ActionContext = {
  root: string;
  threadId: string;
  checkout?: WorktreeTarget;
  trackedId?: string;
  hook?: WorktreeHook;
  launch?: boolean;
};

export function ProjectActions({
  context,
  close,
  started,
}: {
  context: ActionContext;
  close: () => void;
  started: (tab: ActionTab) => void;
}) {
  const host = useHost();
  const { root, threadId, checkout, trackedId, hook } = context;
  const [address, setAddress] = useState("");
  const localAddress = useRef<HTMLInputElement>(null);
  const [addressError, setAddressError] = useState("");
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [edit, setEdit] = useState<ProjectAction>();
  const [allowing, setAllowing] = useState<string>();
  const guard = useFormDiscard();
  const projects = useChats((s) => s.projects);
  const links = useChats((s) => s.threads[threadId]?.githubLinks);
  const pulls =
    context.launch || hook || checkout || trackedId
      ? []
      : (links ?? []).filter((l) => l.kind === "pull" && !l.trackedId);
  const [linkRevision, setLinkRevision] = useState("");
  const [extent, setExtent] = useState<VerificationScope>("focused");
  const stale = !!linkRevision && !pulls.some((link) => link.revision === linkRevision);
  const tracked = usePreferences((s) => s.trackedRepositories[root]) ?? [];
  const scope = { type: "projectActions", root, threadId, checkout, trackedId } as const;
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    setCatalog(undefined);
    setError("");
    setEdit(undefined);
    return observeRequest(
      host.platform.remote.request({
        type: "projectActions",
        root,
        threadId,
        checkout,
        trackedId,
        operation: { type: "inspect" },
      }),
      (data) => {
        // An unreadable file may define hooks. Say so instead of skipping them silently.
        const hooks = [...data.shared, ...data.local].some((a) => a.hook === hook);
        if (hook === "setup" && !hooks && !data.problem) dismiss();
        else setCatalog(data);
      },
      (err) => setError(requestMessage(err)),
    );
  }, [root, threadId, checkout, trackedId, refresh, hook]);

  async function submit(
    command:
      | Extract<WorkspaceCommand, { type: "trackRepository" | "untrackRepository" }>
      | (Extract<WorkspaceCommand, { type: "projectActions" }> & {
          operation: Exclude<ProjectActionCommand, { type: "run" }>;
        }),
  ) {
    setBusy(true);
    setError("");
    try {
      if (command.type === "projectActions") {
        setCatalog(await host.platform.remote.request(command));
        setEdit(undefined);
        setAllowing(undefined);
      } else await host.platform.remote.request(command);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  function change(operation: Exclude<ProjectActionCommand, { type: "run" }>) {
    void submit({ ...scope, operation });
  }
  async function run(action: ProjectAction, revision: string) {
    const id = crypto.randomUUID();
    const pending: TerminalEvent[] = [];
    // Register before sending. A short command can finish while xterm loads.
    const unsubscribe = host.platform.workspace.onTerminal(id, (event) => {
      if (pending.length >= 256) pending.shift();
      pending.push(event);
    });
    setBusy(true);
    setError("");
    try {
      await host.platform.remote.request({
        ...scope,
        operation: {
          type: "run",
          id: action.id,
          revision,
          terminalId: id,
          ...(linkRevision && { verification: { linkRevision, scope: extent } }),
        },
      });
      started({
        id,
        root: host.chats.getState().threads[threadId]?.workspace ?? root,
        label: action.label,
        pending,
      });
      close();
    } catch (err) {
      unsubscribe();
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  const revision = catalog?.revision ?? "";
  const blocked = busy || !!catalog?.conflict;
  const actions =
    catalog && [...catalog.shared, ...catalog.local].filter((a) => !hook || a.hook === hook);
  // An approval outlives its action, for example on another branch or in an unreadable file.
  const missing =
    !catalog || hook || checkout
      ? []
      : catalog.unattendedChanged.filter(
          (id) => ![...catalog.shared, ...catalog.local].some((a) => a.id === id),
        );
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content
          className="dialog worktrees project-actions"
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div className="row">
            <Play />
            <Dialog.Title>
              {context.launch ? "Run project" : hook ? "Worktree " + hook : "Project actions"}
            </Dialog.Title>
            <span className="spacer" />
            <button
              className="icon"
              aria-label="Refresh project actions"
              disabled={busy}
              onClick={() => guard.confirm(() => setRefresh((n) => n + 1))}
            >
              <RefreshCw />
            </button>
            <Dialog.Close className="icon" aria-label="Close project actions" disabled={busy}>
              <X />
            </Dialog.Close>
          </div>
          <Dialog.Description>{checkout?.path ?? root}</Dialog.Description>
          {context.launch && !edit && (
            <>
              <form
                className="project-address"
                onSubmit={(event) => {
                  event.preventDefault();
                  const url = projectUrl(address);
                  if (!url)
                    return setAddressError(
                      "Enter a port or a local address like localhost:3000. Leave out credentials, queries and fragments.",
                    );
                  setAddressError("");
                  setBusy(true);
                  void browser
                    .open(url)
                    .then(close)
                    .catch((reason: Error) => {
                      setBusy(false);
                      setAddressError(reason.message);
                    });
                }}
              >
                <label>
                  Already running? Enter a local address or port
                  <input
                    ref={localAddress}
                    placeholder="localhost:3000"
                    required
                    value={address}
                    onChange={(event) => {
                      setAddress(event.target.value);
                      setAddressError("");
                    }}
                  />
                </label>
                <button className="soft-btn" disabled={busy}>
                  Open local app
                </button>
              </form>
              {addressError && (
                <div role="alert" className="error-strip">
                  {addressError}
                </div>
              )}
              <h3>Start a server</h3>
              <p>
                Choose a command or add a local action. Set Optional preview to open the app when
                ready. If it fails, check the terminal.
              </p>
            </>
          )}
          <ManagedJobs />
          {error && (
            <div className="error-strip" role="alert">
              {error}
            </div>
          )}
          {!catalog && !error && <p role="status">Reading project actions…</p>}
          {catalog && (
            <>
              {catalog.problem && (
                <div className="error-strip" role="alert">
                  {catalog.problem} Fix the file, then refresh to use its actions.
                  {!hook && !catalog.conflict && " Local actions still work."}
                </div>
              )}
              {catalog.conflict && (
                <div className="error-strip" role="alert">
                  {catalog.conflict}
                  {hook && " Open Project actions in this checkout to edit local actions."}
                </div>
              )}
              {!catalog.conflict && !!actions?.length && (
                <p>
                  Review each command and the scripts it calls. It runs as your OS user. Trust lasts
                  until the server restarts or the configuration or checkout changes.
                </p>
              )}
              {actions?.length === 0 && !catalog.problem && !context.launch && (
                <p>
                  {hook
                    ? "No " + hook + " hooks configured."
                    : "Add a local action or share an actions list in tuki.json at the project root."}
                </p>
              )}
              {!!actions?.length && (!!pulls.length || stale) && (
                <fieldset disabled={blocked || !!edit}>
                  <label>
                    Record local result
                    <select value={linkRevision} onChange={(e) => setLinkRevision(e.target.value)}>
                      <option value="">Off</option>
                      {stale && (
                        <option disabled value={linkRevision}>
                          Link changed
                        </option>
                      )}
                      {pulls.map((link) => (
                        <option key={link.revision} value={link.revision}>
                          {link.repo} #{link.id} - {link.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  {linkRevision && (
                    <label>
                      Check scope
                      <select
                        value={extent}
                        onChange={(e) => setExtent(e.target.value === "full" ? "full" : "focused")}
                      >
                        <option value="focused">Focused check</option>
                        <option value="full">Full suite</option>
                      </select>
                    </label>
                  )}
                  {stale ? (
                    <p role="alert">Choose the pull request again or turn recording off.</p>
                  ) : (
                    linkRevision && (
                      <p>
                        Scope describes the command you choose below. It does not change what runs
                        or update GitHub.
                      </p>
                    )
                  )}
                </fieldset>
              )}
              <ul>
                {actions?.map((action) => {
                  const local = catalog.local.includes(action);
                  const trusted = catalog.trusted.includes(action.id);
                  const unattended = catalog.unattended.includes(action.id);
                  const changed = catalog.unattendedChanged.includes(action.id);
                  const allow = (allowed: boolean) =>
                    change({
                      type: "unattended",
                      revision,
                      id: action.id,
                      allowed,
                      setup: allowed && action.hook === "setup" ? true : undefined,
                    });
                  return (
                    <li key={`${local ? "local" : "shared"}:${action.id}`}>
                      <div>
                        <strong dir="auto">{action.label}</strong>
                        <span>
                          {local ? "Local" : "tuki.json"}
                          {action.resource && " · " + action.resource}
                          {action.hook && " · " + action.hook}
                          {unattended && " · unattended runs allowed"}
                          {changed && " · unattended runs need review"}
                        </span>
                        <small>ID · {action.id}</small>
                        <code dir="ltr">{action.command}</code>
                        {action.preview && <small>Open {action.preview} when ready</small>}
                        {context.launch && action.preview && !edit && (
                          <button
                            className="soft-btn"
                            disabled={busy}
                            onClick={() => {
                              setAddress(action.preview ?? "");
                              setAddressError("");
                              localAddress.current?.focus();
                            }}
                          >
                            Use this address
                          </button>
                        )}
                        <div className="row">
                          <button
                            className="soft-btn"
                            disabled={blocked || !!edit}
                            onClick={() =>
                              change({ type: "trust", revision, id: action.id, trusted: !trusted })
                            }
                          >
                            {trusted ? "Revoke trust" : "Trust command"}
                          </button>
                          {!context.launch && !checkout && trusted && !unattended && (
                            <button
                              className="soft-btn"
                              aria-expanded={allowing === action.id}
                              disabled={blocked || !!edit}
                              onClick={() => setAllowing(action.id)}
                            >
                              Allow unattended runs
                            </button>
                          )}
                          {!checkout && (unattended || changed) && (
                            <button
                              className="soft-btn"
                              disabled={busy || !!edit}
                              onClick={() => allow(false)}
                            >
                              Stop unattended runs
                            </button>
                          )}
                          {local && !hook && (
                            <>
                              <button
                                className="soft-btn"
                                disabled={blocked || !!edit}
                                onClick={() => setEdit(action)}
                              >
                                Edit
                              </button>
                              <button
                                className="soft-btn danger"
                                disabled={busy || !!edit}
                                onClick={() => change({ type: "delete", revision, id: action.id })}
                              >
                                Delete
                              </button>
                            </>
                          )}
                          <span className="spacer" />
                          <button
                            className="primary-btn"
                            disabled={blocked || stale || !trusted || !!edit}
                            onClick={() => void run(action, revision)}
                          >
                            Run <bdi>{action.label}</bdi>
                          </button>
                        </div>
                        {allowing === action.id && trusted && !unattended && (
                          <div
                            className="unattended"
                            role="group"
                            aria-label="Allow unattended runs"
                          >
                            <p>
                              Workflows in this project will run this command without asking,
                              including after a restart or a commit.{" "}
                              <strong>You also trust future code it runs.</strong> If an agent or a
                              teammate changes a script this command calls, the new version runs.
                            </p>
                            {action.hook === "setup" && (
                              <p>
                                New worktrees created from this branch will also run this setup
                                command before the first message. It can read copied files.
                              </p>
                            )}
                            <p>
                              Workflows stop using it if this command, the branch or the checkout
                              changes, until you review it or change it back. Running it yourself
                              still needs a review after a restart.
                            </p>
                            <div className="row">
                              <button
                                className="soft-btn"
                                disabled={busy}
                                onClick={() => setAllowing(undefined)}
                              >
                                Cancel
                              </button>
                              <span className="spacer" />
                              <button
                                className="primary-btn"
                                disabled={blocked}
                                onClick={() => allow(true)}
                              >
                                Trust future code and allow
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
                {missing.map((id) => (
                  <li key={"missing:" + id}>
                    <div>
                      <strong>{id}</strong>
                      <span>Missing here · unattended runs need review</span>
                      <p>
                        Tuki can’t find this action in this checkout. The approval applies again if
                        the action returns unchanged.
                      </p>
                      <div className="row">
                        <button
                          className="soft-btn"
                          disabled={busy || !!edit}
                          onClick={() =>
                            change({ type: "unattended", revision, id, allowed: false })
                          }
                        >
                          Stop unattended runs
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              {!hook &&
                (edit ? (
                  <form
                    key={edit.id}
                    {...guard.form}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const data = new FormData(e.currentTarget);
                      const value = (name: string) => String(data.get(name) ?? "").trim();
                      if (!edit.id && catalog.local.some((item) => item.id === value("id"))) {
                        setError("Choose a unique action ID or edit the existing action.");
                        return;
                      }
                      change({
                        type: "save",
                        revision,
                        action: {
                          id: value("id"),
                          label: value("label"),
                          command: value("command"),
                          ...(value("resource") && {
                            resource: value("resource") as ProjectAction["resource"],
                          }),
                          preview: value("preview") || null,
                          hook: (value("hook") || null) as WorktreeHook | null,
                        },
                      });
                    }}
                  >
                    <fieldset disabled={busy}>
                      <label>
                        Action ID
                        <input
                          name="id"
                          required
                          readOnly={!!edit.id}
                          pattern="[a-zA-Z0-9_\-]+"
                          defaultValue={edit.id}
                          placeholder="test"
                        />
                      </label>
                      <label>
                        Button label
                        <input
                          dir="auto"
                          name="label"
                          required
                          defaultValue={edit.label}
                          placeholder="Tests"
                        />
                      </label>
                      <label>
                        Command
                        <input
                          name="command"
                          required
                          defaultValue={edit.command}
                          placeholder="moon run root:verify --force"
                        />
                      </label>
                      <label>
                        Resource use
                        <select name="resource" defaultValue={edit.resource ?? ""}>
                          <option value="">Automatic</option>
                          <option value="light">Light · start immediately</option>
                          <option value="heavy">Heavy · build or test</option>
                          <option value="performance">Performance · run alone</option>
                        </select>
                      </label>
                      <label>
                        Worktree hook
                        <select name="hook" defaultValue={edit.hook ?? ""}>
                          <option value="">None</option>
                          <option value="setup">Setup</option>
                          <option value="cleanup">Cleanup</option>
                        </select>
                      </label>
                      <label>
                        Optional preview
                        <input
                          name="preview"
                          defaultValue={edit.preview ?? ""}
                          placeholder="http://localhost:3000"
                        />
                      </label>
                      <p>Keep secrets out of actions. Saving clears trust for this project.</p>
                      <div className="row">
                        <button
                          className="soft-btn"
                          type="button"
                          onClick={() => guard.confirm(() => setEdit(undefined))}
                        >
                          Cancel
                        </button>
                        <span className="spacer" />
                        <button className="primary-btn">Save action</button>
                      </div>
                    </fieldset>
                  </form>
                ) : (
                  <button
                    className="soft-btn"
                    disabled={blocked}
                    onClick={() =>
                      setEdit({ id: "", label: "", command: "", hook: null, preview: null })
                    }
                  >
                    Add local action
                  </button>
                ))}
            </>
          )}
          {!hook && !context.launch && (
            <>
              <h3>Tracked repositories</h3>
              <p>
                Choose an open Git folder. Switch repositories in Changes or Git worktrees. Agent
                access is separate in Session setup.
              </p>
              <ul>
                {tracked.map((repo) => (
                  <li key={repo.id}>
                    <div>{repo.path}</div>
                    <button
                      className="soft-btn"
                      disabled={busy}
                      onClick={() =>
                        void submit({ type: "untrackRepository", root, threadId, id: repo.id })
                      }
                    >
                      Untrack
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  const path = String(new FormData(e.currentTarget).get("path") ?? "");
                  void submit({ type: "trackRepository", root, threadId, path });
                }}
              >
                <select
                  required
                  name="path"
                  disabled={busy}
                  aria-label="Repository to track"
                  defaultValue=""
                >
                  <option value="">Choose an open folder</option>
                  {projects
                    .filter((p) => p !== root && !tracked.some((repo) => repo.path === p))
                    .map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                </select>
                <button className="soft-btn" disabled={busy}>
                  Track
                </button>
              </form>
            </>
          )}
          {hook && (
            <button className="soft-btn" disabled={busy} onClick={() => guard.confirm(close)}>
              Skip {hook}
            </button>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
