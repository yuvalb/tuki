import { observeRequest, requestMessage } from "../observeRequest";
import * as Dialog from "@radix-ui/react-dialog";
import type { ContextPreview, ContextUnifier as Review, WorkspaceCommand } from "@tuki/protocol";
import { RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useProviderName } from "../agents/agents";
import { useChats } from "../chat/state";
import "./context-unifier.css";
import { useHost } from "../host/host";

function Preview({ revision, id }: { revision: string; id: string }) {
  const host = useHost();
  const [preview, setPreview] = useState<ContextPreview>();
  const [error, setError] = useState("");
  useEffect(() => {
    return observeRequest(
      host.platform.remote.request({ type: "previewImport", revision, id }),
      setPreview,
      (e) => setError(requestMessage(e)),
    );
  }, [id, revision]);
  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p role="status">Reading preview…</p>;
  return (
    <>
      <pre tabIndex={0}>{preview.text || "Empty file"}</pre>
      {preview.truncated && <small>Only the beginning of this file is shown.</small>}
    </>
  );
}

type Change = Extract<WorkspaceCommand, { type: "syncContexts" | "disableContextSync" }>;

function ReviewContexts() {
  const host = useHost();
  const providerName = useProviderName();
  const [review, setReview] = useState<Review>();
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    return observeRequest(
      host.platform.remote.request({ type: "reviewContexts" }),
      setReview,
      (e) => setError(requestMessage(e)),
    );
  }, [refresh]);

  async function apply(command: Change) {
    setBusy(true);
    setConfirm(false);
    setPreview(undefined);
    setError("");
    setNotice("");
    try {
      const updated = await host.platform.remote.request(command);
      setReview(updated);
      setNotice(
        updated.enabled
          ? "Sync complete. Reconnect open sessions to pick up changes."
          : "Sync stopped.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const query = filter.trim().toLowerCase();
  const visible =
    review?.items.filter((item) =>
      [item.name, item.kind, item.source, item.scope].some((value) =>
        value.toLowerCase().includes(query),
      ),
    ) ?? [];
  const selected =
    review?.items.filter((item) => item.selected && !item.blocked).map((item) => item.id) ?? [];
  function select(ids: Set<string>, selected: boolean) {
    if (!review) return;
    setReview({
      ...review,
      items: review.items.map((item) =>
        !item.blocked && ids.has(item.id) ? { ...item, selected } : item,
      ),
    });
  }

  return (
    <Dialog.Content
      className="dialog unifier"
      onKeyDown={(event) => event.stopPropagation()}
      onEscapeKeyDown={(event) => busy && event.preventDefault()}
      onInteractOutside={(event) => busy && event.preventDefault()}
    >
      <div className="row">
        <Dialog.Title>Context Unifier</Dialog.Title>
        {review && <small>{review.enabled ? "On" : "Off"}</small>}
        <div className="spacer" />
        <button
          className="icon"
          aria-label="Refresh list"
          title="Refresh list and discard pending choices"
          disabled={busy || (!review && !error)}
          onClick={() => {
            setError("");
            setNotice("");
            setConfirm(false);
            setPreview(undefined);
            setReview(undefined);
            setRefresh((n) => n + 1);
          }}
        >
          <RefreshCw />
        </button>
        <Dialog.Close className="icon" aria-label="Close review" disabled={busy}>
          <X />
        </Dialog.Close>
      </div>
      <Dialog.Description>
        Only share files you trust. Skills can run code, and agents may send context to their
        providers.
      </Dialog.Description>
      {!review && !error && <p role="status">Looking for contexts…</p>}
      {review && (
        <>
          <fieldset disabled={busy || confirm} onChange={() => setNotice("")}>
            <legend>Set up sharing for</legend>
            <div className="row">
              {["claude", "codex", ...review.accounts, "other"].map((id) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={review.agents.includes(id)}
                    onChange={(event) =>
                      setReview({
                        ...review,
                        agents: event.target.checked
                          ? [...review.agents, id]
                          : review.agents.filter((a) => a !== id),
                      })
                    }
                  />
                  {id === "other" ? "Other compatible Tuki agents" : providerName(id)}
                </label>
              ))}
            </div>
            <p>
              Claude Code and Codex also get access outside Tuki. Other agents need compatible Tuki
              sessions. Existing access stays in place.
            </p>
            <p>
              Shared memories and project paths, including linked folders, are stored in{" "}
              <code>{review.directory}</code>.
            </p>
            {review.warnings.map((text, index) => (
              <p className="unifier-warning" key={index}>
                {text}
              </p>
            ))}
            <div className="row unifier-filter">
              <input
                dir="auto"
                type="search"
                aria-label="Filter contexts"
                placeholder="Filter by name, type, path or project"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              {[true, false].map((value) => (
                <button
                  key={String(value)}
                  className="text-action"
                  disabled={!visible.some((item) => !item.blocked && item.selected !== value)}
                  onClick={() => select(new Set(visible.map((item) => item.id)), value)}
                >
                  {value
                    ? query
                      ? "Select matches"
                      : "Select all"
                    : query
                      ? "Clear matches"
                      : "Clear selection"}
                </button>
              ))}
            </div>
            <ul aria-label="Context sources">
              {!visible.length && (
                <li>
                  {query
                    ? "No matching contexts."
                    : "No sources found. You can still set up an empty shared folder."}
                </li>
              )}
              {visible.map((item) => (
                <li key={item.id}>
                  <div className="row">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={item.name + " · " + item.scope}
                        aria-describedby={"source-" + item.id}
                        disabled={item.blocked}
                        checked={item.selected && !item.blocked}
                        onChange={(event) => select(new Set([item.id]), event.target.checked)}
                      />
                      <span>
                        <strong dir="auto">{item.name}</strong>{" "}
                        <small>
                          {item.kind} · {item.scope}
                        </small>
                        <code id={"source-" + item.id}>{item.source}</code>
                        {item.detail && (
                          <small className={item.blocked ? "unifier-warning" : undefined}>
                            {item.detail}
                          </small>
                        )}
                      </span>
                    </label>
                    <button
                      className="text-action"
                      aria-label={(preview === item.id ? "Hide preview " : "Preview ") + item.name}
                      aria-describedby={"source-" + item.id}
                      aria-expanded={preview === item.id}
                      disabled={item.blocked}
                      onClick={() => setPreview(preview === item.id ? undefined : item.id)}
                    >
                      {preview === item.id ? "Hide" : "Preview"}
                    </button>
                  </div>
                  {preview === item.id && <Preview revision={review.revision} id={item.id} />}
                </li>
              ))}
            </ul>
            <label>
              <input
                type="checkbox"
                checked={review.automatic}
                onChange={(event) => setReview({ ...review, automatic: event.target.checked })}
              />
              Automatic updates
            </label>
            <p>Refresh selected copies while Tuki runs. Linked skills always reflect edits.</p>
          </fieldset>
          {confirm ? (
            <>
              <p>
                Remove unchanged links and instruction sections created by Tuki? Original files,
                imported copies and shared notes will stay on disk.
              </p>
              <div className="row">
                <button className="soft-btn" onClick={() => setConfirm(false)}>
                  Cancel
                </button>
                <button
                  className="soft-btn danger"
                  onClick={() => apply({ type: "disableContextSync", revision: review.revision })}
                >
                  Confirm stop
                </button>
              </div>
            </>
          ) : (
            <div className="row">
              <span>
                {selected.length} of {review.items.length} selected
              </span>
              <div className="spacer" />
              {review.enabled && (
                <button className="soft-btn" disabled={busy} onClick={() => setConfirm(true)}>
                  Stop syncing
                </button>
              )}
              <button
                className="primary-btn"
                disabled={busy || !review.agents.length}
                onClick={() =>
                  apply({
                    type: "syncContexts",
                    revision: review.revision,
                    agents: review.agents,
                    items: selected,
                    automatic: review.automatic,
                  })
                }
              >
                {review.enabled ? "Sync now" : "Enable and sync"}
              </button>
            </div>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {(busy || notice) && <p role="status">{busy ? "Applying changes…" : notice}</p>}
    </Dialog.Content>
  );
}

export function ContextUnifier() {
  const disconnected = useChats((s) => s.disconnected);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (location.hash !== "#review-contexts") return;
    history.replaceState(history.state, "", location.href.split("#")[0]);
    // Mount Settings first so the two modal dialogs don't hide each other from screen readers.
    setOpen(true);
  }, []);
  return (
    <section className="prefs-section">
      <h2>Context Unifier</h2>
      <div className="prefs-field">
        <span>Share skills, instructions and memories</span>
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger className="soft-btn" disabled={disconnected}>
            Review contexts
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="shade" />
            {disconnected ? (
              <Dialog.Content className="dialog">
                <Dialog.Title>Context Unifier</Dialog.Title>
                <Dialog.Description>
                  Disconnected. Check what was saved after Tuki reconnects.
                </Dialog.Description>
                <Dialog.Close className="soft-btn">Close review</Dialog.Close>
              </Dialog.Content>
            ) : (
              <ReviewContexts />
            )}
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </section>
  );
}
