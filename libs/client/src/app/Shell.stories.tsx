import { Command } from "cmdk";
import { useState } from "react";
import { expect, fn, within, waitFor } from "storybook/test";
import preview, { checked } from "../../.storybook/preview";
import type { Thread } from "../model/model";
import { localCapabilities } from "../platform/platform";
import { useChats } from "../chat/store";
import { FilePicker } from "../FilePicker";
import { FolderDialog } from "../projects/FolderDialog";
import { ProjectDialog } from "../projects/ProjectDialog";
import { Breadcrumbs } from "./Navigation";
import { ThreadAccount } from "../agents/ThreadAccount";
import { Palette } from "./Palette";
import { AgentChanges } from "./AgentChanges";
import { usePreferences } from "../preferences/store";
import { MarkAllRead } from "./AttentionList";
import { MessageSearch } from "./MessageSearch";
import { Sidebar } from "./Sidebar";
import { DisclosureBody } from "./DisclosureBody";
import { SideChatGroup } from "./SideChatGroup";
import { patchHosts } from "../model/linkedHosts";
import { sampleHosts } from "../../.storybook/hosts";
import { HostSwitcher } from "../host/HostSwitcher";
import { LinkedProjects, LocalHostLabel } from "../host/LinkedProjects";

const thread: Thread = {
  id: "map",
  title: "Check crossings",
  provider: "codex",
  workspace: "D:/projects/trails",
  updated: Date.now(),
  draft: "",
};
const request = fn(async (_command: unknown): Promise<unknown> => undefined);
const query = fn(async () => ({ type: "paths", paths: ["map.txt"] }));
const close = fn();
const choose = fn();
const meta = preview.meta({
  title: "Workspace/Navigation",
  component: Sidebar,
  args: { onOpenProject: fn(), onPage: fn(), onSearch: fn(), onEdit: fn(), onOpenBeside: fn() },
  beforeEach() {
    const previous = window.tuki;
    const state = useChats.getState();
    request.mockReset();
    query.mockReset();
    close.mockClear();
    choose.mockClear();
    Object.assign(window, {
      tuki: { capabilities: localCapabilities, remote: { request }, workspace: { query } },
    });
    useChats.setState({
      projects: [thread.workspace],
      selected: thread.id,
      threads: { map: thread },
    });
    return () => {
      useChats.setState(state, true);
      Object.assign(window, { tuki: previous });
    };
  },
  decorators: [
    (Story) => (
      <div style={{ width: 300, height: "100vh" }}>
        <Story />
      </div>
    ),
  ],
});

function ProjectWithSideChat() {
  const [open, setOpen] = useState(true);
  const [current, setCurrent] = useState<string>();
  return (
    <>
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        Trails
      </button>
      <button onClick={() => setCurrent("tide")}>Open Tide times</button>
      <DisclosureBody open={open}>
        <SideChatGroup title={thread.title} count={1} parent={thread.title} current={current}>
          <button onClick={() => setCurrent("tide")} aria-current={current === "tide"}>
            Tide times
          </button>
        </SideChatGroup>
      </DisclosureBody>
    </>
  );
}

const openSideChat = fn();
export const NestedSideChats = meta.story({
  args: { onSideChat: openSideChat, activeSide: "tide" },
  beforeEach() {
    openSideChat.mockClear();
    const child = { ...thread, parentId: thread.id };
    useChats.setState({
      threads: {
        map: thread,
        tide: { ...child, id: "tide", sideChat: true, title: "Tide times" },
        lunch: { ...child, id: "lunch", sideChat: true, title: "Lunch stops", unread: true },
        work: { ...child, id: "work", title: "Check trail closures" },
      },
    });
  },
  play: async ({ args, mount, userEvent }) => {
    const project = await mount(<ProjectWithSideChat />);
    const folder = project.getByRole("button", { name: "Trails" });
    await userEvent.click(folder);
    await waitFor(() => expect(project.queryByText(thread.title)).toBeNull());
    await userEvent.click(folder);
    const group = project.getByRole("button", { name: "Side chats for Check crossings (1)" });
    await userEvent.click(group);
    await expect(group).toHaveTextContent("1");
    await waitFor(() => expect(project.queryByText("Tide times")).toBeNull());
    await userEvent.click(project.getByRole("button", { name: "Open Tide times" }));
    await expect(group).toHaveAttribute("aria-expanded", "true");
    await expect(project.getByRole("button", { name: "Tide times", current: true })).toBeVisible();

    const canvas = await mount(<Sidebar {...args} />);
    const prior = useChats.getState().threads;
    const run = { ...thread, id: "run", title: "Forecast", scheduleId: "weather" };
    const child = { ...thread, id: "wind", sideChat: true, parentId: run.id, title: "Wind" };
    useChats.setState({ threads: { ...prior, run, wind: { ...child, waiting: true } } });
    const history = await canvas.findByRole("button", { name: /Forecast.*Needs attention/ });
    await expect(history).toHaveAttribute("aria-expanded", "false");
    useChats.setState({ threads: { ...prior, run, wind: { ...child, turnFailed: true } } });
    await waitFor(() => expect(history).toHaveTextContent("Turn failed"));
    useChats.setState({ threads: prior });
    const toggle = canvas.getByRole("button", { name: "Side chats for Check crossings (2)" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    await waitFor(() => expect(canvas.queryByText("Tide times")).toBeNull());
    await expect(canvas.getByText("Check trail closures")).toBeVisible();
    await userEvent.click(toggle);
    await userEvent.click(await canvas.findByText("Lunch stops"));
    await expect(openSideChat).toHaveBeenCalledExactlyOnceWith("map", "lunch");
  },
});

export const LinkedComputers = meta.story({
  beforeEach() {
    useChats.setState({ hosts: sampleHosts(thread.id, thread.workspace) });
  },
  play: async ({ canvas, userEvent }) => {
    const studio = canvas.getByRole("region", { name: "Studio · View only" });
    const cabin = canvas.getByRole("region", { name: "Cabin · View only" });
    const chats = within(studio).getByRole("group", {
      name: "Side chats for Survey the east trail",
    });
    await expect(chats).toHaveTextContent("Detour options");
    await expect(within(chats).queryByRole("button")).toBeNull();
    const prior = useChats.getState().hosts;
    const studioHost = prior!.linked.get("studio")!;
    const remote = studioHost.threads;
    const hosts = patchHosts(prior, {
      name: prior!.name,
      linked: {
        studio: {
          ...studioHost,
          threads: {
            [thread.id]: { ...remote.get(thread.id)!, waiting: false, busy: false },
            detour: { ...remote.get("detour")!, waiting: true },
          },
        },
      },
    });
    useChats.setState({ hosts });
    await waitFor(() => expect(chats).toHaveTextContent("Needs attention"));
    await userEvent.click(within(studio).getByText("Trails"));
    await expect(studio.querySelector("summary")).toHaveAccessibleDescription("1 need attention");
    await expect(within(studio).getByText("1")).toBeVisible();
    await userEvent.click(within(studio).getByText("Trails"));
    const sleeping = patchHosts(prior, {
      name: prior!.name,
      linked: {
        studio: {
          ...studioHost,
          projects: studioHost.projects.map((p) => ({ ...p, snoozed: true })),
          threads: { [thread.id]: { ...remote.get(thread.id)!, waiting: false, busy: false } },
        },
      },
    });
    useChats.setState({ hosts: sleeping });
    const reveal = await within(studio).findByRole("button", { name: "Show snoozed projects" });
    await expect(studio).not.toHaveTextContent("No shared projects or threads");
    await expect(studio).not.toHaveTextContent("Survey the east trail");
    await userEvent.click(reveal);
    await expect(within(studio).getByText("Survey the east trail")).toBeVisible();
    await expect(within(studio).getByText("Survey the east trail").closest("button")).toBeNull();
    await userEvent.click(reveal);
    useChats.setState({ hosts: prior });
    await waitFor(() => expect(studio).toHaveTextContent("Needs attention"));
    await expect(studio.querySelector("time")).toHaveTextContent("5m");
    await expect(cabin).toHaveTextContent("Offline");
    await expect(cabin).not.toHaveTextContent("Needs attention");
    await userEvent.click(within(studio).getByText("Survey the east trail"));
    await expect(request).not.toHaveBeenCalled();
    await expect(canvas.getByText("Check crossings")).toBeVisible();
    await userEvent.click(within(cabin).getByText("Trails"));
    await expect(within(cabin).getByText("Winter route")).not.toBeVisible();
    await expect(within(studio).getByText("Survey the east trail")).toBeVisible();
  },
});

export const NoLinkedComputers = meta.story({
  render: () => (
    <nav aria-label="Projects">
      <LocalHostLabel />
      <span>Trails</span>
      <LinkedProjects />
    </nav>
  ),
  beforeEach() {
    useChats.setState({ hosts: undefined });
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Trails")).toBeVisible();
    await expect(canvas.queryByText("Current host")).toBeNull();
    await expect(canvas.queryByRole("region")).toBeNull();
  },
});

export const DeepThreadPath = meta.story({
  beforeEach() {
    useChats.setState({
      threads: {
        map: thread,
        survey: { ...thread, id: "survey", parentId: "map", title: "Survey" },
        bridge: { ...thread, id: "bridge", parentId: "survey", title: "Bridge" },
        plan: { ...thread, id: "plan", parentId: "bridge", title: "Plan" },
      },
    });
  },
  render: () => (
    <header className="topbar" style={{ width: 720 }}>
      <Breadcrumbs
        project="Trails"
        thread={{ ...thread, id: "route", title: "Route", parentId: "plan" }}
      />
      <ThreadAccount provider={thread.provider} />
    </header>
  ),
  play: async ({ canvas, userEvent }) => {
    const path = within(canvas.getByRole("navigation", { name: "Thread path" }));
    await expect(canvas.queryByRole("group", { name: "Thread account" })).toBeNull();
    await expect(path.getByRole("button", { name: "Open parent thread, Plan" })).toBeVisible();
    await expect(path.queryByText(thread.title)).toBeNull();
    await userEvent.click(path.getByRole("button", { name: "Earlier threads" }));
    await expect(
      await within(document.body).findByRole("menuitem", { name: thread.title }),
    ).toBeVisible();
  },
});

export const ThreadAttention = meta.story({
  beforeEach() {
    useChats.setState({
      threads: {
        map: { ...thread, unread: true },
        failed: {
          ...thread,
          id: "failed",
          title: "Inspect the bridge",
          agentFailure: { kind: "other", text: "Try again." },
        },
        bridge: { ...thread, id: "bridge", title: "Review the crossing", waiting: true },
        coast: {
          ...thread,
          id: "coast",
          title: "Approve route updates",

          sideChat: true,
          waiting: true,
        },
        old: { ...thread, id: "old", title: "Old routes", archived: true, waiting: true },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    const list = within(canvas.getByRole("navigation", { name: "Projects" }));
    await expect(
      list.getByRole("button", { name: /Turn failed Inspect the bridge/ }),
    ).toBeVisible();
    await expect(list.getByText(thread.title)).toBeVisible();
    const side = list.getByRole("button", {
      name: /Needs attention Side chat · Approve route updates/,
    });
    await expect(side).toBeVisible();
    await userEvent.click(side);
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "thread",
      threadId: "coast",
      action: { type: "selectThread" },
      handoffPosition: undefined,
    });
  },
});

export const WhiteboardRequest = meta.story({
  beforeEach() {
    request.mockImplementation(async () => undefined);
    useChats.setState({
      threads: { map: thread },
      pendingBoards: [
        { id: "ask", threadId: "map", title: thread.title, host: "Orchard", requested: 1 },
      ],
    });
  },
  play: async ({ canvas: list }) => {
    const row = list.getByRole("button", { name: /Whiteboard request/ });
    await expect(row).toHaveTextContent("Check crossings");
    await expect(row).toHaveTextContent("Whiteboard request · Orchard");
    // Answering it elsewhere takes the row away.
    useChats.setState({ pendingBoards: [] });
    await waitFor(() =>
      expect(list.queryByRole("button", { name: /Whiteboard request/ })).toBeNull(),
    );
    useChats.setState({
      pendingBoards: [
        { id: "next", threadId: "map", title: thread.title, host: "Studio", requested: 2 },
      ],
    });
    await expect(await list.findByRole("button", { name: /Studio/ })).toBeVisible();
  },
});

export const BulkRead = meta.story({
  render: () => <MarkAllRead />,
  play: async ({ canvas, userEvent }) => {
    useChats.setState({
      threads: {
        map: { ...thread, unread: true, unreadRevision: "12" },
        past: { ...thread, id: "past", archived: true, unread: true, unreadRevision: "9" },
      },
      disconnected: true,
    });
    const mark = await canvas.findByRole("button", { name: "Mark all as read" });
    await expect(mark).toBeDisabled();
    useChats.setState({ disconnected: false });
    await waitFor(() => expect(mark).toBeEnabled());
    await userEvent.click(mark);
    await expect(request).toHaveBeenCalledWith({ type: "markAllRead", revisions: { map: "12" } });
    useChats.setState({ threads: { map: thread } });
    await waitFor(() => expect(canvas.queryByRole("button")).toBeNull());
    useChats.setState({ threads: { map: { ...thread, unread: true } } });
    await expect(await canvas.findByRole("button", { name: "Mark all as read" })).toBeEnabled();
  },
});

export const EmptyArchive = meta.story({
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.queryByRole("button", { name: "Settled" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Archived" }));
    await expect(canvas.getByRole("navigation", { name: "Archived" })).toHaveTextContent(
      "No archived threads",
    );
    await expect(canvas.getByRole("navigation", { name: "Projects" })).toHaveTextContent(
      thread.title,
    );
  },
});

export const ApprovalActions = meta.story({
  beforeEach() {
    useChats.setState({
      threads: {
        map: thread,
        bridge: {
          ...thread,
          id: "bridge",
          title: "Survey bridge",
          busy: true,
          waiting: true,
          organization: { type: "snoozed", until: Date.now() + 3600000 },
        },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    const projects = canvas.getByRole("navigation", { name: "Projects" });
    await expect(projects).toHaveTextContent("Survey bridge");
    await expect(canvas.queryByRole("button", { name: "Snoozed" })).toBeNull();
    canvas.getByRole("button", { name: /^Needs attention Survey bridge/ }).focus();
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Survey bridge" }));
    const menu = within(await within(document.body).findByRole("menu"));
    for (const name of ["Settle", "Snooze…", "Archive", "Delete"]) {
      await expect(menu.getByRole("menuitem", { name })).toHaveAttribute("aria-disabled", "true");
    }
    await expect(menu.getByRole("menuitem", { name: "Open in right panel" })).not.toHaveAttribute(
      "aria-disabled",
    );
    await expect(request).not.toHaveBeenCalled();
  },
});

export const SnoozedAndSettled = meta.story({
  beforeEach() {
    const previous = usePreferences.getState().projectIcons;
    const atlas = "D:/projects/atlas";
    const checkout = "D:/trees/shore";
    usePreferences.setState({ projectIcons: { [thread.workspace]: "🌱", [atlas]: "AT" } });
    useChats.setState({
      projectFolders: [
        { id: "trails", root: thread.workspace, name: "Trails", kind: "external", primary: true },
        { id: "atlas", root: atlas, name: "Atlas", kind: "external", primary: true },
        { id: "atlas", root: checkout, name: "Atlas", kind: "worktree", primary: false },
        { id: null, root: "D:/scratch", name: "No Project", kind: "scratch", primary: false },
      ],
      threads: {
        map: thread,
        shore: {
          ...thread,
          id: "shore",
          workspace: checkout,
          title: "Update shoreline",
          parentId: "guide",
          organization: { type: "settled" },
          updated: thread.updated - 60000,
        },
        notes: {
          ...thread,
          id: "notes",
          workspace: "D:/scratch",
          title: "Release notes",
          organization: { type: "settled" },
          updated: thread.updated - 120000,
        },
        bridge: {
          ...thread,
          id: "bridge",
          title: "Survey bridge",
          organizationRevision: "1",
          organization: { type: "snoozed", until: Date.now() + 3600000 },
        },
        guide: {
          ...thread,
          id: "guide",
          title: "Route guide",
          organizationRevision: "2",
          organization: { type: "settled" },
        },
      },
    });
    return () => usePreferences.setState({ projectIcons: previous });
  },
  play: async ({ canvas, userEvent }) => {
    const ui = within(document.body);
    const active = canvas.getByRole("navigation", { name: "Projects" });
    for (const [section, title, name, id, revision] of [
      ["Snoozed", "Survey bridge", "Wake now", "bridge", "1"],
      ["Settled", "Route guide", "Reopen", "guide", "2"],
    ] as const) {
      await expect(active).not.toHaveTextContent(title);
      await userEvent.click(canvas.getByRole("button", { name: section }));
      const group = canvas.getByRole("navigation", { name: section });
      await expect(group).toHaveTextContent(title);
      await expect(
        group.querySelector(".project, .side-chat-toggle, .automation-history"),
      ).toBeNull();
      const row = within(group).getByText(title).closest("button")!;
      await expect(row).toHaveAccessibleDescription("Trails");
      await expect(row.querySelector(".thread-project")).toHaveTextContent("🌱");
      if (section === "Settled") {
        const names = within(group)
          .getAllByRole("button")
          .filter((b) => b.classList.contains("thread-name"));
        await expect(names.map((b) => b.getAttribute("aria-description"))).toEqual([
          "Trails",
          "Atlas",
          "No Project",
        ]);
        await expect(names[1]!.querySelector(".thread-project")).toHaveTextContent("AT");
        await expect(names[1]!.title).toContain("Atlas");
        await expect(names[2]!.querySelector(".thread-project svg")).toBeVisible();
      }
      row.focus();
      await userEvent.click(within(group).getByRole("button", { name: "Actions for " + title }));
      await userEvent.click(await ui.findByRole("menuitem", { name }));
      await expect(request).toHaveBeenLastCalledWith({
        type: "thread",
        threadId: id,
        handoffPosition: undefined,
        action: { type: "setOrganization", state: { type: "active" }, revision },
      });
    }
    await expect(request).toHaveBeenCalledTimes(2);
    await expect(active).toHaveTextContent(thread.title);
    const settled = canvas.getByRole("navigation", { name: "Settled" });
    const { threads } = useChats.getState();
    useChats.setState({
      threads: {
        ...threads,
        legend: { ...thread, id: "legend", parentId: "guide", sideChat: true, title: "Legend" },
      },
    });
    await waitFor(() => expect(settled.querySelectorAll(":scope > .thread-line")).toHaveLength(4));
    await expect(settled.querySelector(".side-chat-row .thread-project")).toHaveTextContent("🌱");
    await expect(settled.querySelector(".side-chat-toggle")).toBeNull();
    useChats.setState({ threads });
    await waitFor(() => expect(settled.querySelectorAll(":scope > .thread-line")).toHaveLength(3));
  },
});

export const NoCommands = meta.story({
  beforeEach: () =>
    useChats.setState({
      threads: {
        map: { ...thread, workspace: "/release/trails", draft: "Review later", noHistory: true },
        unused: { ...thread, id: "unused", title: "New thread", noHistory: true },
      },
    }),
  render: () => <Palette actions={[]} close={close} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByText(thread.title)).toBeVisible();
    await expect(ui.getByRole("option")).toHaveTextContent("Draft");
    await expect(ui.queryByText("New thread")).toBeNull();
    const previous = useChats.getState().threads;
    const palette = ui.getByRole("dialog", { name: "Commands and threads" });
    palette.style.width = "320px";
    const scheduled = {
      ...thread,
      title: "Weather forecast for every national park and coastal trail",
      scheduleId: "forecast",
    };
    useChats.setState({
      threads: {
        ...previous,
        morning: { ...scheduled, id: "morning", scheduleStartedAt: 1000 },
        evening: { ...scheduled, id: "evening", scheduleStartedAt: 20000 },
      },
    });
    await userEvent.click(await ui.findByRole("option", { name: /Weather.*2 runs/ }));
    for (const start of [20000, 1000]) {
      const label = await ui.findByText(new Date(start).toLocaleString());
      await expect(label).toBeVisible();
      await expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
        palette.getBoundingClientRect().right,
      );
    }
    palette.style.removeProperty("width");
    useChats.setState({ threads: previous });
    const search = ui.getByRole("combobox");
    await userEvent.type(search, "release");
    await expect(await ui.findByRole("status")).toHaveTextContent("No matches");
    await userEvent.clear(search);
    await userEvent.type(search, "missing{Enter}");
    await expect(await ui.findByRole("status")).toHaveTextContent("No matches");
    await expect(ui.queryByRole("listbox")).toBeNull();
    await expect(ui.queryByRole("option")).toBeNull();
    await expect(close).not.toHaveBeenCalled();
  },
});

export const ReadingFiles = meta.story({
  beforeEach() {
    query.mockReturnValueOnce(new Promise(() => {}));
  },
  render: () => (
    <FilePicker workspace={thread.workspace} action="open" choose={choose} close={close} />
  ),
  play: async () => {
    const ui = within(document.body);
    await expect(await ui.findByRole("status")).toHaveTextContent("Reading project");
    await expect(ui.queryByRole("listbox")).toBeNull();
    await expect(query).toHaveBeenCalledExactlyOnceWith(thread.workspace, { type: "paths" });
    await expect(ui.queryByText("No matching files")).toBeNull();
    await expect(choose).not.toHaveBeenCalled();
  },
});

export const NoFiles = meta.story({
  render: () => (
    <FilePicker workspace={thread.workspace} action="open" choose={choose} close={close} />
  ),
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByRole("option", { name: "map.txt" })).toBeVisible();
    const input = ui.getByRole("combobox");
    await userEvent.type(input, "missing{Enter}");
    await expect(await ui.findByRole("status")).toHaveTextContent("No matching files");
    await expect(ui.queryByRole("listbox")).toBeNull();
    await expect(choose).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await expect(await ui.findByRole("option", { name: "map.txt" })).toBeVisible();
    await expect(ui.queryByRole("status")).toBeNull();
    await userEvent.type(input, "unknown");
    await expect(await ui.findByText("No matching files")).toBeVisible();
  },
});

export const ReferenceSideChat = meta.story({
  render: () => (
    <FilePicker
      workspace={thread.workspace}
      action="attach"
      choose={choose}
      close={close}
      sideChats={[
        { ...thread, id: "finished", title: "Trail guide", answerRevision: "trail" },
        { ...thread, id: "working", title: "Bridge survey", answerRevision: "bridge", busy: true },
        { ...thread, id: "empty", title: "No answer yet" },
      ]}
      referenceChat={choose}
    />
  ),
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByRole("option", { name: "map.txt" })).toBeVisible();
    await expect(ui.queryByText("No answer yet")).toBeNull();
    await expect(ui.getByRole("option", { name: "Bridge survey" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.click(ui.getByRole("option", { name: "Trail guide" }));
    await expect(choose).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "finished", answerRevision: "trail" }),
    );
  },
});

export const OpenProjectRetry = meta.story({
  render: () => (
    <FolderDialog
      title="Open project"
      close={close}
      submit={async (root) => {
        await request(root);
      }}
    />
  ),
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const path = await ui.findByLabelText("Folder path");
    const submit = ui.getByRole("button", { name: "Open project" });
    await expect(submit).toBeDisabled();
    request.mockRejectedValueOnce(new Error("Choose an existing absolute directory."));
    await userEvent.type(path, '"C:/Projects/Trail maps"{Enter}');
    await expect(request).toHaveBeenCalledExactlyOnceWith("C:/Projects/Trail maps");
    await expect(await ui.findByRole("alert")).toHaveTextContent("existing absolute directory");
    await checked(expect(path).toHaveValue('"C:/Projects/Trail maps"'), {
      submitted: request.mock.calls,
      retained: (path as HTMLInputElement).value,
    });
    await expect(submit).toBeEnabled();
    await expect(close).not.toHaveBeenCalled();
  },
});

export const LinkingFolder = meta.story({
  render: () => (
    <FolderDialog title="Link folder" close={close} submit={() => new Promise(() => {})} />
  ),
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    const path = await ui.findByLabelText("Folder path");
    await userEvent.type(path, "/projects/trails{Enter}");
    await expect(path).toBeDisabled();
    await expect(ui.getByRole("button", { name: "Checking folder…" })).toBeDisabled();
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeDisabled();
  },
});

export const CreatingProject = meta.story({
  render: () => <ProjectDialog close={close} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    request.mockReturnValueOnce(new Promise(() => {}));
    const name = await ui.findByLabelText("Project name");
    await userEvent.type(name, "Guidebook");
    await userEvent.click(ui.getByRole("button", { name: "Create project" }));
    await expect(request).toHaveBeenCalledExactlyOnceWith({
      type: "createProject",
      name: "Guidebook",
      git: false,
    });
    await expect(name).toBeDisabled();
    await expect(ui.getByLabelText("Initialize Git")).toBeDisabled();
    await expect(ui.getByRole("button", { name: /Creating/ })).toBeDisabled();
    await expect(ui.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect(close).not.toHaveBeenCalled();
  },
});

export const ProjectMessages = meta.story({
  beforeEach() {
    localStorage.setItem("tuki.hiddenHosts", JSON.stringify(["studio"]));
    const hosts = sampleHosts(thread.id, thread.workspace);
    hosts.linked.get("studio")!.threads.get(thread.id)!.title =
      "Survey the east trail · North ridge";
    useChats.setState({ hosts });
    request
      .mockResolvedValueOnce({
        hits: [
          { threadId: thread.id, source: { kind: "message", position: 9 }, excerpt: "North ridge" },
        ],
        next: "more",
      })
      .mockResolvedValueOnce({
        hits: [
          {
            threadId: thread.id,
            source: { kind: "message", position: 2 },
            excerpt: "North ridge overlook",
          },
        ],
      });
    request.mockResolvedValueOnce({
      hits: [
        {
          threadId: thread.id,
          source: { kind: "message", position: 9 },
          excerpt: "İzmir · Take the north ridge before sunrise.",
        },
      ],
    });
    return () => localStorage.removeItem("tuki.hiddenHosts");
  },
  render: () => (
    <HostSwitcher>
      <Palette actions={[]} onMessage={choose} close={close} />
    </HostSwitcher>
  ),
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(ui.getByRole("button", { name: "Messages" }));
    await userEvent.click(ui.getByRole("radio", { name: "All projects" }));
    await userEvent.type(ui.getByRole("combobox"), "north ridge");
    await userEvent.click(await ui.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(ui.getAllByRole("option")).toHaveLength(2));
    await expect(ui.queryByText(/Survey the east trail/)).toBeNull();
    await expect(ui.getAllByRole("option")[1]).toHaveTextContent("Check crossings");
    await expect(request).toHaveBeenLastCalledWith({
      type: "searchThreads",
      threadId: thread.id,
      root: thread.workspace,
      query: "north ridge",
      scope: "all",
      cursor: "more",
    });
    await expect(ui.queryByRole("button", { name: "Load more" })).toBeNull();
    await userEvent.click(ui.getByRole("radio", { name: "This project" }));
    await waitFor(() => expect(ui.getAllByRole("option")).toHaveLength(1));
    const row = await ui.findByRole("option");
    await expect(row).toHaveTextContent("İzmir · Take the north ridge before sunrise.");
    await expect(row.querySelector("mark")).toHaveTextContent(/^north ridge$/);
    await expect(request).toHaveBeenCalledWith({
      type: "searchThreads",
      scope: "project",
      threadId: thread.id,
      root: thread.workspace,
      query: "north ridge",
    });
    await userEvent.keyboard("{Enter}");
    await expect(choose).not.toHaveBeenCalled();
    await userEvent.click(ui.getByRole("combobox"));
    await userEvent.keyboard("{Enter}");
    await expect(choose).toHaveBeenCalledExactlyOnceWith({
      threadId: thread.id,
      position: 9,
      excerpt: "İzmir · Take the north ridge before sunrise.",
    });
  },
});
export const MessageSearchFailed = meta.story({
  beforeEach() {
    request.mockRejectedValueOnce(new Error("Disconnected"));
  },
  render: () => <Palette actions={[]} onMessage={choose} close={close} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(ui.getByRole("button", { name: "Messages" }));
    await userEvent.type(ui.getByRole("combobox"), "bridge");
    await expect(await ui.findByText(/Couldn’t search messages/)).toBeVisible();
    await expect(ui.queryByRole("option")).toBeNull();
  },
});

export const EmptyProjectSearch = meta.story({
  render: () => (
    <Command shouldFilter={false}>
      <MessageSearch root={thread.workspace} threadId={thread.id} query="" choose={choose} />
    </Command>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("Search threads and messages");
    await expect(request).not.toHaveBeenCalled();
  },
});

export const SwitchSearchByKeyboard = meta.story({
  render: () => <Palette actions={[]} onMessage={choose} close={close} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    await expect(await ui.findByRole("option")).toBeVisible();
    await userEvent.tab();
    const button = ui.getByRole("button", { name: "Messages" });
    await expect(button).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(ui.getByRole("combobox")).toHaveFocus();
    await expect(close).not.toHaveBeenCalled();
    await expect(request).not.toHaveBeenCalled();
  },
});
export const PreviousFolderResult = meta.story({
  render: () => <Palette actions={[]} onMessage={choose} close={close} />,
  play: async ({ userEvent }) => {
    const ui = within(document.body);
    let resolve!: (result: unknown) => void;
    request.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    await userEvent.click(ui.getByRole("button", { name: "Messages" }));
    const input = ui.getByRole("combobox");
    await userEvent.type(input, "valley");
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    request.mockResolvedValueOnce({ hits: [] });
    useChats.setState({ threads: { map: { ...thread, workspace: "/samples/parks" } } });
    await expect(await ui.findByText(/No matching messages/)).toBeVisible();
    resolve({
      hits: [
        {
          threadId: thread.id,
          source: { kind: "message", position: 2 },
          excerpt: "A hidden valley",
        },
      ],
    });
    await userEvent.keyboard("{Enter}");
    await expect(ui.queryByRole("option")).toBeNull();
    await expect(choose).not.toHaveBeenCalled();
  },
});

function agentChanges() {
  const previous = usePreferences.getState();
  const source = { threadId: thread.id, provider: thread.provider };
  usePreferences.setState({
    agentChanges: [
      { ...source, id: "size", field: "fontSize", before: 14, after: 22 },
      { ...source, id: "shortcut", field: "sendKey", before: "enter", after: "mod-enter" },
    ],
  });
  useChats.setState({
    schedules: [
      {
        id: "review",
        revision: "first",
        createdBy: { ...source, pending: true },
        spec: {
          name: "Check trail changes",
          root: thread.workspace,
          provider: thread.provider,
          prompt: "Review",
          timing: { type: "interval", minutes: 1 },
        },
        enabled: true,
        lastRunAt: null,
        lastThreadId: null,
        nextRunAt: 60000,
      },
    ],
  });
  return () => usePreferences.setState(previous, true);
}
export const AgentUpdates = meta.story({
  beforeEach: agentChanges,
  render: () => (
    <div style={{ width: "min(100vw, 740px)" }}>
      <AgentChanges />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/Every minute/)).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Undo Chat size" }));
    await expect(request).toHaveBeenCalledWith({
      type: "reviewAgentSetting",
      id: "size",
      undo: true,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Pause" }));
    await expect(request).toHaveBeenCalledWith({
      type: "setScheduleEnabled",
      id: "review",
      revision: "first",
      enabled: false,
    });
    await userEvent.click(canvas.getByRole("button", { name: "Delete" }));
    await expect(canvas.getByRole("button", { name: "Confirm delete" })).toBeEnabled();
  },
});
export const NarrowAgentUpdates = meta.story({
  tags: ["phone"],
  beforeEach: agentChanges,
  render: () => <AgentChanges />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Undo Send shortcut" })).toBeEnabled();
  },
});
