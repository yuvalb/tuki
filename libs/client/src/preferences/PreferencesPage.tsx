import {
  ArrowLeft,
  Keyboard,
  SlidersHorizontal,
  MessagesSquare,
  MessageSquareText,
  Folder,
  ShieldCheck,
  Library,
  MonitorSmartphone,
  Archive,
  RefreshCw,
  FlaskConical,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import * as Dialog from "../Dialog";
import { useDiscard } from "../host/editorDrafts";
import { settingsPages, type SettingsPage } from "./settingsPages";
import { usePreferences } from "./store";
import { labFeatures } from "./lab";
import { AgentIcon } from "../agents/AgentIcon";
import { AgentAccess, IdleAgents } from "./AgentAccess";
import { Agents } from "./Agents";
import type { Page } from "../app/Navigation";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { UsageRecord } from "../chat/history";
import { useChats, useChatActions } from "../chat/store";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { Settings } from "./Settings";
import { Usage } from "./Usage";
import "./preferences.css";
import { useHost } from "../host/host";

type Props = {
  page: Page;
  project?: string;
  onPage: (page: Page) => void;
  beforePageChange?: Ref<(proceed: () => void) => void>;
  onClose: () => void;
  returnTo?: string;
  onChat?: () => void;
};

function UsageHistory({ onClose, onChat }: Pick<Props, "onClose" | "onChat">) {
  const host = useHost();
  const { selectThread } = useChatActions();
  const threads = useChats((state) => state.threads);
  const [records, setRecords] = useState<UsageRecord[]>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // Use the time index so opening Usage never reads transcripts or media.
    const start = new Date();
    start.setDate(start.getDate() - 89);
    start.setHours(0, 0, 0, 0);
    let active = true;
    void host.platform.remote
      .usage(+start)
      .then((result) => {
        if (active) setRecords(result);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refresh]);
  return (
    <Usage
      records={records ?? []}
      loading={loading}
      error={error}
      onRefresh={() => {
        setLoading(true);
        setError(false);
        setRefresh((n) => n + 1);
      }}
      onClose={onClose}
      threads={threads}
      onThread={(id) => {
        onClose();
        onChat?.();
        void selectThread(id);
      }}
    />
  );
}

const groups = [
  ["Preferences", ["general", "threads", "chat", "shortcuts", "projects"]],
  ["Agents", ["providers", "permissions", "sharing"]],
  ["System", ["devices", "backups", "updates", "lab"]],
] as const;
const icons = {
  general: SlidersHorizontal,
  shortcuts: Keyboard,
  threads: MessagesSquare,
  chat: MessageSquareText,
  projects: Folder,
  providers: AgentIcon,
  permissions: ShieldCheck,
  sharing: Library,
  devices: MonitorSmartphone,
  backups: Archive,
  updates: RefreshCw,
  lab: FlaskConical,
};

type Destination = { root?: string; page: SettingsPage; target?: string };

function setting(page: SettingsPage, target: string | undefined, label: string, terms: string) {
  return { page, target, label, text: [settingsPages[page], label, terms].join(" ").toLowerCase() };
}

const settingsIndex = [
  setting(
    "shortcuts",
    undefined,
    "Keyboard shortcuts",
    "bindings hotkeys keys ctrl / change reset shortcuts",
  ),
  setting("general", "theme", "Theme", "appearance tuki dark light system"),
  setting("general", "zoom", "App zoom", "appearance scale size actual reset this device"),
  setting("general", "size", "Chat font size", "appearance preview"),
  setting(
    "general",
    "streaming",
    "Streaming mode",
    "chat agent responses tokens paragraphs messages this device",
  ),
  setting("general", "links", "Open web links in", "external sidebar browser"),
  setting(
    "general",
    "announcements",
    "Screen reader",
    "announcements status only messages everything thread window title",
  ),
  setting(
    "general",
    "alerts",
    "Notifications",
    "send alerts off needs attention finished turns approvals questions failures include side chats sound waiting thread badge lock screen privacy notification details private project name title this device",
  ),
  setting(
    "chat",
    "send",
    "Send message",
    "composer keyboard shortcut shift ctrl + enter cmd command",
  ),
  setting("chat", "delivery", "While the agent works", "composer queue steer follow-up shortcut"),
  setting("chat", "suggest", "Suggest next prompt", "composer suggestions model tab"),
  setting(
    "chat",
    "gitSuggestions",
    "Suggest commit and pull request text",
    "git github pr suggestions model staged changes",
  ),
  setting(
    "threads",
    "settlement",
    "Settle threads automatically",
    "automatic settlement idle days pull request merges merged closes closed",
  ),
  setting("threads", "threads", "Resume interrupted threads", "automatically restart"),
  setting(
    "chat",
    "dictation",
    "Dictation",
    "voice microphone speech spoken language recognizer model download vocabulary tidy",
  ),
  setting(
    "projects",
    "display",
    "Project name and icon",
    "display rename reopen removed projects color",
  ),
  setting(
    "threads",
    "account-access",
    "Account access",
    "access approval mode auto review full access set as default clear default",
  ),
  setting(
    "threads",
    "model",
    "Default model",
    "apply to override inherit project new threads folder worktree agent account provider server",
  ),
  setting(
    "providers",
    "accounts",
    "Your agents",
    "accounts sign in login update enable disable manage",
  ),
  setting(
    "providers",
    "install",
    "Add an agent",
    "install download registry refresh clean up old versions",
  ),
  setting("providers", "idle", "Idle agents", "disconnect review"),
  setting(
    "permissions",
    "browser-default",
    "Browser control · New threads",
    "agent access default permissions",
  ),
  setting(
    "permissions",
    "tools-default",
    "Workspace tools · New threads",
    "agent access default permissions",
  ),
  setting("permissions", "messages", "Agent messages", "automatic on request"),
  setting("sharing", undefined, "Context Unifier", "skills instructions memories sync"),
  setting(
    "devices",
    "phones",
    "Paired clients",
    "web browser localhost phone access connected devices pair a phone paired devices revoke refresh copy private link",
  ),
  setting("devices", "hosts", "Linked hosts", "link computer private access share revoke refresh"),
  setting("backups", "backup", "Backup and restore", "export import daily schedule"),
  setting("backups", "reset", "Restore defaults", "reset shared settings"),
  setting(
    "updates",
    undefined,
    "App updates",
    "nightly version release notes download automatically",
  ),
  ...labFeatures.map((f) =>
    setting("lab", f.setting, f.title, "experimental " + f.description + " " + f.details),
  ),
];

export function PreferencesPage({
  page,
  onPage,
  onClose,
  returnTo,
  onChat,
  project,
  beforePageChange,
}: Props) {
  const host = useHost();
  const platform = host.platform;
  const linking = useChats((s) => !!s.hosts);
  const devicesWarning = useChats((s) => !!s.hostWarning);
  const backupWarning = useChats((s) => !!s.backupWarning);
  const themes = usePreferences((s) => s.customThemes);
  const [query, setQuery] = useState("");
  const [destination, setDestination] = useState<Destination>();
  const heading = useRef<HTMLHeadingElement>(null);
  const nav = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const modal = platform?.settingsDialog;
  const content = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);
  const discard = useDiscard(false);
  // Workspace commands can replace the editor without dismissing the dialog.
  useImperativeHandle(modal && page !== "usage" ? beforePageChange : null, () => (proceed) => {
    const field = document.activeElement;
    if (field instanceof HTMLInputElement && content.current?.contains(field)) field.blur();
    discard.confirm(proceed, !!content.current?.querySelector("[data-unsaved-setting]"));
  });
  const phones = !!platform?.managePhones;
  const hosts = linking && !!platform?.manageHosts;
  function available(id: SettingsPage) {
    if (id === "devices") return phones || hosts;
    if (id === "updates") return !!platform?.updates;
    return true;
  }
  const active = page === "settings" || page === "usage" ? "general" : page;
  const words = query.trim().toLowerCase();
  const tokens = words.split(/\s+/);
  function select({ page: next, target, root }: Destination) {
    setQuery("");
    setDestination({ page: next, target, root });
    if (next !== page) onPage(next);
  }
  useEffect(() => {
    if (page === "usage") return;
    if (modal && page === "settings") {
      search.current?.focus();
      return;
    }
    const node = heading.current;
    if (!node) return;
    if (page === "settings" && !node.getClientRects().length) {
      nav.current?.querySelector("button")?.focus();
      return;
    }
    const target = destination?.page === page && destination.target;
    const field =
      target && node.parentElement?.querySelector<HTMLElement>('[data-setting="' + target + '"]');
    if (field) {
      const details = field.closest("details");
      if (details) details.open = true;
      if (field.tabIndex < 0) field.tabIndex = -1;
      field.focus({ preventScroll: true });
      field.scrollIntoView({ block: "center" });
    } else if (page === "projects" && project) {
      (
        node.parentElement?.querySelector<HTMLElement>(
          ".project-display[data-current] .project-rename",
        ) ?? node
      ).focus();
    } else node.focus();
  }, [page, destination, modal, project]);
  useEffect(() => {
    if (page === "usage" || modal) return;
    function close(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (query) {
        setQuery("");
        search.current?.focus();
      } else onClose();
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose, page, query, modal]);
  if (page === "usage") return <UsageHistory onClose={onClose} onChat={onChat} />;
  const results = words
    ? settingsIndex.filter(({ page, target, text }) => {
        if (
          !available(page) ||
          (target === "account-access" && !platform?.capabilities.configureAgents) ||
          (target === "zoom" && !platform?.zoom) ||
          (target === "install" && platform?.agents?.canInstall === false) ||
          (target === "phones" && !phones) ||
          (target === "hosts" && !hosts) ||
          (target === "links" && platform && !platform.capabilities.openLinks)
        )
          return false;
        if (target === "theme") text += " " + Object.keys(themes).join(" ").toLowerCase();
        return tokens.every((word) => text.includes(word));
      })
    : [];
  const settings = (
    <div className="prefs settings-shell" data-index={page === "settings"} data-search={!!words}>
      <header className="settings-header">
        {modal ? (
          <Dialog.Title>Settings</Dialog.Title>
        ) : (
          <button className="text-action" onClick={onClose}>
            <ArrowLeft />
            Back to {returnTo ?? "chat"}
            <kbd>Esc</kbd>
          </button>
        )}
        <label>
          <Search />
          <input
            ref={search}
            className="settings-search"
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results[0] && !e.nativeEvent.isComposing) {
                // Enter must not also activate the first button of a discard prompt.
                e.preventDefault();
                select(results[0]);
              }
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
        </label>
      </header>
      <nav aria-label="Preferences" ref={nav}>
        {groups.map(([name, pages]) => (
          <div key={name}>
            <div className="settings-group">{name}</div>
            {pages.map((id) => {
              if (!available(id)) return null;
              const Icon = icons[id];
              const warning =
                (id === "devices" && devicesWarning) || (id === "backups" && backupWarning);
              return (
                <button
                  key={id}
                  aria-label={settingsPages[id]}
                  aria-description={warning ? "Unresolved warning" : undefined}
                  aria-current={!words && id === active ? "page" : undefined}
                  onClick={() => select({ page: id })}
                >
                  {warning ? <TriangleAlert aria-hidden className="settings-warning" /> : <Icon />}
                  {settingsPages[id]}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {words && (
        <main className="prefs-scroll">
          <div className="prefs-body">
            <h1>Search results</h1>
            {!results.length && <p role="status">No matching settings</p>}
            {results.map((item) => (
              <button
                key={item.page + item.label}
                className="settings-hit"
                onClick={() => select(item)}
              >
                {item.label}
                <small>{settingsPages[item.page]}</small>
              </button>
            ))}
          </div>
        </main>
      )}
      <main key={active} className="prefs-scroll settings-detail" hidden={!!words}>
        <div className="prefs-body">
          <button
            className="text-action settings-back"
            onClick={() => {
              setDestination(undefined);
              onPage("settings");
            }}
          >
            <ArrowLeft />
            All settings
          </button>
          <h1 ref={heading} tabIndex={-1}>
            {settingsPages[active]}
          </h1>
          {!available(active) ? (
            <p>This page is unavailable here.</p>
          ) : active === "shortcuts" ? (
            <KeyboardShortcuts navigate={onPage} />
          ) : active === "permissions" ? (
            <AgentAccess />
          ) : (
            <>
              <Settings
                page={active}
                project={project}
                defaults={(root) => select({ page: "threads", target: "model", root })}
                initialRoot={destination?.page === "threads" ? destination.root : undefined}
              />
              {active === "providers" && (
                <>
                  <Agents />
                  <IdleAgents />
                </>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
  if (!modal) return settings;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Surface
        overlay="shade settings-shade"
        ref={content}
        className="settings-window"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (page === "settings") search.current?.focus();
          else heading.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement !== document.body) return;
          if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body)
            opener.focus({ preventScroll: true });
          else document.querySelector<HTMLElement>(".settings-link")?.focus();
        }}
        onEscapeKeyDown={(event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            (target.closest(".key-edit, .project-display input") ||
              (target instanceof HTMLInputElement &&
                target.type === "search" &&
                target.value &&
                (target === search.current || target.closest(".key-settings"))))
          ) {
            event.preventDefault();
          } else if (query) {
            event.preventDefault();
            setQuery("");
            search.current?.focus();
          }
        }}
      >
        {settings}
        <Dialog.Close className="icon settings-close" aria-label="Close settings">
          <X />
        </Dialog.Close>
        {discard.dialog}
      </Dialog.Surface>
    </Dialog.Root>
  );
}
