import { observeRequest } from "../observeRequest";
import { useEffect, useState, type ReactNode } from "react";
import type { RepositoryInfo, RepositoryTarget } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats } from "../chat/store";
import { BranchHistory } from "./BranchHistory";
import { TurnChanges } from "./TurnChanges";
import { useWorkspaceRefresh } from "./useWorkspaceRefresh";

type Scope = "uncommitted" | "turn" | "branch" | "commit";

export function ChangeScopes({
  threadId,
  root,
  repository,
  picker,
  initialTurn,
  children,
}: {
  threadId: string;
  root: string;
  repository?: RepositoryTarget;
  picker: ReactNode;
  initialTurn?: string;
  children: ReactNode;
}) {
  const host = useHost();
  const [scope, select] = useState<Scope>(initialTurn && !repository ? "turn" : "uncommitted");
  const [requested, setRequested] = useState(initialTurn);
  if (!host.platform.capabilities.manageHost) return children;
  return (
    <div className="ws-panel">
      {picker}
      <div className="ws-toolbar ws-scope">
        <label>
          Show
          <select
            aria-label="Change scope"
            value={scope}
            onChange={(e) => {
              setRequested(undefined);
              select(e.target.value as Scope);
            }}
          >
            {!repository && <option value="turn">Last turn</option>}
            <option value="uncommitted">Uncommitted</option>
            <option value="branch">Branch</option>
            <option value="commit">Commit</option>
          </select>
        </label>
      </div>
      {scope === "uncommitted" ? (
        children
      ) : (
        <section className="ws-scope-body" aria-label="Git changes">
          {scope === "turn" ? (
            <TurnScope requested={requested} threadId={threadId} root={root} />
          ) : (
            <HistoryScope key={scope} scope={scope} root={root} target={repository} />
          )}
        </section>
      )}
    </div>
  );
}

function TurnScope({
  requested,
  threadId,
  root,
}: {
  requested?: string;
  threadId: string;
  root: string;
}) {
  const host = useHost();
  const turn = useChats(
    (s) => s.chats[threadId]?.entries.findLast((e) => e.turnBoundary || e.turnChanges)?.turnChanges,
  );
  const [version] = useWorkspaceRefresh(root);
  const [recovery, setRecovery] = useState<string | null>();
  useEffect(() => {
    return observeRequest(
      host.platform.remote.request({
        type: "codeCheckpoints",
        root,
        threadId,
        action: { type: "recovery" },
      }),
      setRecovery,
      () => setRecovery(null),
    );
  }, [host, root, threadId, version, turn?.id]);
  return (
    <>
      {recovery && recovery !== turn?.id && (
        <TurnChanges
          key={"recovery:" + recovery}
          id={recovery}
          root={root}
          threadId={threadId}
          recovery
        />
      )}
      {turn?.incomplete && (
        <p role="status">Some files were skipped. Only captured changes are shown.</p>
      )}
      {!turn || (requested && requested !== turn.id) ? (
        <p>This turn snapshot is unavailable.</p>
      ) : turn.files ? (
        <TurnChanges key={turn.id} id={turn.id} root={root} threadId={threadId} />
      ) : (
        <p>No file changes captured.</p>
      )}
    </>
  );
}

function HistoryScope({
  scope,
  root,
  target,
}: {
  scope: "branch" | "commit";
  root: string;
  target?: RepositoryTarget;
}) {
  const host = useHost();
  const [info, setInfo] = useState<RepositoryInfo>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    setInfo(undefined);
    setError("");
    return observeRequest(
      host.platform.remote.request({
        type: "repository",
        root,
        target,
        action: { type: "inspect" },
      }),
      setInfo,
      (e) => setError(String(e)),
    );
  }, [host, root, target, revision]);
  return (
    <>
      <button className="soft-btn" onClick={() => refresh((n) => n + 1)}>
        Refresh
      </button>
      {error ? (
        <p role="alert">{error}</p>
      ) : info ? (
        <BranchHistory scope={scope} root={root} info={info} target={target} />
      ) : (
        <p role="status">Reading repository…</p>
      )}
    </>
  );
}
