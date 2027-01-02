import { observeRequest, requestMessage } from "../observeRequest";
import { useEffect, useState } from "react";
import { FolderPlus, Plus, RefreshCw } from "lucide-react";
import type { ProjectContext, ProjectEdit } from "@tuki/protocol";
import type { Thread } from "../chat/history";
import { useChats, useChatActions } from "../chat/store";
import { FolderDialog } from "./FolderDialog";
import { IconButton } from "../app/IconButton";
import { perHost, useHost } from "../host/host";

// Unsaved text survives switching panels without entering the workspace snapshot or browser storage.
const editsFor = perHost(() => new Map<string, ProjectEdit>());

export function ProjectEditor({
  projectId,
  thread,
  onDraft,
}: {
  projectId: string;
  thread: Thread;
  onDraft?: () => void;
}) {
  const host = useHost();
  const edits = editsFor(host);
  const { newThread, setDraft } = useChatActions();
  const { id: threadId, sessionId } = thread;
  const folders = useChats((s) => s.projectFolders);
  const connected = useChats((s) => {
    const status = s.chats[threadId]?.status;
    return !!status && status !== "idle" && status !== "starting";
  });
  const [context, setContext] = useState<ProjectContext>();
  const [edit, setEdit] = useState(() => edits.get(projectId));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [linking, setLinking] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setError("");
    return observeRequest(
      host.platform.remote.request({ type: "projectContext", threadId, projectId }),
      setContext,
      (reason) => setError(requestMessage(reason)),
    );
  }, [projectId, threadId, sessionId, connected, refresh]);

  function change(key: "instructions" | "memory" | "notes", text: string) {
    if (!context) return;
    const { revision, instructions, memory, notes } = edit ?? context;
    const next = { revision, instructions, memory, notes, [key]: text };
    edits.set(projectId, next);
    setEdit(next);
    setSaved(false);
  }
  async function save() {
    if (!edit || pending) return;
    setPending(true);
    setError("");
    try {
      const next = await host.platform.remote.request({
        type: "saveProjectContext",
        threadId,
        projectId,
        ...edit,
      });
      if (edits.get(projectId) === edit) {
        edits.delete(projectId);
        setEdit(undefined);
        setContext(next);
        setSaved(true);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  }
  async function linkFolder(root: string) {
    await host.platform.remote.request({ type: "linkFolder", threadId, projectId, root });
  }
  async function link() {
    if (!host.platform.chooseFolder) return setLinking(true);
    setPending(true);
    setError("");
    try {
      const root = await host.platform.chooseFolder();
      if (root) await linkFolder(root);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setPending(false);
    }
  }
  function append(text: string) {
    const current = host.chats.getState().threads[threadId];
    if (!current) return;
    setDraft(threadId, current.draft ? current.draft + "\n\n" + text : text);
    onDraft?.();
  }
  const draft = edit ?? context;
  const changed = edit && context && edit.revision !== context.revision;
  return (
    <div className="project-editor">
      <div className="row">
        <strong>Project context</strong>
        <div className="spacer" />
        {!pending && (
          <IconButton
            icon={RefreshCw}
            title="Refresh project context"
            run={() => {
              setSaved(false);
              setRefresh((n) => n + 1);
            }}
          />
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!context && !error && <p role="status">Loading project context…</p>}
      {context && draft && (
        <>
          <code>{context.directory}</code>
          <label>
            Instructions
            <textarea
              dir="auto"
              rows={4}
              value={draft.instructions}
              disabled={pending}
              onChange={(e) => change("instructions", e.target.value)}
            />
          </label>
          <p>
            {connected && context.applied && draft.instructions === context.instructions
              ? "The current agent accepted these instructions."
              : "Saved instructions apply to new agent sessions across this project. Reconnect an existing agent to apply changes."}
          </p>
          <p>
            Memory and notes stay local unless you add them to the draft. Review the draft before
            sending.
          </p>
          {(["memory", "notes"] as const).map((key) => (
            <div key={key}>
              <div className="row">
                <label htmlFor={"project-" + key}>{key === "memory" ? "Memory" : "Notes"}</label>
                <div className="spacer" />
                <button
                  className="text-action"
                  disabled={!draft[key].trim()}
                  onClick={() => append(draft[key])}
                >
                  Add {key} to draft
                </button>
              </div>
              <textarea
                dir="auto"
                id={"project-" + key}
                rows={3}
                value={draft[key]}
                disabled={pending}
                onChange={(e) => change(key, e.target.value)}
              />
            </div>
          ))}
          {changed && (
            <p role="alert">
              The saved context changed. Copy your edits before discarding them to load the latest
              version.
            </p>
          )}
          <div className="row">
            <button
              className="primary-btn"
              disabled={!edit || pending || changed}
              onClick={() => void save()}
            >
              Save context
            </button>
            {edit && (
              <button
                className="soft-btn"
                disabled={pending}
                onClick={() => {
                  edits.delete(projectId);
                  setEdit(undefined);
                  setRefresh((n) => n + 1);
                }}
              >
                Discard edits
              </button>
            )}
            {saved && <span role="status">Context saved</span>}
          </div>
        </>
      )}
      <div className="row project-links">
        <strong>Linked folders</strong>
        <div className="spacer" />
        <button className="soft-btn" disabled={pending} onClick={() => void link()}>
          <FolderPlus /> Link folder
        </button>
      </div>
      <p>
        Start a thread in a folder to work there. Linking a folder gives no extra access to this
        session.
      </p>
      {linking && (
        <FolderDialog title="Link folder" submit={linkFolder} close={() => setLinking(false)} />
      )}
      {folders
        ?.filter((f) => f.id === projectId)
        .map((f) => (
          <div className="row" key={f.root}>
            <div>
              <strong>
                {f.root === thread.workspace
                  ? "Working folder"
                  : f.kind === "worktree"
                    ? "Worktree"
                    : f.primary
                      ? "Main folder"
                      : "Linked folder"}
              </strong>
              <code>{f.root}</code>
            </div>
            <div className="spacer" />
            <IconButton
              icon={Plus}
              title={"New thread in " + f.root}
              run={() => newThread(f.root)}
            />
          </div>
        ))}
    </div>
  );
}
