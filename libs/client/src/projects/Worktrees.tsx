import { observeRequest, requestMessage } from "../observeRequest";
import { Modal } from "../app/Modal";
import { Repository } from "../workspace/Repository";
import * as Dialog from "@radix-ui/react-dialog";
import { GitBranch, RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { WorkspaceCommand, WorktreeInfo, WorktreeList, WorktreeMode } from "@tuki/protocol";
import type { Thread } from "../model/model";
import { usePreferences } from "../preferences/store";
import type { ActionContext } from "./ProjectActions";
import { BranchFields } from "./BranchFields";
import { useHost } from "../host/host";

type Props = {
  thread: Thread;
  close: () => void;
  created?: (id: string) => void;
  cleanup?: (context: ActionContext) => void;
};
export function Worktrees(props: Props) {
  const { thread } = props;
  const tracked = usePreferences((s) => s.trackedRepositories[thread.workspace]);
  const [id, setId] = useState("");
  const selected = thread.worktreeProposal ? undefined : tracked?.find((r) => r.id === id);
  const picker = !thread.worktreeProposal && !!tracked?.length && (
    <select
      aria-label="Worktree repository"
      value={selected?.id ?? ""}
      onChange={(e) => setId(e.target.value)}
    >
      <option value="">{thread.workspace}</option>
      {tracked.map((r) => (
        <option key={r.id} value={r.id}>
          {r.path}
        </option>
      ))}
    </select>
  );
  return (
    <CheckoutDialog
      key={selected?.id ?? ""}
      {...props}
      picker={picker}
      root={selected?.path ?? thread.workspace}
      trackedId={selected?.id}
    />
  );
}
function CheckoutDialog({
  thread,
  close,
  created,
  cleanup,
  root,
  trackedId,
  picker,
}: Props & { root: string; trackedId?: string; picker: React.ReactNode }) {
  const host = useHost();
  const { id: threadId, worktreeProposal: proposal } = thread;
  const [list, setList] = useState<WorktreeList>();
  const [refresh, setRefresh] = useState(0);
  const [branch, setBranch] = useState(proposal?.branch ?? "");
  const [ref, setRef] = useState("");
  const [mode, setMode] = useState<WorktreeMode>(proposal ? "moveDraft" : "child");
  const [remove, setRemove] = useState<WorktreeInfo>();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [error, setError] = useState("");
  const base = list?.bases.find((entry) => entry.name === ref);
  const proposed = !!proposal;

  useEffect(() => {
    setError("");
    setRemove(undefined);
    setList(undefined);
    return observeRequest(
      host.platform.remote.request({ type: "worktrees", root, threadId, trackedId }),
      (data) => {
        const hint = proposal?.base;
        const match = data.bases.find(({ name }) =>
          [hint, "refs/heads/" + hint, "refs/remotes/" + hint].includes(name),
        );
        setList(data);
        setRef(hint ? (match?.name ?? "") : (data.bases[0]?.name ?? ""));
        if (!proposed && !data.canMoveDraft) setMode((m) => (m === "moveDraft" ? "child" : m));
      },
      (err) => setError(requestMessage(err)),
    );
  }, [root, threadId, proposal?.base, proposed, refresh, trackedId]);

  async function perform(
    command: Extract<
      WorkspaceCommand,
      { type: "createWorktree" | "openWorktree" | "removeWorktree" }
    >,
  ) {
    setPending(true);
    setError("");
    try {
      if (command.type === "createWorktree") {
        const id = await host.platform.remote.request(command);
        created?.(id);
      } else await host.platform.remote.request(command);
      if (command.type === "removeWorktree") setRefresh((n) => n + 1);
      else close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal className="worktrees" onDismiss={pending ? undefined : close}>
      <div className="row">
        <GitBranch />
        <Dialog.Title>Git worktrees</Dialog.Title>
        <span className="spacer" />
        <button
          className="icon"
          aria-label="Refresh worktrees"
          disabled={pending}
          onClick={() => setRefresh((n) => n + 1)}
        >
          <RefreshCw />
        </button>
        <Dialog.Close className="icon" aria-label="Close worktrees" disabled={pending}>
          <X />
        </Dialog.Close>
      </div>
      <Dialog.Description>{root}</Dialog.Description>
      {picker}
      {outcome && <p role="status">{outcome}</p>}
      {error && (
        <div className="error-strip" role="alert">
          {error}
        </div>
      )}
      {!list && !error && <p role="status">Reading branches…</p>}
      {list && !remove && (
        <>
          {list.bases.length ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (base && branch.trim() && !pending)
                  void perform({
                    type: "createWorktree",
                    trackedId,
                    root,
                    threadId,
                    mode,
                    branch: branch.trim(),
                    base,
                  });
              }}
            >
              <fieldset disabled={pending}>
                <BranchFields
                  branch={branch}
                  setBranch={setBranch}
                  bases={list.bases}
                  selected={ref}
                  setRef={setRef}
                />
                {proposal ? (
                  <p>
                    The agent requested a separate checkout. Review the branch and base before
                    moving this draft.
                  </p>
                ) : (
                  <label>
                    Conversation
                    <select value={mode} onChange={(e) => setMode(e.target.value as WorktreeMode)}>
                      <option value="child">New subthread</option>
                      <option value="continue">Subthread with recent messages</option>
                      <option value="moveDraft" disabled={!list.canMoveDraft}>
                        Move this unsent draft
                      </option>
                    </select>
                  </label>
                )}
                {mode === "moveDraft" && !list.canMoveDraft && (
                  <p role="alert">
                    Clear the session setup and disconnect before moving an unsent draft.
                  </p>
                )}
                <p>
                  Only committed files are copied. The new session starts when you connect or send.
                  {mode === "continue" && " Review the copied text in the draft before sending."}
                </p>
                <button
                  className="primary-btn"
                  disabled={!base || !branch.trim() || (mode === "moveDraft" && !list.canMoveDraft)}
                >
                  {pending ? "Working…" : "Create worktree"}
                </button>
              </fieldset>
            </form>
          ) : (
            <p>Make an initial commit before creating a worktree.</p>
          )}
          <h3>Checkouts</h3>
          <ul>
            {list.checkouts.map((row) => (
              <li key={row.path}>
                <div>
                  <strong>{row.branch ?? "Detached HEAD"}</strong>{" "}
                  <code>{row.head.slice(0, 8)}</code>
                  {row.current && <span>Current</span>}
                  {row.locked && <span>Locked</span>}
                  {row.missing && <span>Missing</span>}
                  <small>{row.path}</small>
                  {row.managed && (row.removalBlocker || row.inUse) && (
                    <small>{row.removalBlocker ?? "This checkout is still in use."}</small>
                  )}
                </div>
                {!row.current && !row.missing && !proposal && (
                  <>
                    {row.branch && host.platform.capabilities.manageHost && (
                      <Repository
                        threadId={threadId}
                        target={trackedId ? { threadId, id: trackedId } : undefined}
                        root={root}
                        busy={pending}
                        cloneOnly={false}
                        from={row.branch}
                        changed={(text) => {
                          setOutcome(text);
                          setRefresh((n) => n + 1);
                          window.dispatchEvent(new Event("tuki:git-changed"));
                        }}
                      />
                    )}
                    <button
                      className="soft-btn"
                      disabled={pending}
                      aria-label={"New thread in " + row.path}
                      onClick={() =>
                        void perform({
                          type: "openWorktree",
                          threadId,
                          root,
                          trackedId,
                          target: row,
                        })
                      }
                    >
                      New thread
                    </button>
                    {row.managed &&
                      row.removalBlocker &&
                      !row.inUse &&
                      !row.locked &&
                      row.branch &&
                      cleanup && (
                        <button
                          className="soft-btn"
                          disabled={pending}
                          onClick={() =>
                            cleanup({
                              root,
                              threadId,
                              trackedId,
                              checkout: row,
                              hook: "cleanup",
                            })
                          }
                        >
                          Review cleanup hooks
                        </button>
                      )}
                    {row.managed && (
                      <button
                        className="icon"
                        disabled={
                          pending || !!row.removalBlocker || row.inUse || row.locked || !row.branch
                        }
                        aria-label={"Remove worktree " + row.path}
                        onClick={() => setRemove(row)}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {remove && (
        <>
          <h3>Remove this checkout?</h3>
          {cleanup && (
            <button
              className="soft-btn"
              disabled={pending}
              onClick={() =>
                cleanup({ root, threadId, trackedId, checkout: remove, hook: "cleanup" })
              }
            >
              Review cleanup hooks
            </button>
          )}
          <p>{remove.path}</p>
          <p>
            Git will remove this folder and keep the branch <strong>{remove.branch}</strong>. Save
            all local files and close its terminals first.
          </p>
          <div className="row">
            <button className="soft-btn" disabled={pending} onClick={() => setRemove(undefined)}>
              Cancel
            </button>
            <button
              className="soft-btn danger"
              disabled={pending}
              onClick={() =>
                void perform({
                  type: "removeWorktree",
                  threadId,
                  root,
                  trackedId,
                  target: remove,
                })
              }
            >
              Remove checkout
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
