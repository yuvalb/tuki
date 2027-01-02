import { observeRequest } from "../observeRequest";
import * as Dialog from "../Dialog";
import { useEffect, useState } from "react";
import type { GithubAction, GithubDetail, GithubRequest, GithubWrite } from "@tuki/protocol";
import "./github.css";
import { useHost } from "../host/host";

const labels: Record<GithubWrite["type"], string> = {
  createIssue: "Create issue",
  createPull: "Create pull request",
  update: "Save changes",
  comment: "Post comment",
  reply: "Post reply",
  startDiscussion: "Start discussion",
  resolveDiscussion: "Resolve discussion",
  review: "Submit review",
  merge: "Merge pull request",
  rerun: "Rerun failed jobs",
};

const fields: Record<string, string> = {
  head: "Commit",
  threadId: "Discussion",
  path: "File",
  line: "Line",
  commentCount: "Comments",
  side: "Side",
  text: "Code",
  originalBody: "In reply to",
  base: "Target branch",
  branch: "Source branch",
  method: "Merge method",
  updatedAt: "Last updated",
  event: "Review",
  attempt: "Run attempt",
  title: "Title",
  body: "Message",
  kind: "Type",
  state: "State",
  draft: "Draft",
  mode: "Action",
};

export function GithubReview({
  action,
  confirm,
  cancel,
  agent = false,
  repo,
  threadId,
  trackedId,
}: {
  action: GithubAction;
  confirm: () => void;
  cancel: () => void;
  agent?: boolean;
  repo?: string;
  threadId?: string;
  trackedId?: string;
}) {
  const host = useHost();
  const merge =
    action.type === "write" && action.change.type === "merge" ? action.change : undefined;
  const [preview, setPreview] = useState<GithubDetail>();
  const [error, setError] = useState("");
  const [refresh, reload] = useState(0);
  const id = merge?.id;
  useEffect(() => {
    if (!id || !repo || !threadId) return;
    setPreview(undefined);
    setError("");
    return observeRequest(
      host.platform.remote.request({
        type: "github",
        repo,
        threadId,
        trackedId,
        action: { type: "read", kind: "pull", id },
      }),
      setPreview,
      () => setError("Could not check this pull request. Try again."),
    );
  }, [id, repo, threadId, trackedId, refresh, host.platform.remote]);
  const changed =
    merge &&
    preview &&
    (preview.item.id !== merge.id ||
      preview.item.head !== merge.head ||
      preview.item.base !== merge.base ||
      preview.item.state !== "open");
  const blocked = merge && (changed || preview?.draft !== false || preview?.mergeable !== true);
  if (action.type !== "write" && action.type !== "link") return null;
  const data = action.type === "link" ? action : action.change;
  const title =
    data.type === "link"
      ? {
          linked: "Link to this thread",
          watching: "Watch pull request",
          follow: "Start agent follow-up",
          stopFollowing: "Stop agent follow-up",
          remove: "Unlink from this thread",
        }[data.mode]
      : labels[data.type];
  return (
    <section>
      <h3>
        {title} {"id" in data && "#" + data.id}
      </h3>
      {merge && (
        <>
          {error ? (
            <p role="alert">{error}</p>
          ) : preview ? (
            <MergeStatus detail={preview} changed={!!changed} />
          ) : (
            <p role="status">Checking pull request…</p>
          )}
          {(preview || error) && !changed && (
            <button className="soft-btn" onClick={() => reload((n) => n + 1)}>
              Refresh status
            </button>
          )}
        </>
      )}
      <dl>
        {Object.entries(
          data.type === "startDiscussion"
            ? { head: data.head, ...data.target, body: data.body }
            : data,
        )
          .filter(([key]) => !["type", "id", "revision"].includes(key))
          .map(([key, value]) => (
            <div key={key}>
              <dt>
                {key === "originalBody" && data.type === "resolveDiscussion"
                  ? "Comment"
                  : (fields[key] ?? key)}
              </dt>
              <dd dir="auto">
                {key === "side" ? (
                  value === "RIGHT" ? (
                    "Added"
                  ) : (
                    "Removed"
                  )
                ) : key === "head" || key === "text" ? (
                  <code>{value}</code>
                ) : typeof value === "boolean" ? (
                  value ? (
                    "Yes"
                  ) : (
                    "No"
                  )
                ) : (
                  String(value) || "(empty)"
                )}
              </dd>
            </div>
          ))}
      </dl>
      <div className="row">
        <button className="soft-btn" onClick={cancel}>
          {agent ? "Decline" : "Back"}
        </button>
        <button className="primary-btn" disabled={!!blocked} onClick={confirm}>
          {agent ? "Approve once" : title}
        </button>
      </div>
    </section>
  );
}

function MergeStatus({ detail, changed }: { detail: GithubDetail; changed: boolean }) {
  const threads = detail.reviewThreads;
  const open = threads?.filter((t) => t.resolution?.resolved === false).length ?? 0;
  const incomplete = !threads || detail.moreReviewThreads || threads.some((t) => !t.resolution);
  const attention = detail.checks.filter(
    (c) => !["success", "neutral", "skipped"].includes(c.status),
  );
  return (
    <div className="gh-merge">
      <strong dir="auto">{detail.item.title}</strong>
      {changed ? (
        <p role="alert">The pull request changed. Reopen it before merging.</p>
      ) : (
        <>
          <div>
            {detail.draft === undefined
              ? "Draft status unavailable"
              : detail.draft
                ? "Draft pull request"
                : "Ready for review"}{" "}
            ·{" "}
            {detail.mergeable === undefined
              ? "GitHub is checking for conflicts"
              : detail.mergeable
                ? "No merge conflicts"
                : "Merge conflicts"}
          </div>
          <div>
            {incomplete && open === 0
              ? "Discussion status unavailable"
              : (incomplete ? "At least " : "") +
                open +
                " unresolved discussion" +
                (open === 1 ? "" : "s")}
          </div>
          {attention.length ? (
            attention.map((c, i) => (
              <div className="gh-check" key={i} data-state={c.status}>
                <bdi>{c.name}</bdi> · {c.status.replaceAll("_", " ")}
              </div>
            ))
          ) : (
            <div>{detail.checks.length ? "Checks passed" : "No checks reported"}</div>
          )}
        </>
      )}
    </div>
  );
}

export function GithubApproval({
  threadId,
  request,
}: {
  threadId: string;
  request: GithubRequest;
}) {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function answer(approve: boolean) {
    setBusy(true);
    try {
      await host.platform.remote.request({
        type: "answerGithub",
        threadId,
        requestId: request.requestId,
        approve,
      });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <div className="error-strip">
      <Dialog.Root>
        The agent requests a GitHub action.
        <Dialog.Trigger className="soft-btn">Review request</Dialog.Trigger>
        <Dialog.Surface
          className="dialog ws-confirm ws-repo gh-panel"
          onKeyDown={Dialog.containKeys}
        >
          <Dialog.Title>Agent request for {request.repo}</Dialog.Title>
          <Dialog.Description>
            Review the exact action. Approval expires after 45 seconds.
          </Dialog.Description>
          <fieldset disabled={busy}>
            <GithubReview
              action={request.action}
              repo={request.repo}
              threadId={threadId}
              confirm={() => void answer(true)}
              cancel={() => void answer(false)}
              agent
            />
          </fieldset>
          {error && <div role="alert">{error}</div>}
        </Dialog.Surface>
      </Dialog.Root>
    </div>
  );
}
