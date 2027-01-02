import { useState } from "react";
import { Check, Minus, Plus, Tags } from "lucide-react";
import type { ThreadLabel, LabelChange } from "@tuki/protocol";
import { usePreferences } from "../preferences/store";
import { useChats } from "../chat/store";
import { useHost } from "../host/host";
import { labelQuery, labelToken, nextLabelColor } from "../model/labels";
import { basename } from "../chat/history";
import { Modal } from "./Modal";
import * as Dialog from "../Dialog";
import "./labels.css";

export function useLabelChange() {
  const host = useHost();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(change: LabelChange, done?: () => void) {
    setBusy(true);
    setError("");
    try {
      await host.platform.remote.request({ type: "changeLabels", change });
      done?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save labels.");
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

export function Dot({ label }: { label: ThreadLabel }) {
  return <i className="label-dot" style={{ backgroundColor: label.color }} />;
}

export function LabelDots({ ids }: { ids: string[] }) {
  const labels = usePreferences((s) => s.threadLabels);
  const items = labels.filter((l) => ids.includes(l.id));
  if (!items.length) return null;
  const names = items.map((l) => l.name).join(", ");
  return (
    <span
      className="label-dots"
      role="img"
      aria-label={"Labels: " + names}
      title={names}
      data-tooltip={names}
    >
      {items.slice(0, 3).map((l) => (
        <Dot key={l.id} label={l} />
      ))}
      {items.length > 3 && "+" + (items.length - 3)}
    </span>
  );
}

export function LabelPicker({
  threadId,
  close,
  phone = false,
}: {
  threadId: string;
  close: () => void;
  phone?: boolean;
}) {
  const labels = usePreferences((s) => s.threadLabels);
  const threads = useChats((s) => s.threads);
  const thread = threads[threadId];
  const limited = !useHost().platform.capabilities.manageHost || phone;
  const [query, setQuery] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [term, setTerm] = useState("");
  const { busy, error, save } = useLabelChange();
  const ids = [threadId, ...extra];
  const canCreate =
    !limited &&
    query.trim() &&
    !labels.some((l) => l.name.toLowerCase() === query.trim().toLowerCase());
  const available = labels.filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Modal className="label-dialog" onDismiss={busy ? undefined : close}>
      <div className="row">
        <Dialog.Title>Labels</Dialog.Title>
        <button className="soft-btn" onClick={close} disabled={busy}>
          Done
        </button>
      </div>
      <Dialog.Description>{thread?.title ?? "Thread unavailable"}</Dialog.Description>
      {!limited && (
        <button
          className="text-action"
          onClick={() => setChoosing(!choosing)}
          aria-expanded={choosing}
        >
          {choosing ? "Back to labels" : "Choose more threads"} · {ids.length} selected
        </button>
      )}
      {choosing ? (
        <>
          <input
            aria-label="Find threads"
            placeholder="Find threads…"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
          <div className="label-list">
            {Object.values(threads)
              .filter(
                (t) =>
                  !t.transient &&
                  !t.archived &&
                  !t.sideChat &&
                  t.id !== threadId &&
                  t.title.toLowerCase().includes(term.toLowerCase()),
              )
              .map((t) => (
                <label key={t.id}>
                  <input
                    type="checkbox"
                    checked={extra.includes(t.id)}
                    onChange={(e) =>
                      setExtra(
                        e.target.checked ? [...extra, t.id] : extra.filter((id) => id !== t.id),
                      )
                    }
                  />
                  <span>
                    {t.title}
                    <small>{basename(t.workspace)}</small>
                  </span>
                </label>
              ))}
          </div>
        </>
      ) : (
        <>
          <input
            type="search"
            maxLength={48}
            aria-label="Find labels"
            placeholder={limited ? "Find a label…" : "Find or create a label…"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="label-list">
            {available.map((l) => {
              const count = ids.filter((id) => threads[id]?.labelIds?.includes(l.id)).length;
              const all = count === ids.length;
              return (
                <button
                  key={l.id}
                  role="checkbox"
                  aria-checked={all ? true : count ? "mixed" : false}
                  disabled={busy}
                  onClick={() =>
                    void save({
                      type: "assign",
                      threadIds: ids,
                      add: all ? [] : [l.id],
                      remove: all ? [l.id] : [],
                    })
                  }
                >
                  <Dot label={l} />
                  <span>
                    {l.name}
                    {l.description && <small>{l.description}</small>}
                  </span>
                  {all ? <Check /> : count ? <Minus /> : null}
                </button>
              );
            })}
            {canCreate ? (
              <button
                disabled={busy}
                onClick={() =>
                  void save(
                    {
                      type: "create",
                      threadIds: ids,
                      name: query.trim(),
                      color: nextLabelColor(labels),
                      description: "",
                    },
                    () => setQuery(""),
                  )
                }
              >
                <Plus />
                Create “{query.trim()}”
              </button>
            ) : (
              !available.length && (
                <p>
                  {labels.length
                    ? "No matching labels."
                    : limited
                      ? "Create labels in Settings on the host."
                      : "Type a name to create your first label."}
                </p>
              )
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}

export function LabelFilters({
  query,
  setQuery,
  any,
  setAny,
}: {
  query: string;
  setQuery: (q: string) => void;
  any: boolean;
  setAny: (a: boolean) => void;
}) {
  const labels = usePreferences((s) => s.threadLabels);
  const [open, setOpen] = useState(false);
  const parsed = labelQuery(query, labels, any);
  const match = /(?:^|\s)label:("[^"]*|[^"\s]*)$/i.exec(query);
  const prefix = match?.[1]?.replace(/^"/, "").toLowerCase();
  const completing = prefix !== undefined && !labels.some((l) => l.name.toLowerCase() === prefix);
  if (!labels.length && !parsed.filtered) return null;
  function toggle(l: ThreadLabel) {
    const chosen = parsed.include.includes(l.id);
    if (completing && match) {
      setQuery((query.slice(0, match.index) + " " + labelToken(l.name)).trimStart() + " ");
      return;
    }
    if (chosen) {
      setQuery(
        query
          .replace(
            /(^|\s)label:(?:"([^"]+)"|([^"\s]+))(?=\s|$)/gi,
            (whole, _space, quoted, word) =>
              (quoted ?? word).toLowerCase() === l.name.toLowerCase() ? "" : whole,
          )
          .trim(),
      );
    } else setQuery((query + " " + labelToken(l.name)).trim() + " ");
  }
  return (
    <div
      className="label-filters"
      onKeyDown={(e) => {
        if (e.key === "Enter") e.stopPropagation();
      }}
    >
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <Tags /> Labels
      </button>
      {(open || parsed.filtered || completing) && (
        <>
          {labels
            .filter((l) =>
              completing && match
                ? l.name.toLowerCase().startsWith(prefix)
                : open || parsed.include.includes(l.id),
            )
            .map((l) => (
              <button
                key={l.id}
                aria-pressed={parsed.include.includes(l.id)}
                onClick={() => toggle(l)}
              >
                <Dot label={l} />
                {l.name}
                {parsed.include.includes(l.id) && " ×"}
              </button>
            ))}
          {open && (
            <button
              aria-pressed={parsed.empty}
              onClick={() =>
                setQuery(
                  parsed.empty
                    ? query.replace(/(^|\s)no:label(?=\s|$)/gi, "").trim()
                    : (query + " no:label").trim(),
                )
              }
            >
              Unlabeled
            </button>
          )}
          {(open || parsed.include.length > 1) && (
            <button onClick={() => setAny(!any)}>{any ? "Match any" : "Match all"}</button>
          )}
          {parsed.filtered && <button onClick={() => setQuery(parsed.text)}>Clear filters</button>}
        </>
      )}
    </div>
  );
}
