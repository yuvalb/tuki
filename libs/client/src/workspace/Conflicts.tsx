import { observeRequest } from "../observeRequest";
import { useEffect, useState } from "react";
import type {
  ConflictFile,
  ConflictPreview,
  GitOperation,
  MergeState,
  RepositoryTarget,
} from "@tuki/protocol";
import { useHost } from "../host/host";
import { GitHelp } from "./GitHelp";

const operationNames = {
  merge: "Merge in progress",
  rebase: "Rebase in progress",
  cherryPick: "Cherry-pick in progress",
  revert: "Revert in progress",
  apply: "Applying patches",
  conflicts: "Unmerged files",
};
const commands = { rebase: "rebase", cherryPick: "cherry-pick", revert: "revert", apply: "am" };
const kinds: Record<string, string> = {
  UU: "Both modified",
  AA: "Both added",
  DD: "Both deleted",
  AU: "Added on current side",
  UA: "Added on incoming side",
  DU: "Deleted on current side",
  UD: "Deleted on incoming side",
};

type Props = {
  state: MergeState;
  branch: string | null;
  root: string;
  target?: RepositoryTarget;
  threadId?: string;
  initial?: string;
  reload: () => void;
  done: (text: string) => void;
  change: (operation: GitOperation, label: string, detail: string) => void;
};

function Resolution({
  file,
  root,
  target,
  change,
  state,
}: Pick<Props, "root" | "target" | "change" | "state"> & { file: ConflictFile }) {
  const { path, supported } = file;
  const { platform } = useHost();
  const [preview, setPreview] = useState<ConflictPreview>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!supported) return;
    return observeRequest(
      platform.remote.request({
        type: "repository",
        root,
        target,
        action: { type: "conflictPreview", path },
      }),
      (result) => {
        if (
          result?.path !== path ||
          typeof result.binary !== "boolean" ||
          !result.review ||
          [result.working, result.current, result.incoming].some(
            (value) => value !== null && typeof value !== "string",
          )
        ) {
          setError("The conflict preview is incomplete.");
        } else setPreview(result);
      },
      (reason) =>
        setError((reason instanceof Error && reason.message) || "Cannot preview this file."),
    );
  }, [path, root, target, platform, supported]);
  if (!supported || error)
    return (
      <p role="alert">
        {error || "Tuki cannot safely replace this file."} Refresh to try again or compare and
        resolve both versions in an external merge tool.
      </p>
    );
  if (!preview) return <p role="status">Reading changes…</p>;
  const { working, review } = preview;
  const missing = working === null;
  const rebase = state.operation === "rebase";
  const sides = {
    current: rebase ? "rebased version" : "current version",
    incoming: rebase ? "replayed commit" : "incoming version",
  };
  function confirm(choice: "current" | "incoming" | "working", label: string, detail: string) {
    if (preview?.binary) {
      const bytes = (value: string | null) => (value === null ? "Deleted" : value || "Empty file");
      detail +=
        "\n\nCompare bytes in hexadecimal before confirming.\nSaved copy\n" +
        bytes(working) +
        "\n" +
        sides.current +
        "\n" +
        bytes(preview.current) +
        "\n" +
        sides.incoming +
        "\n" +
        bytes(preview.incoming);
    }
    change({ type: "resolveConflict", path, choice, review }, label, detail);
  }
  return (
    <div className="ws-resolution">
      {preview.binary && !missing ? (
        <p>Binary file. Choose a whole version or stage the file on disk.</p>
      ) : (
        <>
          <strong>Saved copy</strong>
          {missing ? (
            <p>Deleted in the working copy.</p>
          ) : (
            <pre className="ws-patch" tabIndex={0} role="region" aria-label={"Conflict in " + path}>
              {working || "Empty file"}
            </pre>
          )}
          {(["current", "incoming"] as const).map((choice) => (
            <details key={choice}>
              <summary>Compare with {sides[choice]}</summary>
              {preview[choice] === null ? (
                <p>File deleted</p>
              ) : (
                <pre className="ws-patch" tabIndex={0} role="region" aria-label={sides[choice]}>
                  {preview[choice] || "Empty file"}
                </pre>
              )}
            </details>
          ))}
        </>
      )}
      <p>To keep your own edits, save the file and refresh before staging.</p>
      <div className="row">
        {(["current", "incoming"] as const).map((choice) => {
          const deleted = preview[choice] === null;
          const side = sides[choice];
          const label = deleted ? "Accept deletion" : "Keep " + side;
          if (deleted && preview.current === null && choice === "incoming") return null;
          return (
            <button
              key={choice}
              className="soft-btn"
              onClick={() =>
                confirm(
                  choice,
                  label,
                  deleted
                    ? "Delete " +
                        path +
                        " and stage its removal. This discards local edits to this file."
                    : "Replace " +
                        path +
                        " with the entire " +
                        side +
                        " and stage it. This discards local edits to this file.",
                )
              }
            >
              {label}
            </button>
          );
        })}
        <button
          className="primary-btn"
          onClick={() =>
            confirm(
              "working",
              "Stage resolution",
              missing
                ? "Stage the deletion of " + path + "."
                : "Stage the saved copy of " + path + " as resolved.",
            )
          }
        >
          Stage resolution
        </button>
      </div>
    </div>
  );
}

export function Conflicts({
  state,
  root,
  target,
  threadId,
  branch,
  initial,
  reload,
  done,
  change,
}: Props) {
  const [selected, select] = useState(initial);
  const { operation, markers, conflicts } = state;
  const command = operation === "merge" || operation === "conflicts" ? null : commands[operation];
  return (
    <div className="ws-history ws-conflicts">
      <strong>
        {operationNames[operation]}
        {branch && " · " + branch}
      </strong>
      {command && (
        <p>
          Resolve and stage the files. Check <code>git status</code> in the terminal before running{" "}
          <code>git {command} --continue</code> or <code>git {command} --abort</code>. Save any
          edits you want to keep before aborting.
        </p>
      )}
      {operation === "conflicts" && (
        <p>
          Resolve the files and check <code>git status</code>. If you applied a stash, there is no
          continue step. Keep the stash until you verify the result.
        </p>
      )}
      {operation === "merge" && (
        <p>
          {state.ready
            ? "Review the staged changes before completing the merge."
            : conflicts.length
              ? "Open each file to review and stage its resolution."
              : "Stage all remaining edits before completing the merge."}
        </p>
      )}
      {conflicts.map((file) => (
        <div key={file.path}>
          <button
            className="ws-revision"
            aria-expanded={selected === file.path}
            onClick={() => select(selected === file.path ? undefined : file.path)}
          >
            <span>{file.path}</span>
            <small>
              {file.binary ? "Binary · " : ""}
              {kinds[file.code] ?? file.code}
            </small>
          </button>
          {selected === file.path && (
            <Resolution file={file} root={root} target={target} change={change} state={state} />
          )}
        </div>
      ))}
      {markers.length > 0 && (
        <div role="alert">
          <strong>Staged conflict markers</strong>
          <ul>
            {markers.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
          Remove the markers and stage again unless they belong in the file.
        </div>
      )}
      {operation === "merge" && !state.canAbort && (
        <p>
          Abort is unavailable because Git’s original result could not be verified. Save your edits
          before using the terminal.
        </p>
      )}
      <div className="row">
        <button className="soft-btn" onClick={reload}>
          Refresh
        </button>
        {threadId && conflicts.length > 0 && (
          <GitHelp
            threadId={threadId}
            root={root}
            target={target}
            operation={operationNames[operation]}
            done={() => done("Added the request to your draft. Review before sending.")}
          />
        )}
        {operation === "merge" && (
          <>
            <button
              className="soft-btn"
              disabled={!state.canAbort}
              onClick={() =>
                change(
                  { type: "abortMerge" },
                  "Abort merge",
                  "Restore " + (branch ?? "this checkout") + " to the state before this merge.",
                )
              }
            >
              Abort merge
            </button>
            <button
              className="primary-btn"
              disabled={!state.ready}
              onClick={() =>
                markers.length
                  ? change(
                      { type: "completeMerge", allowMarkers: true },
                      "Commit with markers",
                      "Keep the staged conflict markers in " +
                        markers.join(", ") +
                        " and commit the merge. Git may run commit hooks.",
                    )
                  : change(
                      { type: "completeMerge" },
                      "Complete merge",
                      "Commit the staged resolutions on " +
                        (branch ?? "this checkout") +
                        ". Git may run commit hooks.",
                    )
              }
            >
              {markers.length ? "Review markers" : "Complete merge"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
