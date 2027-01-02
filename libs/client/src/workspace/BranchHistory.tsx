import { observeRequest } from "../observeRequest";
import { useEffect, useMemo, useState } from "react";
import { DiffViewer } from "./DiffViewer";
import type { RepositoryInfo, RepositoryTarget, RepositoryHistory } from "@tuki/protocol";
import { PatchExcerpt } from "./PatchExcerpt";
import { compactPatch } from "./diffComments";
import { useHost } from "../host/host";

export function BranchHistory({
  root,
  target,
  info,
  start,
  merge,
  scope,
}: {
  root: string;
  target?: RepositoryTarget;
  info: RepositoryInfo;
  start?: string;
  scope?: "branch" | "commit";
  merge?: (source: string, label: string) => void;
}) {
  const host = useHost();
  const branches = [
    ...info.branches.filter((b) => b !== info.branch).map((b) => ["refs/heads/" + b, b] as const),
    ...info.tracking.map((b) => ["refs/remotes/" + b, b + " (remote)"] as const),
  ];
  const [source, setSource] = useState(
    start ??
      (scope === "branch"
        ? (branches.find(
            ([ref]) => ref === "refs/remotes/origin/main" || ref === "refs/heads/main",
          )?.[0] ??
          branches[0]?.[0] ??
          "")
        : ""),
  );
  const [incoming, setIncoming] = useState(!!start);
  const [skip, setSkip] = useState(0);
  const [commit, setCommit] = useState<string>();
  const [headers, setHeaders] = useState(false);
  const [path, setPath] = useState<string | null>(null);
  const [result, setResult] = useState<RepositoryHistory>();
  const [error, setError] = useState("");
  const selected = branches.find(([ref]) => ref === source);
  const current = info.branch ?? info.head?.slice(0, 10);
  const [all, setAll] = useState(false);
  const sources = useMemo(
    () =>
      result?.files.map((path) => ({
        path,
        revision: commit ?? (incoming ? "incoming" : "branch"),
        async load() {
          const page = await host.platform.remote.request({
            type: "repository",
            root,
            target,
            action: {
              type: "history",
              snapshot: info.snapshot,
              source: source || null,
              incoming,
              skip,
              path,
              commit,
            },
          });
          if (page.patch == null) throw Error();
          return { patch: page.patch };
        },
      })),
    [result, commit, incoming, host, root, target, info.snapshot, source, skip],
  );
  useEffect(() => {
    if (!info.head) return;
    setResult(undefined);
    setError("");
    return observeRequest(
      host.platform.remote.request({
        type: "repository",
        root,
        target,
        action: {
          type: "history",
          snapshot: info.snapshot,
          source: source || null,
          incoming,
          skip,
          path,
          commit,
        },
      }),
      setResult,
      () =>
        setError(
          "Could not compare these revisions. Refresh the repository and check for a common ancestor or a large patch.",
        ),
    );
  }, [root, target, info, source, incoming, skip, path, commit, host]);
  if (!info.head) return <p>Make a commit to see branch history.</p>;
  function select(ref: string, direction: boolean) {
    if (source === ref && direction === incoming) return;
    setSource(ref);
    setIncoming(direction);
    setSkip(0);
    setCommit(undefined);
    setPath(null);
    setResult(undefined);
  }
  return (
    <div className="ws-history">
      <strong>
        {current} · {info.head.slice(0, 10)}
      </strong>
      {scope !== "commit" && (
        <label>
          Compare with
          <select value={source} onChange={(e) => select(e.target.value, false)}>
            {scope !== "branch" && <option value="">All commits on {current}</option>}
            {branches.map(([ref, name]) => (
              <option key={ref} value={ref}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {scope === "branch" && !selected && <p>No other branches available.</p>}
      {selected && (
        <>
          {!scope && (
            <div className="row">
              {[false, true].map((direction) => (
                <button
                  key={String(direction)}
                  className="soft-btn"
                  aria-pressed={direction === incoming}
                  onClick={() => select(source, direction)}
                >
                  {direction ? "Incoming" : "On this branch"}
                </button>
              ))}
            </div>
          )}
          <p>
            Changes on <strong>{incoming ? selected[1] : current}</strong> since it split from{" "}
            {incoming ? current : selected[1]}.
          </p>
        </>
      )}
      {error ? (
        <>
          <p role="alert">{error}</p>
          {path ? (
            <button className="soft-btn" onClick={() => setPath(null)}>
              Back to files
            </button>
          ) : commit ? (
            <button className="soft-btn" onClick={() => setCommit(undefined)}>
              Back to commits
            </button>
          ) : null}
        </>
      ) : !result ? (
        <p role="status">Reading commits…</p>
      ) : (
        <>
          {merge && !commit && selected && incoming && !!result.commits.length && (
            <>
              <button
                className="primary-btn"
                disabled={info.dirty || !info.branch}
                onClick={() => merge(source, selected[1])}
              >
                Merge into {current}
              </button>
              {info.dirty && <p>Commit local changes or move them out of this checkout first.</p>}
            </>
          )}
          {scope === "branch" ? null : commit ? (
            <>
              <button
                className="soft-btn"
                onClick={() => {
                  setCommit(undefined);
                  setPath(null);
                }}
              >
                Back to commits
              </button>
              <h3>{result.commits.find((entry) => entry.id === commit)?.subject}</h3>
              <small>Changes from the first parent, or the entire initial commit.</small>
            </>
          ) : (
            <>
              <h3>Commits</h3>
              {result.commits.length ? (
                <ol>
                  {result.commits.map((entry) => (
                    <li key={entry.id}>
                      <button
                        className="ws-revision"
                        onClick={() => {
                          setCommit(entry.id);
                          setPath(null);
                        }}
                      >
                        <span>
                          <code>{entry.id.slice(0, 8)}</code> {entry.subject}
                        </span>
                        <small>
                          {entry.author} ·{" "}
                          <time dateTime={entry.date}>{entry.date.slice(0, 10)}</time>
                        </small>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : (
                <p>No additional commits.</p>
              )}
              {(skip > 0 || result.more) && (
                <div className="row">
                  <button
                    className="soft-btn"
                    disabled={!skip}
                    onClick={() => {
                      setSkip(skip - 50);
                      setPath(null);
                    }}
                  >
                    Newer
                  </button>
                  <button
                    className="soft-btn"
                    disabled={!result.more}
                    onClick={() => {
                      setSkip(skip + 50);
                      setPath(null);
                    }}
                  >
                    Older
                  </button>
                </div>
              )}
            </>
          )}
          {(commit || selected) && (
            <>
              <h3>Changed files ({result.files.length})</h3>
              {sources?.length ? (
                <button className="soft-btn" onClick={() => setAll(!all)}>
                  {all ? "Show file list" : "View all diffs"}
                </button>
              ) : null}
              {all && sources ? (
                <DiffViewer
                  key={JSON.stringify([commit, source, incoming, info.snapshot])}
                  files={sources}
                  root={root}
                  target={target}
                  scope={commit ?? (incoming ? "Incoming · " : "On this branch · ") + source}
                />
              ) : (
                <div className={result.patch ? "ws-review-files with-patch" : "ws-review-files"}>
                  <div className="ws-revisions">
                    {result.files.map((file) => (
                      <button
                        className="ws-revision"
                        key={file}
                        aria-pressed={file === path}
                        onClick={() => {
                          setPath(file);
                          setHeaders(false);
                        }}
                      >
                        {file}
                      </button>
                    ))}
                  </div>
                  {result.patch && (
                    <div>
                      {compactPatch(result.patch) !== result.patch && (
                        <button className="soft-btn" onClick={() => setHeaders(!headers)}>
                          {headers ? "Hide Git headers" : "Show Git headers"}
                        </button>
                      )}
                      <PatchExcerpt
                        label={"Changes to " + path}
                        text={headers ? result.patch : compactPatch(result.patch)}
                      />
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
