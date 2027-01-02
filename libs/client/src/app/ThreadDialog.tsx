import { X } from "lucide-react";
import { snoozeOptions } from "./snooze";
import { Modal } from "./Modal";
import { WebLink } from "../WebLink";
import { useDiscard } from "../host/editorDrafts";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { ThreadImpact } from "@tuki/protocol";
import { useHost } from "../host/host";
import { useChats } from "../chat/state";
import * as Dialog from "@radix-ui/react-dialog";
import { basename, type Thread } from "../chat/history";
import { useChatActions } from "../chat/store";

import { LabelPicker } from "./Labels";
export interface Selection {
  type: "labels" | "discard" | "rename" | "delete" | "archive" | "settle" | "snooze";
  thread: Thread;
}
export function ThreadDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { type, thread } = selection;
  if (type === "labels") return <LabelPicker threadId={thread.id} close={close} />;
  if (type === "discard") return <DiscardDraft thread={thread} close={close} />;
  if (type === "rename") return <RenameDialog thread={thread} close={close} />;
  if (type === "snooze") return <SnoozeDialog thread={thread} close={close} />;
  if (type === "settle") return <SettleDialog thread={thread} close={close} />;
  return <EditDialog selection={selection} close={close} />;
}
function RenameDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { renameThread } = useChatActions();
  const current = useChats((s) => s.threads[thread.id]);
  const [reviewed, setReviewed] = useState(thread);
  const [title, setTitle] = useState(thread.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const guard = useDiscard(title !== reviewed.title);
  const changed =
    !current ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.archived !== thread.archived;
  const conflict = current && current.title !== reviewed.title;
  const blocked = saving || changed || conflict || !title.trim();

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving) guard.confirm(close);
      }}
    >
      <Dialog.Portal>
        {guard.dialog}
        <Dialog.Overlay className="shade" />
        <Dialog.Content className="dialog rename-dialog">
          <Dialog.Title>Rename thread</Dialog.Title>
          <Dialog.Description>{basename(thread.workspace)}</Dialog.Description>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (blocked) return;
              setSaving(true);
              setError("");
              try {
                await renameThread(reviewed, title.trim());
                close();
              } catch (reason) {
                setError(
                  reason instanceof Error ? reason.message : "Couldn’t save the title. Try again.",
                );
              } finally {
                setSaving(false);
              }
            }}
          >
            <input
              ref={input}
              dir="auto"
              aria-label="Thread title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onFocus={(e) => e.target.select()}
              readOnly={saving}
              maxLength={120}
            />
            {!saving &&
              (changed ? (
                <p role="alert">This thread changed. Close and review it again.</p>
              ) : conflict ? (
                <>
                  <p role="alert">
                    The title changed to “<bdi>{current.title}</bdi>”. Keep editing to replace it,
                    or cancel to leave it unchanged.
                  </p>
                  <button
                    type="button"
                    className="soft-btn"
                    onClick={() => {
                      setReviewed(current);
                      setError("");
                      input.current?.focus();
                    }}
                  >
                    Keep editing
                  </button>
                </>
              ) : (
                error && <p role="alert">{error}</p>
              ))}
            <div className="row">
              <Dialog.Close className="soft-btn" disabled={saving}>
                Cancel
              </Dialog.Close>
              <button type="submit" className="primary-btn" disabled={blocked}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
function EditDialog({ selection, close }: { selection: Selection; close: () => void }) {
  const { removeThread } = useChatActions();
  const { type, thread } = selection;
  const deleting = type === "delete";
  const host = useHost();
  const revision = useChats((s) => s.taskGraphRevision);
  const current = useChats((s) => s.threads[thread.id]);
  const [invalid, setInvalid] = useState(false);
  const changed =
    invalid ||
    !current ||
    current.busy ||
    current.draftGeneration !== thread.draftGeneration ||
    current.draftRevision !== thread.draftRevision ||
    current.hasAttachments !== thread.hasAttachments ||
    current.outboxRevision !== thread.outboxRevision ||
    current.completedTurn !== thread.completedTurn ||
    current.provider !== thread.provider ||
    current.title !== thread.title ||
    current.draft !== thread.draft ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.archived !== thread.archived;
  const children = useChats((s) =>
    Object.values(s.threads)
      .filter((t) => t.parentId === thread.id)
      .map((t) =>
        t.sideChat
          ? JSON.stringify([
              t.id,
              t.draftGeneration,
              t.draftRevision,
              t.outboxRevision,
              t.completedTurn,
              t.busy,
            ])
          : t.id,
      )
      .sort()
      .join(","),
  );
  const [impact, setImpact] = useState<ThreadImpact>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [initialChildren] = useState(children);
  const [initialRevision] = useState(revision);
  const signal = impact ? revision : initialRevision;
  const checkReview = useEffectEvent((result: ThreadImpact) => {
    if (!result?.review) setError("Review unavailable. Update the host and try again.");
    else if (!impact) setImpact(result);
    else if (result.review !== impact.review) setInvalid(true);
  });
  useEffect(() => {
    if (changed || initialChildren !== children) setInvalid(true);
  }, [changed, initialChildren, children]);
  useEffect(() => {
    if (changed || saving || error) return;
    let live = true;
    void host.platform.remote
      .request({ type: "threadImpact", threadId: thread.id, archive: !deleting })
      .then(
        (result) => {
          if (live) checkReview(result);
        },
        (reason: unknown) => {
          if (live)
            setError(
              reason instanceof Error
                ? reason.message
                : "Could not check this thread. Close and try again.",
            );
        },
      );
    return () => {
      live = false;
    };
  }, [host, thread.id, deleting, signal, changed, saving, error]);
  const blocked =
    !impact?.review ||
    changed ||
    saving ||
    !!error ||
    (deleting && (impact.unfinished > 0 || impact.remoteTasks > 0));
  const label = deleting ? "Delete" : "Archive";
  return (
    <Modal onDismiss={saving ? undefined : close}>
      <Dialog.Title>{label + " this thread?"}</Dialog.Title>
      <Dialog.Description>
        {deleting ? (
          <>
            Permanently delete “{thread.title}”, its drafts, side chats, saved visuals and local
            usage records? Project files stay intact.
          </>
        ) : (
          <>Move “{thread.title}” and its side chats to Archived? You can restore them later.</>
        )}
      </Dialog.Description>
      {changed && !saving ? (
        <p role="alert">This thread changed. Close and review it again.</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !impact ? (
        <p role="status">Checking tasks and files…</p>
      ) : (
        <>
          {impact.tasks > 0 && (
            <p>
              {impact.tasks} {impact.tasks === 1 ? "task" : "tasks"} · {impact.unfinished}{" "}
              unfinished.{" "}
              {deleting
                ? impact.unfinished
                  ? "Complete or cancel unfinished tasks before deleting. Restore archived threads to edit tasks."
                  : "Their board entries will be removed."
                : "Unfinished tasks stay on the board. Restore the thread to see finished tasks or make changes."}
            </p>
          )}
          {impact.remoteTasks > 0 && (
            <p>
              Tuki is tracking {impact.remoteTasks} remote{" "}
              {impact.remoteTasks === 1 ? "task" : "tasks"}.{" "}
              {deleting
                ? "Wait for remote work to finish before deleting this thread."
                : "Archiving leaves remote work running."}
            </p>
          )}
          {impact.subthreads > 0 && (
            <p>
              {deleting ? (
                <>
                  {impact.subthreads}{" "}
                  {impact.subthreads === 1 ? "subthread stays" : "subthreads stay"} available
                  separately.
                </>
              ) : (
                "Finished subthreads move with this thread. Running threads, drafts and requests for your attention stay where they are."
              )}
            </p>
          )}
          {impact.boardReaders !== undefined && (deleting || impact.boardReaders > 0) && (
            <p>
              {deleting ? "The shared whiteboard is deleted too. " : ""}
              {impact.boardReaders > 0 &&
                `${impact.boardReaders} linked ${
                  impact.boardReaders === 1 ? "thread loses" : "threads lose"
                } access to ${deleting ? "it" : "the shared whiteboard until you restore this thread"}.`}
            </p>
          )}
          {impact.checkout && (
            <p>
              The worktree checkout stays on disk.{" "}
              {impact.checkout.dirty === null
                ? "Couldn’t check for local changes."
                : impact.checkout.dirty
                  ? "It contains uncommitted changes or local files."
                  : "It has no uncommitted changes."}
            </p>
          )}
        </>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (blocked) return;
          if (impact?.review) {
            setSaving(true);
            void removeThread(thread, !deleting, impact.review).then(close, (reason: unknown) => {
              setSaving(false);
              setError(
                reason instanceof Error ? reason.message : "Close and review this thread again.",
              );
            });
          }
        }}
      >
        <div className="row">
          <Dialog.Close className="soft-btn" disabled={saving}>
            Cancel
          </Dialog.Close>
          <button type="submit" className="primary-btn" disabled={blocked}>
            {label}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ThreadUndo() {
  const undo = useChats((s) => s.threadUndo);
  const { finishUndo } = useChatActions();
  if (!undo) return null;
  return (
    <div className="thread-undo row">
      <span role="status">
        {undo.message} · <bdi>{undo.title}</bdi>
      </span>
      <button className="text-action" onClick={() => void finishUndo(true)}>
        Undo
      </button>
      <button className="icon" aria-label="Dismiss undo" onClick={() => void finishUndo(false)}>
        <X />
      </button>
    </div>
  );
}

function SettleDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { settleThread, selectThread } = useChatActions();
  const host = useHost();
  const current = useChats((s) => s.threads[thread.id]);
  const changed =
    !current ||
    current.archived ||
    current.busy ||
    current.waiting ||
    current.organizationRevision !== thread.organizationRevision ||
    current.workspace !== thread.workspace ||
    current.handoffPosition !== thread.handoffPosition ||
    current.draft !== thread.draft ||
    current.title !== thread.title;
  const [impact, setImpact] = useState<ThreadImpact>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const review = impact?.settlement;
  useEffect(() => {
    let live = true;
    void host.platform.remote
      .request({ type: "threadImpact", threadId: thread.id, settle: true })
      .then(
        (result) => {
          if (!live) return;
          if (!result?.settlement)
            setError("Settlement review unavailable. Update the host and try again.");
          else setImpact(result);
        },
        (reason: unknown) => {
          if (live)
            setError(reason instanceof Error ? reason.message : "Couldn’t check this thread.");
        },
      );
    return () => {
      live = false;
    };
  }, [host, thread.id, retry]);

  const commitClean = useEffectEvent(() => confirm());
  const started = useRef(false);
  const clean =
    review?.needsReview === false && !changed && !error && !retry && !thread.organization;
  useEffect(() => {
    if (clean && !started.current) {
      started.current = true;
      commitClean();
    }
  }, [clean]);

  function confirm() {
    if (!review || saving || changed || error) return;
    setSaving(true);
    void settleThread(thread, review.revision).then(close, (reason: unknown) => {
      setSaving(false);
      setError(reason instanceof Error ? reason.message : "Couldn’t settle this thread.");
    });
  }
  if (((!impact && !changed) || clean || (saving && !review?.needsReview)) && !error && !retry)
    return (
      <div role="status" className="settle-progress">
        Checking work…
      </div>
    );
  return (
    <Modal className="settle-dialog" onDismiss={saving ? undefined : close}>
      <Dialog.Title>
        {review?.needsReview ? "Review before settling" : "Settle this thread?"}
      </Dialog.Title>
      <Dialog.Description>
        Move “{thread.title}” to Settled? Files, tasks and pull requests stay as they are.
      </Dialog.Description>
      {changed && !saving ? (
        <p role="alert">This thread changed. Close and review it again.</p>
      ) : error ? (
        <>
          <p role="alert">{error}</p>
          <button
            className="soft-btn"
            onClick={() => {
              setImpact(undefined);
              setError("");
              setRetry(retry + 1);
            }}
          >
            Check again
          </button>
        </>
      ) : !review || !impact ? (
        <p role="status">Checking tasks, pull requests and files…</p>
      ) : (
        <div className="settle-evidence">
          {review.tasks.map((task, index) => (
            <p key={index}>
              Unfinished task ·{" "}
              <button
                className="soft-btn"
                disabled={saving}
                onClick={() => {
                  close();
                  void selectThread(task.threadId);
                }}
              >
                {task.title}
              </button>
            </p>
          ))}
          {impact.remoteTasks > 0 && <p>Remote tasks still running · {impact.remoteTasks}</p>}
          {review.pulls.map((pull) => (
            <p key={pull.repo + ":" + pull.id}>
              {pull.open ? "Open pull request" : "Pull request status unknown"} ·{" "}
              <WebLink onSidebar={close} href={`https://github.com/${pull.repo}/pull/${pull.id}`}>
                {pull.repo}#{pull.id}
              </WebLink>{" "}
              {pull.title}
              {pull.base && <> → {pull.base}</>}
            </p>
          ))}
          {review.repositories.map((repo) => (
            <CheckoutEvidence key={repo.threadId} repo={repo} />
          ))}
          {review.unknown && (
            <p>
              {review.unavailable ??
                "Some checks were unavailable. Review the work on the host before settling."}
            </p>
          )}
          {impact.subthreads > 0 && (
            <p>Finished subthreads move too. Drafts and active work stay where they are.</p>
          )}
        </div>
      )}
      <div className="row">
        <Dialog.Close autoFocus disabled={saving} className="soft-btn">
          {thread.organization ? "Cancel" : "Keep active"}
        </Dialog.Close>
        <button
          className="primary-btn"
          disabled={!!error || changed || saving || !review}
          onClick={confirm}
        >
          {saving ? "Checking…" : review?.needsReview ? "Settle anyway" : "Settle"}
        </button>
      </div>
    </Modal>
  );
}
function CheckoutEvidence({ repo }: { repo: import("@tuki/protocol").SettlementRepository }) {
  const thread = useChats((s) => s.threads[repo.threadId]);
  return (
    <p>
      <strong>{thread ? basename(thread.workspace) : "Checkout"}</strong>
      <br />
      {repo.dirty === null
        ? "Local changes unknown"
        : repo.dirty
          ? "Uncommitted changes"
          : "No uncommitted changes"}
      <br />
      {repo.ahead === null ? (
        "Commit comparison unavailable"
      ) : (
        <>
          {repo.ahead} {repo.ahead === 1 ? "commit" : "commits"} outside {repo.target}
        </>
      )}
    </p>
  );
}

// datetime-local accepts wall times that the local clock skips. Compare the
// selected fields in UTC with the fields at the instant Date actually chose.
function wakeTime(date: string) {
  const local = new Date(date);
  const until = local.getTime();
  const wallTime = Date.parse(date + "Z");
  const minute = 60_000;
  if (!Number.isFinite(until) || until - local.getTimezoneOffset() * minute !== wallTime)
    return { error: "This local time doesn’t exist. Choose another time." };

  // Date chooses the first occurrence. Check the next offset too, including
  // transitions shorter than an hour.
  const next = new Date(until + 24 * 60 * minute);
  const later = new Date(wallTime + next.getTimezoneOffset() * minute);
  const repeated = later > local && later.getTimezoneOffset() === next.getTimezoneOffset();
  const label = local.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "longOffset",
  });
  return {
    until,
    label: repeated
      ? "This time occurs twice. Using the first occurrence, " + label
      : "Wakes " + label,
  };
}

function snoozeNotice(reviewed: Thread, current: Thread | undefined, failed: boolean) {
  if (!current || current.archived) return `“${reviewed.title}” is no longer available to snooze.`;
  if (current.waiting) return `Answer the pending request in “${current.title}” first.`;
  if (
    reviewed.title !== current.title ||
    reviewed.organizationRevision !== current.organizationRevision ||
    reviewed.handoffPosition !== current.handoffPosition
  ) {
    const change =
      reviewed.title === current.title
        ? `“${reviewed.title}” changed.`
        : `“${reviewed.title}” was renamed to “${current.title}”.`;
    const state = current.organization;
    if (state?.type === "snoozed")
      return (
        change +
        (state.until === null
          ? " It’s now snoozed indefinitely."
          : " It’s now snoozed until " + new Date(state.until).toLocaleString() + ".")
      );
    return change + (state?.type === "settled" ? " It’s now settled." : " It’s now active.");
  }
  if (failed)
    return `Couldn’t confirm snooze for “${reviewed.title}”. Check the thread and try again.`;
}

function SnoozeDialog({ thread, close }: { thread: Thread; close: () => void }) {
  const { setOrganization } = useChatActions();
  const current = useChats((s) => s.threads[thread.id]);
  const [reviewed, setReviewed] = useState(thread);
  return (
    <SnoozePicker
      kind="thread"
      title={reviewed.title}
      close={close}
      notice={(failed) => snoozeNotice(reviewed, current, failed)}
      review={
        current && !current.archived && !current.waiting ? () => setReviewed(current) : undefined
      }
      save={(until) => setOrganization(reviewed, { type: "snoozed", until })}
    />
  );
}

export interface ProjectTarget {
  id: string;
  title: string;
  revision: string;
}
export function ProjectSnoozeDialog({
  project,
  close,
}: {
  project: ProjectTarget;
  close: () => void;
}) {
  const host = useHost();
  const revision = useChats((s) => s.resourceRevision);
  const available = useChats((s) =>
    s.projectFolders?.some((f) => f.id === project.id && f.primary),
  );
  return (
    <SnoozePicker
      kind="project"
      title={project.title}
      close={close}
      notice={(failed) =>
        !available || revision !== project.revision
          ? "Project changed. Open its menu again."
          : failed
            ? "Couldn’t confirm snooze. Check the project and try again."
            : undefined
      }
      save={(until) =>
        host.platform.remote.request({
          type: "setProjectSnooze",
          projectId: project.id,
          revision: project.revision,
          change: { type: "snooze", until },
        })
      }
    />
  );
}

function SnoozePicker({
  kind,
  title,
  close,
  notice: check,
  review,
  save,
}: {
  kind: "thread" | "project";
  title: string;
  close: () => void;
  notice: (failed: boolean) => string | undefined;
  review?: () => void;
  save: (until: number | null) => Promise<unknown>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [date, setDate] = useState("");
  const [expired, setExpired] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const wake = useMemo(() => (date ? wakeTime(date) : undefined), [date]);
  const error =
    wake?.error ||
    (expired || (wake?.until !== undefined && wake.until <= Date.now())
      ? "Choose a future date and time."
      : "");
  const notice = check(failed);
  const blocked = saving || !!notice || !!error || !wake?.until;

  function submit(until: number | null) {
    if (saving || notice) return;
    if (until !== null && until <= Date.now()) return setExpired(true);
    setSaving(true);
    void save(until).then(close, () => {
      setSaving(false);
      setFailed(true);
    });
  }

  return (
    <Modal className="snooze-dialog" onDismiss={saving ? undefined : close}>
      <Dialog.Title>Snooze {kind}</Dialog.Title>
      <Dialog.Description>
        “{title}” will move to Snoozed. {kind === "project" ? "New threads are included. " : ""}
        Agents keep working. Requests and failures still appear.
      </Dialog.Description>
      <div className="snooze-options">
        {snoozeOptions.map((option) => (
          <button
            key={option.command}
            type="button"
            className="soft-btn"
            disabled={saving || !!notice}
            onClick={() => submit(option.until())}
          >
            {option.label}
          </button>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && wake?.until) submit(wake.until);
        }}
      >
        <label>
          Wake date and time
          <input
            ref={input}
            type="datetime-local"
            required
            disabled={saving}
            aria-invalid={!!error}
            aria-describedby={date ? "wake-time" : undefined}
            value={date}
            onChange={(event) => {
              setExpired(false);
              setDate(event.target.value);
            }}
          />
        </label>
        {date && (
          <p id="wake-time" role={error ? "alert" : "status"}>
            {error || wake?.label}
          </p>
        )}
        {!saving && notice && <p role="alert">{notice}</p>}
        {!saving && notice && review && (
          <button
            type="button"
            className="soft-btn"
            onClick={() => {
              review();
              setFailed(false);
              input.current?.focus();
            }}
          >
            Review changes
          </button>
        )}
        <div className="row">
          <Dialog.Close type="button" disabled={saving} className="soft-btn">
            Cancel
          </Dialog.Close>
          <button type="submit" disabled={blocked} className="primary-btn">
            {saving ? "Saving…" : "Snooze"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DiscardDraft({ thread, close }: { thread: Thread; close: () => void }) {
  const { discardDraft } = useChatActions();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  return (
    <Modal className="rename-dialog" onDismiss={saving ? undefined : close}>
      <Dialog.Title>Discard draft?</Dialog.Title>
      <Dialog.Description>
        Remove the unsent message and its attachments from “{thread.title}” on all devices?
      </Dialog.Description>
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button className="soft-btn" disabled={saving} onClick={close}>
          Cancel
        </button>
        <button
          className="soft-btn danger"
          disabled={saving || !!error}
          onClick={() => {
            setSaving(true);
            void discardDraft(thread).then(close, (reason: unknown) => {
              setSaving(false);
              setError(reason instanceof Error ? reason.message : "Check the draft and try again.");
            });
          }}
        >
          Discard draft
        </button>
      </div>
    </Modal>
  );
}
