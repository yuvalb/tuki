import { useState } from "react";
import type { ThreadLabel } from "@tuki/protocol";
import { Plus, Pencil } from "lucide-react";
import { usePreferences } from "./store";
import { useChats, useChatActions } from "../chat/store";
import { Dot, useLabelChange } from "../app/Labels";
import { nextLabelColor } from "../model/labels";
import { basename } from "../chat/history";

export function LabelSettings({ onClose }: { onClose: () => void }) {
  const labels = usePreferences((s) => s.threadLabels);
  const threads = useChats((s) => s.threads);
  const { selectThread } = useChatActions();
  const [editing, setEditing] = useState<ThreadLabel | null>();
  const [show, setShow] = useState<string>();
  return (
    <section className="prefs-section label-settings" data-setting="labels">
      <div className="row">
        <h2>All projects</h2>
        <button className="soft-btn" onClick={() => setEditing(null)}>
          <Plus /> New label
        </button>
      </div>
      <p>
        Labels are shared across this profile. Agents can read their names and descriptions in every
        project.
      </p>
      {editing !== undefined && (
        <LabelEditor
          key={editing?.id ?? "new"}
          label={editing}
          close={() => setEditing(undefined)}
        />
      )}
      {!labels.length && editing === undefined && (
        <p>Create a label here or from a thread’s menu.</p>
      )}
      {labels.map((l) => {
        const matches = Object.values(threads).filter((t) => t.labelIds?.includes(l.id));
        return (
          <div key={l.id} className="label-line">
            <div className="row">
              <Dot label={l} />
              <span>
                <b dir="auto">{l.name}</b>
                <small dir="auto">{l.description}</small>
              </span>
              <button
                className="text-action"
                aria-expanded={show === l.id}
                disabled={!matches.length}
                onClick={() => setShow(show === l.id ? undefined : l.id)}
              >
                {matches.length} {matches.length === 1 ? "thread" : "threads"}
              </button>
              <button aria-label={"Edit " + l.name} className="icon" onClick={() => setEditing(l)}>
                <Pencil />
              </button>
            </div>
            {show === l.id && (
              <div className="label-list">
                {matches.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => {
                      onClose();
                      void selectThread(t.id);
                    }}
                  >
                    <span>
                      {t.title}
                      <small>
                        {basename(t.workspace)}
                        {t.archived ? " · Archived" : ""}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

function LabelEditor({ label, close }: { label: ThreadLabel | null; close: () => void }) {
  const labels = usePreferences((s) => s.threadLabels);
  const [name, setName] = useState(label?.name ?? "");
  const [color, setColor] = useState(() => label?.color ?? nextLabelColor(labels));
  const [description, setDescription] = useState(label?.description ?? "");
  const [target, setTarget] = useState<ThreadLabel>();
  const [confirm, setConfirm] = useState<"delete" | "merge">();
  const { busy, save, error } = useLabelChange();
  const content = { name: name.trim(), color, description: description.trim() };
  return (
    <form
      className="label-editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !confirm)
          void save(
            label
              ? { type: "edit", id: label.id, revision: label.revision, ...content }
              : { type: "create", threadIds: [], ...content },
            close,
          );
      }}
    >
      <fieldset disabled={busy}>
        {confirm && label ? (
          <>
            <p>
              {confirm === "merge"
                ? "Replace “" + label.name + "” with “" + target?.name + "” on every thread?"
                : "Remove “" + label.name + "” from every thread? Threads will be kept."}
            </p>
            <div className="row">
              <button type="button" className="soft-btn" onClick={() => setConfirm(undefined)}>
                Back
              </button>
              <button
                type="button"
                className="soft-btn danger"
                onClick={() => {
                  const key = { id: label.id, revision: label.revision };
                  if (confirm === "delete") void save({ type: "delete", ...key }, close);
                  else if (target)
                    void save(
                      { type: "merge", ...key, into: target.id, intoRevision: target.revision },
                      close,
                    );
                }}
              >
                {confirm === "merge" ? "Confirm merge" : "Confirm deletion"}
              </button>
            </div>
          </>
        ) : (
          <>
            <label>
              Name
              <input
                required
                maxLength={48}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Color
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
            <label>
              Description
              <input
                maxLength={240}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <div className="row">
              <button type="submit" className="soft-btn" disabled={!name.trim()}>
                Save label
              </button>
              <button type="button" className="soft-btn" onClick={close}>
                Cancel
              </button>
              {label && (
                <button
                  type="button"
                  className="text-action danger"
                  onClick={() => setConfirm("delete")}
                >
                  Delete
                </button>
              )}
            </div>
            {label && labels.length > 1 && (
              <div className="row">
                <select
                  aria-label="Merge into"
                  value={target?.id ?? ""}
                  onChange={(e) => setTarget(labels.find((l) => l.id === e.target.value))}
                >
                  <option value="">Merge into…</option>
                  {labels
                    .filter((l) => label.id !== l.id)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="soft-btn"
                  disabled={!target}
                  onClick={() => setConfirm("merge")}
                >
                  Merge
                </button>
              </div>
            )}
          </>
        )}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
