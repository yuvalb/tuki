import { observeRequest } from "../observeRequest";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CheckpointAction, TurnFiles, TurnComparison, RestoreReview } from "@tuki/protocol";
import { useHost } from "../host/host";
import { DiffViewer } from "./DiffViewer";
import { turnDiffSources, turnPatch } from "./diffRows";
import { PatchExcerpt } from "./PatchExcerpt";
import { useWorkspaceRefresh } from "./useWorkspaceRefresh";

function Comparison({ file, loaded }: { file: TurnComparison; loaded?: (path: string) => void }) {
  const [patch, setPatch] = useState<string | null>();
  useEffect(() => {
    if (file.binary) return;
    return observeRequest(
      turnPatch(file),
      (result) => setPatch(result ?? null),
      () => setPatch(null),
    );
  }, [file]);
  useEffect(() => {
    if (file.binary || patch !== undefined) loaded?.(file.path);
  }, [file, patch, loaded]);
  return (
    <article>
      <strong>
        <bdi>{file.path}</bdi>
      </strong>
      <p>
        {file.beforeSize == null ? "Create" : file.afterSize == null ? "Delete" : "Replace"} ·{" "}
        {file.beforeSize ?? 0} → {file.afterSize ?? 0} bytes
      </p>
      {file.lineEndings && <p>{file.lineEndings}</p>}
      {file.beforeMode !== file.afterMode && (file.beforeMode || file.afterMode) ? (
        <p>
          Permissions {file.beforeMode?.toString(8) ?? "—"} → {file.afterMode?.toString(8) ?? "—"}
        </p>
      ) : null}
      {file.binary ? (
        <p>Binary file</p>
      ) : patch === undefined ? (
        <p role="status">Comparing…</p>
      ) : patch === null ? (
        <>
          <p>Before</p>
          <pre>{file.before}</pre>
          <p>After</p>
          <pre>{file.after}</pre>
        </>
      ) : patch ? (
        <PatchExcerpt text={patch} label={"Changes to " + file.path} />
      ) : (
        <p>No text differences.</p>
      )}
    </article>
  );
}

function ReviewPage({
  review,
  busy,
  cancel,
  confirm,
}: {
  review: RestoreReview & { undo: boolean };
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const [ready, setReady] = useState<Set<string>>(() => new Set());
  const loaded = useCallback((path: string) => setReady((prev) => new Set(prev).add(path)), []);
  return (
    <>
      <h3>
        {review.undo ? "Undo restore" : "Restore files"} · {review.files.length}
      </h3>
      <p>Review every change. Your branch, commits and staged changes stay in place.</p>
      {review.files.map((f) => (
        <Comparison key={f.path} file={f} loaded={loaded} />
      ))}
      <div className="row">
        <button className="soft-btn" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button
          className="primary-btn"
          disabled={busy || ready.size !== review.files.length}
          onClick={confirm}
        >
          {review.remaining
            ? "Next files (" + review.remaining + " left)"
            : review.undo
              ? "Confirm undo"
              : "Restore files"}
        </button>
      </div>
    </>
  );
}

const PAGE = 100;

export function TurnChanges({
  id,
  root,
  threadId,
  recovery = false,
}: {
  recovery?: boolean;
  id: string;
  root: string;
  threadId: string;
}) {
  const host = useHost();
  const [version, refresh] = useWorkspaceRefresh(root);
  const [files, setFiles] = useState<TurnFiles>();
  const [all, setAll] = useState(false);
  const request = useCallback(
    <A extends CheckpointAction>(action: A) =>
      host.platform.remote.request({ type: "codeCheckpoints", root, threadId, action }),
    [host, root, threadId],
  );
  const sources = useMemo(
    () =>
      files &&
      turnDiffSources("Last turn", files.changes, (path) => request({ type: "compare", id, path })),
    [files, request, id],
  );
  const [checked, select] = useState(() => new Set<string>());
  const [start, setStart] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<TurnComparison>();
  const [review, setReview] = useState<RestoreReview & { undo: boolean }>();

  useEffect(() => {
    return observeRequest(request({ type: "turn", id }), setFiles, (e) => {
      setFiles(undefined);
      setError(String(e));
    });
  }, [request, id, version]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(String(e));
      setReview(undefined);
      refresh();
    } finally {
      setBusy(false);
    }
  }
  function preview(paths: string[], undo: boolean) {
    void run(async () => {
      const result = await request({ type: "reviewFiles", id, paths, undo });
      setReview({ ...result, undo });
    });
  }
  function apply() {
    if (!review) return;
    void run(async () => {
      if (review.remaining) {
        const next = await request({ type: "nextFiles", id, preview: review.preview });
        setReview({ ...next, undo: review.undo });
        return;
      }
      await request({ type: "applyFiles", id, preview: review.preview });
      setMessage(review.undo ? "Restore undone." : "Files restored.");
      setReview(undefined);
      setFile(undefined);
      select(new Set());
      refresh();
    });
  }

  if (all && sources?.length) {
    return (
      <DiffViewer
        title="Last turn changes"
        scope="Last turn"
        turnId={id}
        root={root}
        files={sources}
        close={() => setAll(false)}
      />
    );
  }
  return (
    <div className="ws-history ws-turn">
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {busy && <p role="status">Checking files…</p>}
      {review ? (
        <ReviewPage
          key={review.preview}
          review={review}
          busy={busy}
          cancel={() => setReview(undefined)}
          confirm={apply}
        />
      ) : files ? (
        <>
          {recovery ? <h3>Earlier restore</h3> : <h3>Last turn · {files.changes.length}</h3>}
          {files.interrupted && (
            <p role="alert">Restore interrupted. Review Undo restore to recover your files.</p>
          )}
          {files.undo.length > 0 && (
            <button className="soft-btn" disabled={busy} onClick={() => preview(files.undo, true)}>
              Undo restore
            </button>
          )}
          {!recovery && (
            <>
              <div className="row">
                <button className="soft-btn" disabled={busy} onClick={() => setAll(true)}>
                  View all diffs
                </button>
                <button
                  className="text-action"
                  disabled={busy}
                  onClick={() =>
                    select(
                      new Set(
                        checked.size === files.changes.length
                          ? []
                          : files.changes.map((f) => f.path),
                      ),
                    )
                  }
                >
                  {checked.size === files.changes.length ? "Clear selection" : "Select all"}
                </button>
                <button
                  className="soft-btn"
                  disabled={busy || files.interrupted || !checked.size}
                  onClick={() => preview([...checked], false)}
                >
                  Preview restore ({checked.size})
                </button>
              </div>
              <div className="ws-revisions">
                {files.changes.slice(start, start + PAGE).map((change) => (
                  <div className="ws-turn-file" key={change.path}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={checked.has(change.path)}
                      aria-label={"Restore " + change.path}
                      onChange={(e) => {
                        const next = new Set(checked);
                        if (e.target.checked) next.add(change.path);
                        else next.delete(change.path);
                        select(next);
                      }}
                    />
                    <button
                      className="ws-revision"
                      aria-pressed={file?.path === change.path}
                      disabled={busy}
                      onClick={() =>
                        void run(async () =>
                          setFile(await request({ type: "compare", id, path: change.path })),
                        )
                      }
                    >
                      <bdi>{change.path}</bdi>
                      <small>
                        {change.created ? "Created" : change.deleted ? "Deleted" : "Edited"}
                      </small>
                    </button>
                  </div>
                ))}
              </div>
              {files.changes.length > PAGE && (
                <div className="row">
                  <button
                    className="soft-btn"
                    disabled={busy || !start}
                    onClick={() => {
                      setStart(start - PAGE);
                      setFile(undefined);
                    }}
                  >
                    Previous files
                  </button>
                  <span>
                    {start + 1} to {Math.min(start + PAGE, files.changes.length)} of{" "}
                    {files.changes.length}
                  </span>
                  <button
                    className="soft-btn"
                    disabled={busy || start + PAGE >= files.changes.length}
                    onClick={() => {
                      setStart(start + PAGE);
                      setFile(undefined);
                    }}
                  >
                    Next files
                  </button>
                </div>
              )}
              {file && <Comparison key={file.path} file={file} />}
            </>
          )}
        </>
      ) : (
        !error && <p role="status">Reading snapshot…</p>
      )}
    </div>
  );
}
