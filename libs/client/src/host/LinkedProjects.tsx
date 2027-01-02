import { sideChatsByParent, sideChatParent } from "../model/sideChats";
import { SideChatGroup } from "../app/SideChatGroup";
import { failed } from "../model/attention";
import { sideChatLabels } from "../model/chatLabels";
import { RelativeTime } from "../app/RelativeTime";
import { memo, useCallback, useState } from "react";
import { useStore } from "zustand";
import { useHost, type Host } from "./host";
import { useSwitcher } from "./HostSwitcher";
import { ChevronDown, Folder, Monitor } from "lucide-react";
import { projectSymbol } from "../projects/ProjectIconPicker";
import type { HostStatus, HostThread, HostProject } from "@tuki/protocol";
import { useChats } from "../chat/store";
import { projectLabels } from "../model/projects";
import type { LinkedHost } from "../model/linkedHosts";
import "./linkedProjects.css";

export const hostStatus = {
  connected: "Connected",
  connecting: "Connecting…",
  offline: "Offline",
  ended: "Access ended",
  replaced: "Host changed",
  update: "Update required",
} satisfies Record<HostStatus, string>;

function projectGroups(host: LinkedHost, search: string, showSnoozed: boolean) {
  const label = projectLabels(host.projects, {});
  const folders = new Map(host.projects.map((p) => [p.root, p.id ?? ""]));
  const groups = new Map<
    string,
    { project?: HostProject; title: string; rows: [string, HostThread, string][] }
  >();
  for (const project of host.projects)
    if (project.primary && project.id)
      groups.set(project.id, { project, title: label(project.root), rows: [] });
  const sleeping = new Set(host.projects.filter((p) => p.snoozed && p.id).map((p) => p.id));
  const labels = sideChatLabels(host.threads);
  const query = search.trim().toLowerCase();
  const threads: Record<string, HostThread & { id: string }> = Object.fromEntries(
    Array.from(
      host.threads,
      ([id, t]) => [id, { ...t, id, title: labels.get(id) ?? t.title }] as const,
    ),
  );
  const children = sideChatsByParent(threads);
  for (const thread of Object.values(threads)) {
    if (sideChatParent(threads, thread)) continue;
    const { id, title } = thread;
    const key = folders.get(thread.workspace) ?? thread.workspace;
    if (
      !query &&
      !showSnoozed &&
      sleeping.has(key) &&
      !thread.waiting &&
      !thread.failed &&
      !children.get(id)?.some((t) => t.waiting || t.failed)
    )
      continue;
    const project = key ? label(thread.workspace) : "No Project";
    const group = groups.get(key) ?? { title: project, rows: [] };
    if (query && ![host.name, project, title].some((text) => text.toLowerCase().includes(query))) {
      const matches = children.get(id)?.filter((t) => t.title.toLowerCase().includes(query));
      if (!matches?.length) continue;
      children.set(id, matches);
    }
    group.rows.push([id, thread, project]);
    groups.set(key, group);
  }
  return {
    groups: Array.from(groups).filter(
      ([key, group]) => group.rows.length || (!query && (showSnoozed || !sleeping.has(key))),
    ),
    children,
    sleeping,
  };
}

const HostProjects = memo(function HostProjects({
  host,
  hostId,
  search,
}: {
  host: LinkedHost;
  hostId: string;
  search: string;
}) {
  const switcher = useSwitcher();
  const [showSnoozed, setShowSnoozed] = useState(false);
  const { groups, children, sleeping } = projectGroups(host, search, showSnoozed);
  const hasSnoozed = sleeping.size > 0;
  const revealMatch = useCallback(
    (project: HTMLDetailsElement | null) => {
      if (project && search.trim()) project.open = true;
    },
    [search],
  );
  if (search && !groups.length) return null;
  const connected = host.status === "connected";
  const control = !hostId || !!host.control;
  const canOpen = control && connected && switcher;
  const access = hostId
    ? control
      ? "Control"
      : "View only"
    : switcher?.home.platform.capabilities.manageHost
      ? "This computer"
      : "Original host";
  const needsReview = (t: HostThread) => !t.archived && (t.waiting || !!t.failed);
  function threadRow(id: string, t: HostThread, project: string, title: string, parent?: string) {
    const label = t.archived
      ? "Archived"
      : connected && t.waiting
        ? "Needs attention"
        : connected && t.failed
          ? "Turn failed"
          : connected && t.busy
            ? "Working"
            : t.organization?.type === "settled"
              ? "Settled"
              : t.organization?.type === "snoozed"
                ? "Snoozed"
                : "";
    const time = t.updated > 0 && Number.isFinite(new Date(t.updated).getTime()) && (
      <RelativeTime timestamp={t.updated} />
    );
    return canOpen ? (
      <button
        className="linked-thread"
        aria-description={host.name + " · " + project}
        key={id}
        onClick={() => switcher.open(hostId, id, parent)}
      >
        <bdi title={t.title}>
          {t.sideChat && "Side chat · "}
          {t.title || "New thread"}
          {project !== title && <small>{project}</small>}
        </bdi>
        {t.unread && <i aria-label="Unread" />}
        <small>
          {label && <span>{label}</span>}
          {time}
        </small>
      </button>
    ) : (
      <div className="linked-thread" key={id}>
        <bdi title={t.title}>
          {t.sideChat && "Side chat · "}
          {t.title || "New thread"}
          {project !== title && <small>{project}</small>}
        </bdi>
        {t.unread && <i aria-label="Unread" />}
        <small>
          {label && <span>{label}</span>}
          {time}
        </small>
      </div>
    );
  }
  return (
    <section className="linked-projects" aria-label={host.name + " · " + access}>
      <div className="linked-heading">
        <Monitor aria-hidden="true" />
        <bdi title={host.origin}>{host.name}</bdi>
        <small>{connected ? access : hostStatus[host.status]}</small>
      </div>
      {host.seen !== undefined && (
        <small>Last connected {new Date(host.seen).toLocaleString()}</small>
      )}
      {connected && !groups.length && !hasSnoozed && <small>No shared projects or threads</small>}
      {hasSnoozed && !search.trim() && (
        <button
          className="linked-thread"
          aria-expanded={showSnoozed}
          onClick={() => setShowSnoozed(!showSnoozed)}
        >
          {showSnoozed ? "Hide snoozed projects" : "Show snoozed projects"}
        </button>
      )}
      {groups.map(([key, { project: owner, title, rows }]) => {
        const count = connected
          ? rows.reduce(
              (total, [id, t]) =>
                total +
                Number(needsReview(t)) +
                (children.get(id)?.filter(needsReview).length ?? 0),
              0,
            )
          : 0;
        return (
          <details key={key} ref={revealMatch} open>
            <summary aria-description={count ? count + " need attention" : undefined}>
              <ChevronDown aria-hidden="true" />
              {owner ? (
                projectSymbol(owner.symbol ?? "folder", owner.color ?? "default", owner.icon)
              ) : (
                <Folder aria-hidden="true" />
              )}
              <bdi>{title}</bdi>
              {sleeping.has(key) && <small>Snoozed</small>}
              {count > 0 && (
                <b className="workflow-count" aria-hidden="true">
                  {count}
                </b>
              )}
            </summary>
            {rows.length === 0 && <small>No threads</small>}
            {rows
              .sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated)
              .map(([id, t, project]) => {
                const parent = threadRow(id, t, project, title);
                const chats = children.get(id);
                if (!chats) return parent;
                return (
                  <SideChatGroup
                    key={id}
                    title={t.title}
                    parent={parent}
                    count={chats.length}
                    attention={connected && chats.some(needsReview)}
                    current={search}
                  >
                    {chats.map((chat) => threadRow(chat.id, chat, project, title, id))}
                  </SideChatGroup>
                );
              })}
          </details>
        );
      })}
    </section>
  );
});

function HomeProjects({ home, name, search }: { home: Host; name: string; search: string }) {
  const threads = useStore(home.chats, (s) => s.threads);
  const folders = useStore(home.chats, (s) => s.projectFolders);
  const snoozes = useStore(home.chats, (s) => s.projectSnoozes);
  const titles = useStore(home.preferences, (s) => s.projectTitles);
  const appearances = useStore(home.preferences, (s) => s.projectAppearances);
  const icons = useStore(home.preferences, (s) => s.projectIcons);
  const host: LinkedHost = {
    name,
    origin: "",
    status: "connected",
    projects: (folders ?? []).map(({ root, id, name, primary }) => ({
      root,
      id: id ?? undefined,
      name,
      primary,
      title: titles[root],
      icon: icons[root],
      symbol: appearances[root]?.icon ?? appearances[root]?.suggestedIcon,
      color: appearances[root]?.color ?? appearances[root]?.suggestedColor,
      snoozed: id ? snoozes?.[id]?.type === "snoozed" : false,
    })),
    threads: new Map(
      Object.entries(threads)
        .filter(([, t]) => !t.transient)
        .map(([id, t]) => [
          id,
          {
            title: t.title,
            updated: t.updated,
            workspace: t.workspace,
            provider: t.provider,
            organization: t.organization,
            busy: !!t.busy,
            waiting: !!t.waiting,
            parentId: t.parentId,
            failed: !t.organization && failed(t),
            sideChat: !!t.sideChat,
            pinned: !!t.pinned,
            archived: !!t.archived,
            unread: !!t.unread,
          },
        ]),
    ),
  };
  return <HostProjects hostId="" host={host} search={search} />;
}

export function LinkedProjects({
  search = "",
  before = false,
}: {
  search?: string;
  before?: boolean;
}) {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  const rows = [...hosts.linked];
  const current = rows.findIndex(([id]) => id === active.id);
  if (before && current < 0) return null;
  return (
    <>
      {before && switcher && (
        <HomeProjects home={switcher.home} name={hosts.name || "This host"} search={search} />
      )}
      {Array.from(
        before ? rows.slice(0, current) : rows.slice(current + 1),
        ([id, host]) =>
          !switcher?.hidden.has(id) && (
            <HostProjects key={id} hostId={id} host={host} search={search} />
          ),
      )}
    </>
  );
}

export function LocalHostLabel({ search }: { search?: string }) {
  const active = useHost();
  const switcher = useSwitcher();
  const hosts = useChats((state) => state.hosts) ?? switcher?.directory;
  if (!hosts?.linked.size) return null;
  return (
    <>
      {active.id && switcher && (
        <div className="host-return">
          <button className="soft-btn" onClick={() => switcher.open("")}>
            Return to <bdi>{hosts.name || "this computer"}</bdi>
          </button>
          <small>
            {switcher.home.platform.capabilities.manageHost &&
              "Settings and automation stay on the original computer. "}
            Home follows each computer’s settings.
          </small>
        </div>
      )}
      {active.id && <LinkedProjects before search={search} />}
      <div className="linked-heading">
        <Monitor aria-hidden="true" />
        <bdi>{hosts.linked.get(active.id)?.name ?? (hosts.name || "This host")}</bdi>
        <small>Current host</small>
      </div>
      {switcher && (
        <details className="host-filter">
          <summary>Show hosts</summary>
          {Array.from(hosts.linked, ([id, row]) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={active.id === id || !switcher.hidden.has(id)}
                disabled={active.id === id}
                onChange={() => switcher.hide(id)}
              />
              <bdi>{row.name}</bdi>
            </label>
          ))}
        </details>
      )}
    </>
  );
}
