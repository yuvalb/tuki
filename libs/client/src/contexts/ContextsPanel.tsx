import { observeRequest, requestMessage } from "../observeRequest";
import { useEffect, useState } from "react";
import { ChevronRight, RefreshCw, Search } from "lucide-react";
import type { ContextCatalog, ContextEntry, ContextPreview, SlashCommand } from "@tuki/protocol";
import { commandText, type Thread } from "../chat/history";
import { useProviderName } from "../agents/agents";
import { localAgent } from "../platform/agentRegistry";
import { useChats } from "../chat/store";
import { useFolder } from "../chat/state";
import { ProjectEditor } from "../projects/ProjectEditor";
import { IconButton } from "../app/IconButton";
import "./contexts.css";
import { useHost } from "../host/host";

const sections = { skills: "Skills", instructions: "Instructions", memory: "Memory" };
type Section = keyof typeof sections;

function sourceHint(
  section: Section,
  provider: string,
  agent: string,
  count: number,
  reported: boolean,
) {
  if (section === "skills") {
    if (!reported && count)
      return (
        <>
          <span>On disk</span> · {agent} hasn’t reported a skill list. Commands match by name only.
        </>
      );
    if (count) return `Only skills reported by ${agent} for this session are shown.`;
    if (reported) return `${agent} advertises no skills for this session.`;
    return `${agent} hasn’t reported a skill list for this session. Some agents don’t share one.`;
  }
  if (!localAgent(provider)) {
    const kind = section === "memory" ? "memory" : "instruction";
    return `Tuki can’t detect local ${kind} files for ${agent}.`;
  }
  if (!count) return `No ${section} found for ${agent}.`;
  return `Tuki can detect files on disk but can’t confirm which ones ${agent} loaded.`;
}

function ContextDetails({
  entry,
  thread,
  command,
}: {
  entry: ContextEntry;
  thread: Thread;
  command?: SlashCommand;
}) {
  const host = useHost();
  const { id, path, resolvedPath } = entry;
  const { id: threadId, provider } = thread;
  const [preview, setPreview] = useState<ContextPreview>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!id) return;
    return observeRequest(
      host.platform.remote.request({ type: "readContext", threadId, provider, id }),
      setPreview,
      (err) => setError(requestMessage(err)),
    );
  }, [id, threadId, provider]);

  return (
    <div className="context-details">
      {entry.description && <p dir="auto">{entry.description}</p>}
      {command && (
        <p>
          Matching command <code>{commandText(command.name)}</code>
          {command.description && (
            <>
              {" "}
              · <bdi>{command.description}</bdi>
            </>
          )}
        </p>
      )}
      {path && <code>{resolvedPath || path}</code>}
      {resolvedPath && (
        <p>
          Linked from <code>{path}</code>
        </p>
      )}
      {!id ? (
        <p>{path ? "Preview unavailable for this file." : "The agent provided no local file."}</p>
      ) : error ? (
        <p className="ws-feedback" role="alert">
          {error}
        </p>
      ) : !preview ? (
        <p role="status">Loading preview…</p>
      ) : (
        <>
          {preview.truncated && <p role="status">Showing the beginning of this file.</p>}
          {preview.text ? <pre tabIndex={0}>{preview.text}</pre> : <p>This file is empty.</p>}
        </>
      )}
    </div>
  );
}

export function ContextsPanel({ thread, onDraft }: { thread: Thread; onDraft?: () => void }) {
  const host = useHost();
  const providerName = useProviderName();
  const { id: threadId, provider, setup } = thread;
  const folder = useFolder(thread.workspace);
  const projectId = !thread.sideChat && !thread.archived ? folder?.id : undefined;
  // The first session ID can arrive mid-preview. Skill changes have their own revision.
  const revision = useChats((s) => s.chats[threadId]?.contextRevision);
  const commands = useChats((s) => s.chats[threadId]?.commands);
  const disconnected = useChats((s) => s.disconnected);
  const [catalog, setCatalog] = useState<ContextCatalog>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [section, setSection] = useState<Section>("skills");
  const [project, setProject] = useState(false);
  const [filter, setFilter] = useState("");
  const [opened, setOpened] = useState<ContextEntry>();

  useEffect(() => {
    setCatalog(undefined);
    setOpened(undefined);
    setError("");
    if (disconnected) return;
    return observeRequest(
      host.platform.remote.request({ type: "contexts", threadId, provider }),
      setCatalog,
      (err) => setError(requestMessage(err)),
    );
  }, [threadId, provider, revision, disconnected, setup?.instructions, setup?.replace, refresh]);

  if (disconnected)
    return (
      <p className="ws-message" role="status">
        Waiting for Tuki to reconnect…
      </p>
    );
  const needle = filter.trim().toLocaleLowerCase();
  const matches = new Map<string, SlashCommand>();
  if (section === "skills" && catalog && !catalog.skillsReported)
    for (const command of commands ?? []) matches.set(commandText(command.name).slice(1), command);
  const items = catalog?.[section].filter(
    ({ name, source, description, path, resolvedPath }) =>
      !needle ||
      [name, source, description, path, resolvedPath, matches.get(name)?.description].some((s) =>
        s?.toLocaleLowerCase().includes(needle),
      ),
  );
  return (
    <section className="ws-panel" aria-label="Contexts">
      <div className="context-sections row" role="group" aria-label="Context sources">
        {projectId && (
          <button className="text-action" aria-pressed={project} onClick={() => setProject(true)}>
            Project
          </button>
        )}
        {(Object.keys(sections) as Section[]).map((key) => (
          <button
            className="text-action"
            key={key}
            aria-pressed={!(project && projectId) && key === section}
            onClick={() => {
              setProject(false);
              setSection(key);
              setOpened(undefined);
              setFilter("");
            }}
          >
            {sections[key]} {catalog && <span>{catalog[key].length}</span>}
          </button>
        ))}
      </div>
      {project && projectId ? (
        <ProjectEditor key={projectId} thread={thread} projectId={projectId} onDraft={onDraft} />
      ) : (
        <>
          <div className="context-search row">
            <label className="ws-filter">
              <Search />
              <input
                dir="auto"
                type="search"
                aria-label={"Search " + section}
                placeholder={"Search " + section}
                value={filter}
                onChange={(event) => {
                  setFilter(event.target.value);
                  setOpened(undefined);
                }}
              />
            </label>
            <IconButton
              icon={RefreshCw}
              title="Refresh contexts"
              run={() => setRefresh((n) => n + 1)}
            />
          </div>
          {error ? (
            <p className="ws-feedback" role="alert">
              {error}
            </p>
          ) : !catalog || !items ? (
            <p className="ws-message" role="status">
              Looking for contexts…
            </p>
          ) : (
            <div className="ws-list" key={section}>
              <p className="context-hint">
                {sourceHint(
                  section,
                  provider,
                  providerName(provider),
                  catalog[section].length,
                  catalog.skillsReported,
                )}
              </p>
              {catalog.limited && (
                <p className="notice">Tuki reached a scan limit. Some sources may be missing.</p>
              )}
              {!items.length && needle && (
                <p className="ws-message" role="status">
                  No matches
                </p>
              )}
              {items.map((entry) => {
                const expanded = entry === opened;
                const command = matches.get(entry.name);
                const detail =
                  entry.description || command?.description || entry.resolvedPath || entry.path;
                return (
                  <div key={entry.id ?? entry.name} className="context-entry">
                    <button
                      className="ws-row"
                      aria-expanded={expanded}
                      onClick={() => setOpened(expanded ? undefined : entry)}
                    >
                      <ChevronRight size={14} />
                      <span className="ws-ellipsis">
                        <strong dir="auto">{entry.name}</strong>
                        {command && <small className="context-match">Command match</small>}
                        {!expanded && detail && <span>{detail}</span>}
                      </span>
                      <small>{entry.source}</small>
                    </button>
                    {expanded && <ContextDetails entry={entry} thread={thread} command={command} />}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
