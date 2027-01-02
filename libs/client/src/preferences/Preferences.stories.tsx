import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ModelMenu, ModelMenuContent } from "../chat/ModelMenu";
import { AccountAccessDefaults } from "./AccessDefault";
import { AgentAccess } from "./AgentAccess";
import { DefaultModel } from "./DefaultModel";
import { ThreadOptions } from "./ThreadOptions";
import { OpenSettings, SettingsLink, SettingsText } from "./SettingsLink";
import { PreferencesPage } from "./PreferencesPage";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import type { Page } from "../app/Navigation";
import { expect, fn, spyOn, waitFor, within } from "storybook/test";
import preview from "../../.storybook/preview";
import { Settings } from "./Settings";
import { StreamingMode } from "./StreamingMode";
import { chat, thread } from "../../.storybook/workspace";
import { TurnAnnouncements } from "../app/TurnAnnouncements";
import { AnnouncementSettings } from "./AnnouncementSettings";
import { BrowserAlerts } from "./BrowserAlerts";
import { DeviceNotifications } from "./DeviceNotifications";
import { EventChoices, PreviewChoice, Toggle } from "./NotificationControls";
import { defaultOptions } from "./notificationOptions";
import { ProjectSettings } from "./ProjectSettings";
import { Backups } from "./Backups";
import { WarningDetail } from "./WarningDetail";
import { reportBackupWarning } from "../host/warnings";
import { usePreferences } from "./store";
import { useModelPreviews } from "../chat/modelPreviews";
import { useChats } from "../chat/state";
import { setInstalled, useAgents } from "../agents/agents";
import { alertKey, previewKey } from "../transport/notifications";
import { useAppearance } from "./appearance";
import { schema } from "../platform/preferences";
import { localCapabilities, type Platform } from "../platform/platform";
import "./preferences.css";
import { localHost } from "../host/host";

const meta = preview.meta({
  title: "Preferences/Settings",
  component: Settings,
  parameters: { layout: "fullscreen" },
  args: { page: "general" },
  beforeEach() {
    const previous = localStorage.getItem(alertKey);
    const streaming = localStorage.getItem("tuki.streamingMode");
    localStorage.removeItem("tuki.streamingMode");
    const preview = localStorage.getItem(previewKey);
    const options = localStorage.getItem("tuki.notificationOptions");
    localStorage.removeItem("tuki.notificationOptions");
    localStorage.removeItem(previewKey);
    const preferences = usePreferences.getState();
    localStorage.removeItem(alertKey);
    usePreferences.setState(schema.parse({}));
    return () => {
      if (streaming === null) localStorage.removeItem("tuki.streamingMode");
      else localStorage.setItem("tuki.streamingMode", streaming);
      if (previous === null) localStorage.removeItem(alertKey);
      else localStorage.setItem(alertKey, previous);
      if (preview === null) localStorage.removeItem(previewKey);
      else localStorage.setItem(previewKey, preview);
      if (options === null) localStorage.removeItem("tuki.notificationOptions");
      else localStorage.setItem("tuki.notificationOptions", options);
      usePreferences.setState(preferences);
    };
  },
  decorators: [
    function Device(Story, context) {
      useAppearance();
      if (
        context.id === "preferences-settings--search-settings" ||
        context.id === "preferences-settings--project-override"
      )
        return <Story />;
      return (
        <div className="prefs" style={{ display: "block", height: "100vh", overflow: "auto" }}>
          <div className="prefs-body">
            <h1>Settings</h1>
            <Story />
          </div>
        </div>
      );
    },
  ],
});

function permission(result: "pending" | "granted" | "denied" | "error") {
  return () => {
    const request = spyOn(Notification, "requestPermission");
    if (result === "pending") request.mockImplementation(() => new Promise(() => {}));
    else if (result === "error") {
      localStorage.setItem(alertKey, "attention");
      request.mockRejectedValue(new Error("Notification service unavailable"));
    } else request.mockResolvedValue(result);
    return () => request.mockRestore();
  };
}

export const StreamingTokens = meta.story({
  play: async ({ canvas, userEvent }) => {
    const modes = within(canvas.getByRole("group", { name: "Streaming mode" }));
    await expect(modes.getByRole("button", { name: "Paragraphs", pressed: true })).toBeVisible();
    await userEvent.click(modes.getByRole("button", { name: "Tokens" }));
    await expect(canvas.getByText("Show text as it arrives.")).toBeVisible();
    await expect(localStorage.getItem("tuki.streamingMode")).toBe("tokens");
  },
});

export const StreamingMessages = meta.story({
  play: async ({ canvas, userEvent }) => {
    const modes = within(canvas.getByRole("group", { name: "Streaming mode" }));
    await userEvent.click(modes.getByRole("button", { name: "Messages" }));
    await expect(modes.getByRole("button", { name: "Messages", pressed: true })).toBeVisible();
    await expect(canvas.getByText("Show replies when the agent finishes its turn.")).toBeVisible();
  },
});

export const StreamingSaveFailed = meta.story({
  render: () => <StreamingMode />,
  play: async ({ canvas, userEvent }) => {
    const modes = within(canvas.getByRole("group", { name: "Streaming mode" }));
    const save = spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    try {
      await userEvent.click(modes.getByRole("button", { name: "Messages" }));
      await expect(canvas.getByText(/Could not save streaming mode/)).toBeVisible();
      await expect(modes.getByRole("button", { name: "Paragraphs", pressed: true })).toBeVisible();
    } finally {
      save.mockRestore();
    }
  },
});

export const NotificationsPending = meta.story({
  beforeEach: permission("pending"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Needs attention" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("button", { name: "Off", pressed: true })).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Needs attention" })).toBeDisabled();
    await expect(
      canvas.getByRole("button", { name: "Attention and finished turns" }),
    ).toBeDisabled();
    await expect(localStorage.getItem(alertKey)).toBeNull();
  },
});

export const NotificationsDenied = meta.story({
  beforeEach: permission("denied"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Needs attention" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Allow notifications in your browser to receive alerts.",
    );
    await expect(canvas.getByRole("button", { name: "Off", pressed: true })).toBeEnabled();
    await expect(localStorage.getItem(alertKey)).toBe("off");
  },
});

export const NotificationsError = meta.story({
  beforeEach: permission("error"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Attention and finished turns" }));
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not enable notifications here. Check your system settings.",
    );
    await expect(
      canvas.getByRole("button", { name: "Needs attention", pressed: true }),
    ).toBeEnabled();
    await expect(localStorage.getItem(alertKey)).toBe("attention");
  },
});

export const NotificationsEnabled = meta.story({
  beforeEach: permission("granted"),
  play: async ({ mount, userEvent }) => {
    const options = defaultOptions("off", "private");
    const change = fn();
    const pending = await mount(
      <div>
        <EventChoices options={options} pending change={change} />
        <PreviewChoice options={options} pending change={change} />
        <Toggle label="Waiting thread badge" value change={change} />
        <AnnouncementSettings />
        <TurnAnnouncements thread={thread} chat={chat} secondary={false} />
      </div>,
    );
    await expect(pending.getByRole("switch", { name: "Failures" })).toBeDisabled();
    await expect(pending.getByRole("button", { name: "Private" })).toBeDisabled();
    await userEvent.click(pending.getByRole("switch", { name: "Waiting thread badge" }));
    await expect(change).toHaveBeenCalledWith(false);
    await expect(pending.getByRole("button", { name: "Status only" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      document.querySelector(".turn-announcements[aria-live=polite]"),
    ).toBeEmptyDOMElement();
    const canvas = await mount(<Settings page="general" />);
    const all = canvas.getByRole("button", { name: "Attention and finished turns" });
    await userEvent.click(all);
    await expect(Notification.requestPermission).toHaveBeenCalledOnce();
    await expect(all).toHaveAttribute("aria-pressed", "true");
    await expect(localStorage.getItem(alertKey)).toBe("all");
    // A second tab turns notifications off before its storage event arrives.
    localStorage.setItem(alertKey, "off");
    await userEvent.click(canvas.getByRole("switch", { name: "Sound" }));
    await expect(localStorage.getItem(alertKey)).toBe("off");
    await expect(canvas.getByRole("alert")).toHaveTextContent("Notifications changed");
    await userEvent.click(all);
    await expect(all).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Approvals", "Questions", "Finished turns", "Failures", "Sound"]) {
      await expect(canvas.getByRole("switch", { name })).toBeChecked();
    }
    const sides = canvas.getByRole("switch", { name: "Include side chats" });
    await expect(sides).not.toBeChecked();
    await userEvent.click(sides);
    await expect(JSON.parse(localStorage.getItem("tuki.notificationOptions")!).sideChats).toBe(
      true,
    );
    await userEvent.click(sides);
    await expect(canvas.getByRole("button", { name: "Status only", pressed: true })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Private", pressed: true })).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "About notification details" }),
    ).toHaveAccessibleDescription(/Names may appear on the lock screen/);
    await userEvent.click(canvas.getByRole("button", { name: "Project name" }));
    await expect(localStorage.getItem(previewKey)).toBe("project");
    await userEvent.click(canvas.getByRole("button", { name: "Project and title" }));
    await expect(localStorage.getItem(previewKey)).toBe("thread");
    await userEvent.click(canvas.getByRole("button", { name: "Private" }));
    await expect(localStorage.getItem(previewKey)).toBe("private");
    await userEvent.tab({ shift: true });
    await expect(canvas.getByRole("button", { name: "About notification details" })).toHaveFocus();
    await userEvent.tab({ shift: true });
    await expect(all).toHaveFocus();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});

export const NotificationsUnavailable = meta.story({
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, {
      tuki: {
        capabilities: localCapabilities,
        notifications: { supported: fn(async () => false) },
        remote: {
          request: fn(async () => {
            throw new Error("Offline");
          }),
        },
      },
    });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  play: async ({ mount, userEvent }) => {
    const browser = await mount(<BrowserAlerts />);
    await expect(browser.getByRole("heading", { name: "Notifications" })).toBeVisible();
    const device = await mount(<DeviceNotifications text />);
    await userEvent.click(device.getByRole("button", { name: "Notifications" }));
    const dialog = within(document.body).getByRole("dialog", { name: "On this device" });
    await expect(within(dialog).getByRole("button", { name: "Status only" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    const canvas = await mount(<Settings page="general" />);
    await expect(window.tuki.notifications!.supported).toHaveBeenCalled();
    await expect(canvas.getByText("Notifications are unavailable here.")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Needs attention" })).toBeDisabled();
  },
});

function SearchStory() {
  const [page, setPage] = useState<Page>("settings");
  return <PreferencesPage page={page} onPage={setPage} onClose={() => {}} />;
}

export const SearchSettings = meta.story({
  render: () => <SearchStory />,
  play: async ({ mount, userEvent }) => {
    const open = fn();
    const links = await mount(
      <OpenSettings.Provider value={open}>
        <SettingsLink page="threads">Choose a model</SettingsLink>
        <SettingsText text="See Settings -> Providers." />
      </OpenSettings.Provider>,
    );
    await userEvent.click(links.getByRole("link", { name: "Choose a model" }));
    await userEvent.click(links.getByRole("link", { name: "Providers & accounts" }));
    await expect(open.mock.calls).toEqual([["threads"], ["providers"]]);
    const shortcuts = await mount(<KeyboardShortcuts navigate={fn()} />);
    const keys = shortcuts.getByRole("searchbox", { name: "Search keyboard shortcuts" });
    await userEvent.type(keys, "ctrl shift e");
    await userEvent.click(shortcuts.getByRole("button", { name: /Change Toggle files/ }));
    await userEvent.keyboard("{Control>}{Shift>}G{/Shift}{/Control}");
    await expect(shortcuts.getByText(/is assigned to Review changes/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(shortcuts.getByRole("button", { name: /Change Toggle files/ })).toHaveFocus();
    const canvas = await mount(<SearchStory />);
    const input = canvas.getByRole("searchbox", { name: "Search settings" });
    await userEvent.type(input, "zzzz");
    await expect(canvas.getByText("No matching settings")).toBeVisible();
    await userEvent.clear(input);
    await userEvent.type(input, "steer");
    await userEvent.click(canvas.getByRole("button", { name: /While the agent works/ }));
    const delivery = within(canvas.getByRole("group", { name: "While the agent works" }));
    const queue = delivery.getByRole("button", { name: "Queue" });
    const steer = delivery.getByRole("button", { name: "Steer" });
    await expect(queue).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(steer);
    await expect(steer).toHaveAttribute("aria-pressed", "true");
    await expect(
      canvas.getByRole("button", { name: "About delivery shortcuts" }),
    ).toHaveAccessibleDescription(/to queue instead/);
    await userEvent.click(queue);
    await expect(
      canvas.getByRole("button", { name: "About delivery shortcuts" }),
    ).toHaveAccessibleDescription(/to steer when available/);
    for (const [query, name] of [
      ["Tuki", "Theme"],
      ["Ctrl + Enter", "Send message"],
      ["Suggest next prompt", "Suggest next prompt"],
      ["Git suggestions", "Suggest commit and pull request text"],
      ["waiting thread badge", "Notifications"],
      // Selecting the same destination again should still transfer focus.
      ["lock screen privacy", "Notifications"],
      ["announcements", "Screen reader"],
      ["paragraphs", "Streaming mode"],
      ["Font size", "Chat font size"],
    ] as const) {
      await userEvent.clear(input);
      await userEvent.type(input, query);
      await userEvent.click(canvas.getByRole("button", { name: new RegExp(name) }));
      await expect(input).toHaveValue("");
      if (query === "Git suggestions")
        await expect(
          canvas.getByLabelText(/^Suggest commit and pull request text/).closest("[data-setting]"),
        ).toHaveFocus();
      if (name === "Screen reader" || name === "Notifications")
        await expect(
          canvas.getByRole("heading", { name: new RegExp(name) }).closest("[data-setting]"),
        ).toHaveFocus();
    }
    await expect(canvas.getByRole("slider")).toBeVisible();
  },
});
export const DeviceDefaults = meta.story({
  beforeEach() {
    // Older profiles have no project metadata. Invalid styles cannot reach the page.
    usePreferences.setState(
      schema.parse({
        theme: "invalid",
        customThemes: { invalid: { appearance: "light", colors: { accent: "url(unsafe)" } } },
        fontSize: 18,
      }),
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: "On this device" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Off" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(canvas.getAllByRole("radio")).toHaveLength(3);
    await expect(canvas.getByRole("radio", { name: "Tuki" })).toBeChecked();
    await expect(document.documentElement).toHaveAttribute("data-theme", "tuki");
    await expect(canvas.getByRole("slider")).toHaveValue("18");
    await expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
  },
});

export const Lab = meta.story({
  args: { page: "lab" },
  play: async ({ canvas, userEvent }) => {
    const lab = canvas.getByRole("region", { name: "Lab" });
    await expect(lab).not.toHaveAccessibleDescription(/agent credits/);
    for (const name of ["Workflows", "Scheduled tasks"]) {
      await expect(
        canvas.getByRole("button", { name: name + " warning" }),
      ).toHaveAccessibleDescription(/edit files and use agent credits unattended/);
    }
    await expect(lab).toHaveAccessibleDescription(/everyone on this server/);
    await expect(lab).toHaveAccessibleDescription(/Resume each task or trigger individually/);
    const workflows = canvas.getByRole("switch", { name: "Workflows" });
    const tasks = canvas.getByRole("switch", { name: "Scheduled tasks" });
    const contexts = canvas.getByRole("switch", { name: "Contexts" });
    const profiler = canvas.getByRole("switch", { name: "Thread profiler" });
    await expect(workflows).toHaveAccessibleDescription(/Finish or cancel active runs/);
    await expect(contexts).toHaveAccessibleDescription(/Saved instructions still apply/);
    await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
    await expect(profiler).not.toBeChecked();
    await userEvent.click(profiler);
    await expect(profiler).toBeChecked();
    await userEvent.click(tasks);
    await expect(tasks).toBeChecked();
    await expect(workflows).not.toBeChecked();
    await expect(contexts).not.toBeChecked();
    workflows.focus();
    await userEvent.keyboard(" ");
    await expect(workflows).toBeChecked();
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Scheduled tasks warning" })).toHaveFocus();
    await userEvent.tab();
    await expect(tasks).toHaveFocus();
    lab.scrollIntoView({ block: "center" });
  },
});

export const ThreadProfiler = meta.story({
  args: { page: "lab" },
  beforeEach() {
    const previous = window.tuki;
    Object.assign(window, {
      tuki: { capabilities: localCapabilities, remote: { request: fn(async () => {}) } },
    });
    return () => {
      Object.assign(window, { tuki: previous });
    };
  },
  play: async ({ canvas, userEvent }) => {
    const profiler = canvas.getByRole("switch", { name: "Thread profiler" });
    await expect(profiler).toHaveAccessibleDescription(/keeps recording timing data/);
    await userEvent.click(profiler);
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: { labThreadProfiler: true },
    });
    // The host acknowledgement alone does not change the shared switch.
    await expect(profiler).not.toBeChecked();
    usePreferences.setState({ labThreadProfiler: true });
    await expect(
      await canvas.findByRole("switch", { name: "Thread profiler", checked: true }),
    ).toBeChecked();
    canvas.getByRole("region", { name: "Lab" }).scrollIntoView({ block: "center" });
  },
});

const atlas = "D:/projects/atlas";
const launch = { projectTitles: { [atlas]: "Launch map" }, projectIcons: { [atlas]: "map" } };

function projectDisplay(state: "new" | "custom" | "pending" | "rejected" | "offline" | "empty") {
  return () => {
    const previous = window.tuki;
    const chats = useChats.getState();
    const request = fn(async () => {
      if (state === "pending") return new Promise<void>(() => {});
      if (state === "rejected") throw new Error("This project is no longer available.");
    });
    Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
    useChats.setState({
      disconnected: state === "offline",
      projectFolders:
        state === "empty"
          ? []
          : [
              {
                id: "paths",
                root: "D:/projects/trails",
                name: "Trails",
                kind: "external",
                primary: true,
              },
              { id: "maps", root: atlas, name: "Atlas", kind: "managed", primary: true },
              {
                id: "maps",
                root: "D:/projects/atlas-notes",
                name: "Atlas",
                kind: "linked",
                primary: false,
              },
              {
                id: null,
                root: "D:/scratch/notes",
                name: "No Project",
                kind: "scratch",
                primary: false,
              },
            ],
    });
    if (state === "custom") usePreferences.setState(launch);
    if (state === "offline") usePreferences.setState({ projectIcons: { [atlas]: "ME" } });
    return () => {
      useChats.setState(chats, true);
      Object.assign(window, { tuki: previous });
    };
  };
}

export const ProjectDisplaySaved = meta.story({
  args: { page: "projects" },
  beforeEach() {
    const restore = projectDisplay("new")();
    useChats.setState({
      selected: "elsewhere",
      threads: {
        elsewhere: {
          id: "elsewhere",
          workspace: atlas,
          provider: "codex",
          title: "Other",
          draft: "",
          updated: 0,
        },
      },
    });
    const root = "\\\\?\\UNC\\wsl.localhost\\Example\\home\\demo\\garden";
    useChats.setState({
      projectFolders: useChats
        .getState()
        .projectFolders?.map((p) => (p.id === "paths" ? { ...p, root } : p)),
    });
    usePreferences.setState({ projectTitles: { [root]: "Garden plan" } });
    return restore;
  },
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);

    await expect(form.getAllByRole("group")).toHaveLength(2);
    await expect(form.getByRole("button", { name: "Garden plan" })).toHaveAttribute(
      "title",
      "\\\\wsl.localhost\\Example\\home\\demo\\garden",
    );
    await userEvent.click(form.getByRole("button", { name: "Atlas" }));
    await userEvent.clear(form.getByLabelText("Display name"));
    await userEvent.type(form.getByLabelText("Display name"), "Atlas beta");
    await expect(form.getByLabelText("Display name")).toHaveValue("Atlas beta");
    await userEvent.clear(form.getByLabelText("Display name"));
    await userEvent.type(form.getByLabelText("Display name"), "Launch map");
    await userEvent.click(form.getByRole("button", { name: "Icon and color for Atlas" }));
    const ui = within(document.body);
    await userEvent.click(await ui.findByRole("radio", { name: "Teal" }));
    await userEvent.type(ui.getByRole("combobox", { name: "Search icons" }), "rocket");
    await userEvent.click(await ui.findByRole("gridcell", { name: "Rocket" }));
    await userEvent.click(ui.getByRole("button", { name: "Done" }));
    await userEvent.click(form.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: "Launch map",
      appearance: { icon: "rocket", color: "teal" },
    });
    usePreferences.setState({
      projectTitles: launch.projectTitles,
      projectAppearances: {
        [atlas]: { suggestedIcon: "folder", suggestedColor: "blue", icon: "rocket", color: "teal" },
        [useChats.getState().projectFolders![0]!.root]: {
          suggestedIcon: "mountain",
          suggestedColor: "orange",
        },
      },
    });
    await expect(await form.findByRole("button", { name: "Launch map" })).toBeVisible();
    region.scrollIntoView({ block: "center" });
  },
});
export const ProjectDisplayCleared = meta.story({
  args: { page: "projects" },
  beforeEach: projectDisplay("custom"),
  play: async ({ canvas, userEvent }) => {
    const form = within(canvas.getByRole("region", { name: "Projects" }));
    await userEvent.click(form.getByRole("button", { name: "Launch map" }));
    await userEvent.clear(form.getByLabelText("Display name"));
    await userEvent.click(
      form.getByRole("button", { name: "Icon and color for Launch map · map" }),
    );
    const ui = within(document.body);
    // A legacy text marker and a catalog icon can have the exact same spelling.
    await userEvent.type(await ui.findByRole("combobox", { name: "Search icons" }), "map");
    await userEvent.click(await ui.findByRole("gridcell", { name: "Map" }));
    await expect(form.getByRole("button", { name: "Icon and color for Launch map" })).toBeVisible();
    await userEvent.click(await ui.findByRole("button", { name: "Use automatic icon" }));
    await userEvent.click(ui.getByRole("button", { name: "Done" }));
    await userEvent.click(form.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: null,
      appearance: { icon: null },
    });
    usePreferences.setState({ projectTitles: {}, projectIcons: {} });
    await expect(await form.findByRole("button", { name: "Atlas" })).toBeVisible();
  },
});
export const ProjectDisplayPending = meta.story({
  args: { page: "projects" },
  beforeEach: projectDisplay("pending"),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Trails" }));
    await userEvent.clear(canvas.getByLabelText("Display name"));
    await userEvent.type(canvas.getByLabelText("Display name"), "Rail map");
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "paths",
      title: "Rail map",
    });
    await expect(canvas.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(canvas.getByLabelText("Display name")).toBeDisabled();
  },
});
export const ProjectDisplayRejected = meta.story({
  tags: ["phone"],
  beforeEach: projectDisplay("rejected"),
  render: () => <ProjectSettings />,
  play: async ({ canvas, userEvent }) => {
    const rename = async () => {
      await userEvent.click(canvas.getByRole("button", { name: "Atlas" }));
      const field = canvas.getByLabelText("Display name");
      await userEvent.clear(field);
      return field;
    };
    await userEvent.type(await rename(), "Temporary");
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
    const name = await rename();
    await userEvent.type(name, "Field maps");
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "setProjectDisplay",
      projectId: "maps",
      title: "Field maps",
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "This project is no longer available.",
    );
    await expect(name).toHaveValue("Field maps");
    await expect(canvas.getByRole("button", { name: "Save changes" })).toBeEnabled();
  },
});

export const ProjectDisplayOffline = meta.story({
  args: { page: "projects" },
  beforeEach: projectDisplay("offline"),
  play: async ({ canvas, userEvent }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    const form = within(region);
    await expect(form.getByText("ME")).toBeVisible();
    await expect(form.getByRole("button", { name: "Icon and color for Atlas · ME" })).toBeVisible();
    await userEvent.click(form.getByRole("button", { name: "Atlas" }));
    await userEvent.type(form.getByRole("textbox", { name: "Display name" }), "Local edit");
    await expect(form.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(form.getByRole("button", { name: "Cancel" })).toBeEnabled();
    await expect(window.tuki.remote.request).not.toHaveBeenCalled();
    region.scrollIntoView({ block: "center" });
  },
});

export const ProjectDisplayEmpty = meta.story({
  args: { page: "projects" },
  beforeEach: projectDisplay("empty"),
  play: async ({ canvas }) => {
    const region = canvas.getByRole("region", { name: "Projects" });
    await expect(
      within(region).getByText("Open a project to customize its name and icon."),
    ).toBeVisible();
    await expect(within(region).queryByRole("combobox")).toBeNull();
    region.scrollIntoView({ block: "center" });
  },
});

export const SavedPalette = meta.story({
  beforeEach() {
    usePreferences.setState(
      schema.parse({
        theme: "lagoon",
        customThemes: {
          lagoon: {
            appearance: "light",
            colors: { accent: "#067787", background: "#f3fcfe", foreground: "#033746" },
          },
        },
        projectTitles: { "D:/projects/atlas": "Map editor" },
        projectIcons: { "D:/projects/atlas": "ME" },
      }),
    );
  },
  play: async ({ canvas, userEvent }) => {
    const root = document.documentElement;
    const saved = canvas.getByRole("radio", { name: "lagoon" });
    await expect(saved).toBeChecked();
    await expect(root).toHaveAttribute("data-appearance", "light");
    await expect(root.style.getPropertyValue("--accent")).toBe("#067787");

    await userEvent.click(canvas.getByRole("radio", { name: "Tuki" }));
    await expect(root).toHaveAttribute("data-theme", "tuki");
    await expect(root.style.getPropertyValue("--accent")).toBe("");
    await expect(root).not.toHaveAttribute("data-appearance");
    const { update } = usePreferences.getState();
    usePreferences.setState({
      update: (_, reject) => reject?.(new Error("Increase contrast for accent on background.")),
    });
    await userEvent.click(saved);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("accent on background");
    await expect(saved).not.toBeChecked();
    usePreferences.setState({ update });
    await userEvent.click(saved);
    await expect(root.style.getPropertyValue("--bg")).toBe("#f3fcfe");
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
});
export const UnavailableDefault = meta.story({
  args: { page: "threads" },
  beforeEach() {
    const agents = useAgents.getState();
    setInstalled(localHost, [], ["codex"]);
    usePreferences.setState({ provider: "claude" });
    return () => useAgents.setState(agents, true);
  },
  play: async ({ mount, userEvent, args }) => {
    const choices = await mount(
      <ThreadOptions scope={atlas} parent={atlas} agent="codex" options={[]} />,
    );
    await expect(choices.getByRole("combobox", { name: "Effort" })).toBeDisabled();
    await expect(choices.getByRole("combobox", { name: "Approval mode" })).toBeDisabled();
    const checkout = choices.getByRole("combobox", { name: "Checkout" });
    await expect(checkout).toHaveValue("");
    await expect(checkout).toHaveAccessibleDescription("Tuki default");
    usePreferences.setState({
      threadDefaults: {
        "": { approvals: { provider: "codex", value: "plan" } },
        [atlas]: { approvals: { provider: "claude", value: "default" } },
      },
    });
    const folder = await mount(
      <ThreadOptions scope="D:/projects/atlas-notes" parent={atlas} agent="codex" options={[]} />,
    );
    const approval = folder.getByRole("combobox", { name: "Approval mode" });
    await expect(approval).toHaveAccessibleDescription("Inherited from server");
    await expect(approval).toHaveDisplayValue(/Inherit.*plan/);
    const project = await mount(
      <ThreadOptions scope={atlas} parent={atlas} agent="codex" options={[]} />,
    );
    await expect(
      project.getByRole("combobox", { name: "Approval mode" }),
    ).toHaveAccessibleDescription(/Saved for another account.*Inherited mode.*Plan/);
    usePreferences.setState({ threadDefaults: {} });
    const inherit = fn();
    await mount(
      <Popover.Root defaultOpen>
        <ModelMenuContent aria-label="Project model">
          <ModelMenu
            providers={[]}
            project={atlas}
            provider="claude"
            inherit={{ label: "Codex", onSelect: inherit }}
            onSelect={fn()}
            onProvider={fn()}
            onClose={fn()}
          />
        </ModelMenuContent>
      </Popover.Root>,
    );
    const menu = within(
      await within(document.body).findByRole("dialog", { name: "Project model" }),
    );
    await userEvent.click(menu.getByRole("option", { name: /Inherit.*Codex/ }));
    await expect(inherit).toHaveBeenCalledOnce();
    const canvas = await mount(<Settings {...args} />);
    const control = canvas.getByLabelText(/Default model/);
    await expect(control).toHaveTextContent("Claude Code · Agent default (unavailable)");
    await userEvent.click(control);
    const popup = within(document.body);
    await expect(popup.queryByRole("option", { name: /Claude Code/ })).toBeNull();
    await userEvent.click(await popup.findByRole("option", { name: "Codex" }));
    await expect(usePreferences.getState().provider).toBe("codex");
    await expect(control).toHaveTextContent("Codex · Agent default");
  },
});

export const ProjectOverride = meta.story({
  beforeEach() {
    const restore = projectDisplay("new")();
    const previews = useModelPreviews.getState();
    useModelPreviews.setState({
      catalog: {
        codex: {
          revision: null,
          options: [
            {
              id: "model",
              name: "Model",
              boolean: false,
              value: "standard",
              choices: [
                { id: "standard", name: "Standard" },
                { id: "mini", name: "Mini" },
              ],
            },
          ],
        },
      },
    });
    return () => {
      useModelPreviews.setState(previews, true);
      restore();
    };
  },
  render: function Threads() {
    const [page, setPage] = useState<Page>("threads");
    return <PreferencesPage page={page} onPage={setPage} onClose={() => {}} />;
  },
  play: async ({ canvas, userEvent }) => {
    const idle = canvas.getByRole("checkbox", { name: /Settle idle threads/ });
    const pulls = canvas.getByRole("checkbox", { name: /Settle after a pull request/ });
    await expect(idle).not.toBeChecked();
    await expect(pulls).not.toBeChecked();
    const apply = async (changes: { settleIdleDays: number } | { settleClosedPulls: boolean }) => {
      await expect(window.tuki.remote.request).toHaveBeenLastCalledWith({
        type: "preferences",
        changes,
      });
      usePreferences.setState(changes);
    };
    await userEvent.click(idle);
    await expect(idle).not.toBeChecked();
    await apply({ settleIdleDays: 14 });
    const days = await canvas.findByLabelText("Days without activity");
    await expect(days).toHaveValue(14);
    await userEvent.clear(days);
    await userEvent.type(days, "21{Enter}");
    await apply({ settleIdleDays: 21 });
    await expect(await canvas.findByDisplayValue("21")).toBeVisible();
    await userEvent.click(idle);
    await apply({ settleIdleDays: 0 });
    await waitFor(() => expect(canvas.queryByLabelText("Days without activity")).toBeNull());
    await userEvent.click(pulls);
    await apply({ settleClosedPulls: true });
    await waitFor(() => expect(pulls).toBeChecked());
    await expect(idle).not.toBeChecked();
    await userEvent.click(pulls);
    await apply({ settleClosedPulls: false });
    await expect(canvas.queryByLabelText("Workspace tools for new threads")).toBeNull();
    await userEvent.selectOptions(canvas.getByLabelText("Apply to"), atlas);
    const model = canvas.getByLabelText("Default model");
    await userEvent.click(model);
    const picker = within(
      await within(document.body).findByRole("dialog", { name: "Default model" }),
    );
    await userEvent.click(picker.getByRole("button", { name: "Codex" }));
    await userEvent.type(picker.getByPlaceholderText("Search models"), "mini");
    await expect(picker.queryByRole("option", { name: /Standard/ })).toBeNull();
    await expect(picker.queryByRole("group", { name: "Effort" })).toBeNull();
    await userEvent.click(picker.getByRole("option", { name: /Mini.*Codex/ }));
    await expect(window.tuki.remote.request).toHaveBeenCalledWith({
      type: "setProjectProvider",
      root: atlas,
      provider: "codex",
      model: "mini",
    });
    usePreferences.setState({
      overrides: { [atlas]: "codex" },
      modelOverrides: { [atlas]: "mini" },
    });
    await waitFor(() => expect(model).toHaveTextContent("Mini · Codex"));
    await expect(model).toHaveAccessibleDescription("This project");
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Checkout" }), "worktree");
    await expect(window.tuki.remote.request).toHaveBeenCalledWith({
      type: "setThreadDefaults",
      root: atlas,
      expected: {},
      defaults: { checkout: "worktree" },
    });
    await userEvent.selectOptions(canvas.getByLabelText("Apply to"), "D:/projects/atlas-notes");
    await expect(model).toHaveTextContent("Inherit Mini · Codex");
    await expect(model).toHaveAccessibleDescription("Inherited from project");
    await userEvent.selectOptions(canvas.getByLabelText("Apply to"), atlas);
    await userEvent.tab();
  },
});

export const NoAgents = meta.story({
  args: { page: "threads" },
  beforeEach() {
    const previous = useAgents.getState();
    setInstalled(localHost, [], []);
    return () => useAgents.setState(previous, true);
  },
  play: async ({ mount, args }) => {
    const defaults = await mount(
      <>
        <DefaultModel />
        <AccountAccessDefaults />
        <AgentAccess />
      </>,
    );
    await expect(defaults.getByText(/Connect a thread and choose Access/)).toBeVisible();
    await expect(defaults.queryByRole("button", { name: "Set as default" })).toBeNull();
    await expect(defaults.getByLabelText("Default model")).toBeDisabled();
    await expect(defaults.getByLabelText("Workspace tools for new threads")).toBeEnabled();
    await expect(defaults.getByLabelText("Browser control for new threads")).toBeEnabled();
    const canvas = await mount(<Settings {...args} />);
    await expect(canvas.getByRole("heading", { name: "Recovery" })).toBeVisible();
    const provider = canvas.getByLabelText(/Default model/);
    await expect(provider).toBeDisabled();
    await expect(provider).toHaveTextContent("No agents enabled");
    provider.scrollIntoView({ block: "center" });
  },
});

function rejectChange() {
  const previous = window.tuki;
  const request = fn(async () => {
    throw new Error("Finish active runs before changing these settings.");
  });
  Object.assign(window, { tuki: { capabilities: localCapabilities, remote: { request } } });
  usePreferences.setState({ labWorkflows: true });
  return () => {
    Object.assign(window, { tuki: previous });
  };
}

export const LabChangeRejected = meta.story({
  args: { page: "lab" },
  beforeEach: rejectChange,
  play: async ({ canvas, userEvent }) => {
    const workflows = canvas.getByRole("switch", { name: "Workflows" });
    await userEvent.click(workflows);
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "preferences",
      changes: { labWorkflows: false },
    });
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Finish active runs");
    await expect(workflows).toBeChecked();
    workflows.scrollIntoView({ block: "center" });
  },
});

export const ResetConfirmation = meta.story({
  args: { page: "backups" },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await expect(
      canvas.getByText(/Reset shared settings and project model overrides/),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
    const reset = canvas.getByRole("button", { name: "Reset settings" });
    await expect(reset).toBeEnabled();
    reset.scrollIntoView({ block: "center" });
  },
});

export const ResetRejected = meta.story({
  args: { page: "backups" },
  beforeEach: rejectChange,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Restore defaults" }));
    await userEvent.click(canvas.getByRole("button", { name: "Reset settings" }));
    await expect(window.tuki.remote.request).toHaveBeenCalledExactlyOnceWith({
      type: "resetPreferences",
    });
    const error = await canvas.findByRole("alert");
    await expect(error).toHaveTextContent("Finish active runs");
    await expect(usePreferences.getState().labWorkflows).toBe(true);
    await expect(canvas.getByRole("button", { name: "Restore defaults" })).toBeEnabled();
    error.scrollIntoView({ block: "center" });
  },
});

const backups: NonNullable<Platform["backups"]> = {
  daily: async (enabled = false) => ({ enabled, directory: "Local copies" }),
  export: async () => "saved.tuki",
  review: async () => ({
    id: "reviewed",
    name: "saved.tuki",
    created: 1800000000000,
    threads: 4,
    projects: ["D:/projects/atlas"],
    entries: 16,
    queued: 2,
    schedules: 1,
  }),
  restore: async (id) => {
    if (id !== "reviewed") throw new Error("Wrong review");
    return "Restored copy";
  },
  restored: async () => undefined,
  open: async (profile) => {
    if (profile !== "Restored copy") throw new Error("Wrong profile");
  },
};

export const BackupConfirmation = meta.story({
  render: () => <Backups api={backups} />,
  play: async ({ canvas, userEvent }) => {
    const review = canvas.getByRole("button", { name: "Review backup" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await expect(await canvas.findByText("saved.tuki")).toBeVisible();
    await expect(canvas.getByText(/Queues and schedules stay paused/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Restore to new profile" })).toBeEnabled();
    await expect(canvas.getByRole("button", { name: "Cancel" })).toBeEnabled();
  },
});

export const BackupPending = meta.story({
  render: () => <Backups api={{ ...backups, export: () => new Promise(() => {}) }} />,
  play: async ({ canvas, userEvent }) => {
    const save = canvas.getByRole("button", { name: "Export backup" });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await expect(await canvas.findByRole("status")).toHaveTextContent("Saving backup");
    await expect(save).toBeDisabled();
    await expect(canvas.getByRole("button", { name: "Review backup" })).toBeDisabled();
    await expect(canvas.getByRole("checkbox", { name: /Daily local backup/ })).toBeDisabled();
  },
});

export const BackupFailed = meta.story({
  render: () => (
    <Backups
      api={{
        ...backups,
        onDailyError: () => () => {},
        daily: async () => {
          throw new Error("Unable to reach the backup service.");
        },
        review: async () => {
          throw new Error("This backup is incomplete.");
        },
      }}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Could not check daily backups.",
    );
    const review = canvas.getByRole("button", { name: "Review backup" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This backup is incomplete.");
    await expect(review).toBeEnabled();
    await expect(canvas.queryByRole("button", { name: "Restore to new profile" })).toBeNull();
  },
});

export const BackupReview = meta.story({
  beforeEach() {
    useChats.setState({
      backupWarning: { kind: "backup", reason: "review", message: "Daily backup failed." },
    });
    return () => reportBackupWarning(localHost);
  },
  render: function BackupReview() {
    const warning = useChats((s) => s.backupWarning);
    return warning ? <WarningDetail warning={warning} /> : <Backups api={backups} />;
  },
  play: async ({ canvas, userEvent }) => {
    const button = (name: string) => canvas.getByRole("button", { name });
    await userEvent.click(button("Dismiss from chat"));
    await expect(useChats.getState().backupWarning?.acknowledged).toBe(true);
    await expect(canvas.queryByRole("button", { name: "Dismiss from chat" })).toBeNull();
    await expect(canvas.getByRole("alert")).toHaveTextContent("Daily backup failed.");
    await expect(canvas.getByText(/Keep the existing copy/)).toBeVisible();
    reportBackupWarning(localHost);
    const daily = await canvas.findByRole("checkbox", { name: /Daily local backup/ });
    await waitFor(() => expect(daily).toBeEnabled());
    await expect(daily).not.toBeChecked();
    await userEvent.click(daily);
    await waitFor(() => expect(daily).toBeChecked());
    await userEvent.click(button("Export backup"));
    await expect(await canvas.findByText("Backup saved to saved.tuki")).toBeVisible();
    await userEvent.click(button("Review backup"));
    for (const count of ["4 threads", "16 entries", "2 queued", "1 scheduled"]) {
      await expect(await canvas.findByText(count)).toBeVisible();
    }
    await userEvent.click(canvas.getByText("Project paths (1)"));
    await expect(canvas.getByText("D:/projects/atlas")).toBeVisible();
    await userEvent.click(button("Cancel"));
    await expect(canvas.queryByText("Restore to new profile")).toBeNull();
    await expect(canvas.queryByText("Open restored profile")).toBeNull();
    await userEvent.click(button("Review backup"));
    await userEvent.click(await canvas.findByRole("button", { name: "Restore to new profile" }));
    await expect(await canvas.findByText("Restored copy")).toBeVisible();
    await userEvent.click(button("Open restored profile"));
    await expect(await canvas.findByText(/Started a separate Tuki window/)).toBeVisible();
  },
});
