import { observeRequest, requestMessage } from "../observeRequest";
import * as Dialog from "../Dialog";
import { useEffect, useRef, useState } from "react";
import type { WorktreeBase } from "@tuki/protocol";
import { useHost } from "../host/host";
import { BranchFields } from "../projects/BranchFields";
import { delegationNotice, type Entry } from "./history";
import { useChatActions, useChats, type Conversation } from "./store";
import { useReadingAttachments } from "./PromptAttachments";

export interface MessagePoint {
  revision: string;
  edit?: string;
  fork?: string;
}

export interface CheckpointReview {
  entry: Extract<Entry, { type: "user" | "agent" }>;
  point: MessagePoint;
  edit: boolean;
  opener: HTMLButtonElement;
}

// Index the advertised boundaries once, independently of virtual row mounts.
// Separate cursors may advertise fork and rewind for the same message.
export function messagePoints(
  cursors: Conversation["cursors"],
  revision?: string,
  canFork?: boolean,
) {
  if (!revision || !cursors?.length) return;
  const points = new Map<string, MessagePoint>();
  for (const c of cursors) {
    const user = c.before && c.anchor.startsWith("user:");
    if (!user && (c.before || !c.anchor.startsWith("agent:"))) continue;
    const point = points.get(c.anchor) ?? { revision };
    if (user && c.rewind) point.edit = c.cursorId;
    if (canFork && c.fork) point.fork = c.cursorId;
    if (point.edit || point.fork) points.set(c.anchor, point);
  }
  return points;
}

export function CheckpointDialog({
  review,
  current,
  chat,
  close,
}: {
  review: CheckpointReview;
  current?: MessagePoint;
  chat: Conversation;
  close: () => void;
}) {
  const { entry, point } = review;
  const [edit, setEdit] = useState(review.edit);
  const location = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (review.edit && !edit) location.current?.focus();
  }, [review.edit, edit]);
  const host = useHost();
  const thread = useChats((s) => s.threads[entry.threadId]);
  const offline = useChats((s) => s.disconnected);
  const reading = useReadingAttachments(entry.threadId);
  const { messageCheckpoint } = useChatActions();
  const [draftRevision] = useState(thread?.draftRevision);
  const [root] = useState(thread?.workspace);
  const [isolated, setIsolated] = useState(false);
  const [branch, setBranch] = useState("");
  const [bases, setBases] = useState<WorktreeBase[]>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!isolated || !root) return;
    return observeRequest(
      host.platform.remote.request({ type: "worktrees", root, threadId: entry.threadId }),
      (list) => {
        setBases(list.bases);
        setSelected(list.bases[0]?.name ?? "");
        if (!list.bases.length) setError("Create a commit before forking into a new worktree.");
      },
      (err) => setError(requestMessage(err)),
    );
  }, [isolated, root, host, entry.threadId]);
  const base = bases?.find((b) => b.name === selected);
  const worktree =
    isolated && root && base && branch.trim() ? { root, base, branch: branch.trim() } : undefined;
  if (!thread || entry.messageId == null) return null;
  const changed =
    thread.workspace !== root ||
    point.revision !== current?.revision ||
    point.edit !== current.edit ||
    point.fork !== current.fork ||
    !chat.entries.includes(entry);
  const occupied =
    !!thread.draft || !!chat.images.length || reading || draftRevision !== thread.draftRevision;
  const later = edit
    ? chat.entries.filter(
        (e) =>
          e.position > entry.position &&
          e.type === "user" &&
          !e.continuation &&
          !e.automated &&
          !e.taskId &&
          !delegationNotice(e),
      ).length
    : 0;
  const text = entry.text.trim();
  const end =
    text.length > 160 ? new Intl.Segmenter().segment(text).containing(160)?.index : undefined;
  const files = entry.images?.map((file) => file.name || file.mimeType);
  const message = {
    messageId: entry.messageId,
    position: entry.position,
    revision: point.revision,
  };
  const fork = () => {
    if (!point.fork || changed || offline) return;
    if (edit) {
      setEdit(false);
      return;
    }
    if (isolated && !worktree) return;
    close();
    void messageCheckpoint(thread, {
      type: "forkFromHere",
      worktree,
      point: { ...message, cursorId: point.fork },
    });
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Surface
        className="dialog settle-dialog message-checkpoint"
        onCloseAutoFocus={(event) => {
          if (review.opener.isConnected) {
            event.preventDefault();
            review.opener.focus();
          }
        }}
        onKeyDown={Dialog.containKeys}
      >
        <Dialog.Title>{edit ? "Edit from here?" : "Fork from here?"}</Dialog.Title>
        <blockquote dir="auto">
          {end != null ? text.slice(0, end) + "…" : text}
          {!!files?.length && <strong>{files.join(", ")}</strong>}
        </blockquote>
        <Dialog.Description>
          {edit ? (
            <>
              This removes the selected message
              {later ? " and " + later + " later " + (later === 1 ? "prompt" : "prompts") : ""},
              including replies, for everyone viewing this thread.
            </>
          ) : entry.type === "user" ? (
            "Start a new thread just before this message. The original thread stays unchanged."
          ) : (
            "Start a new thread with the conversation through this reply. The original thread stays unchanged."
          )}
        </Dialog.Description>
        {!edit && !thread.sideChat && (
          <div className="worktrees checkpoint-folder">
            <label>
              Fork location
              <select
                ref={location}
                value={isolated ? "worktree" : "here"}
                onChange={(event) => {
                  setBases(undefined);
                  setError("");
                  setIsolated(event.target.value === "worktree");
                }}
              >
                <option value="here">This folder</option>
                <option value="worktree">New worktree</option>
              </select>
            </label>
            {isolated &&
              (error ? (
                <p role="alert">{error}</p>
              ) : bases ? (
                <fieldset>
                  <BranchFields
                    branch={branch}
                    setBranch={setBranch}
                    bases={bases}
                    selected={selected}
                    setRef={setSelected}
                  />
                  <p>Starts at the selected commit. Local changes stay in this folder.</p>
                </fieldset>
              ) : (
                <p role="status">Reading branches…</p>
              ))}
          </div>
        )}
        <p>
          {entry.type === "user" &&
            "The original message and any attachments will be ready to edit. "}
          Nothing will be sent. Project files stay as they are.
        </p>
        {edit && chat.queue.length > 0 && <p>Queued messages will stay paused.</p>}
        {changed || offline ? (
          <p role="alert">Check the connection and review the message again.</p>
        ) : (
          edit &&
          occupied && (
            <p role="alert">
              Review your current draft and attachments before editing an earlier message.
            </p>
          )
        )}
        <div className="row">
          <Dialog.Close className="soft-btn">Cancel</Dialog.Close>
          {point.fork && (
            <button
              className={edit ? "soft-btn" : "primary-btn"}
              disabled={changed || offline || (isolated && !worktree)}
              onClick={fork}
            >
              {edit ? "Fork instead" : "Fork from here"}
            </button>
          )}
          {edit && (
            <button
              className="primary-btn"
              disabled={changed || offline || occupied || draftRevision == null}
              onClick={() => {
                if (!point.edit || draftRevision == null) return;
                close();
                void messageCheckpoint(thread, {
                  type: "editFromHere",
                  point: { ...message, cursorId: point.edit },
                  draftRevision,
                });
              }}
            >
              Edit from here
            </button>
          )}
        </div>
      </Dialog.Surface>
    </Dialog.Root>
  );
}
