import { useState } from "react";
import { ProjectIconPicker } from "../projects/ProjectIconPicker";
import type { ProjectAppearanceEdit, ProjectResource, Workflow } from "@tuki/protocol";
import { expect, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { App } from "./App";
import { Sidebar } from "./Sidebar";
import { IconButton } from "./IconButton";
import { ProjectDialog } from "../projects/ProjectDialog";
import { ProjectResources } from "../projects/ProjectResources";
import { usePreferences } from "../preferences/store";
import { CopyButton } from "../chat/MessageActions";
import { useChats } from "../chat/store";
import {
  setupWorkspace,
  workspaceFrame,
  root,
  thread,
  noop,
  request,
  findThread,
  switchPage,
  actions,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

const mac = navigator.platform.includes("Mac");
export const LightShortcuts = meta.story({
  beforeEach() {
    const { theme } = usePreferences.getState();
    usePreferences.setState({ theme: "light" });
    return () => usePreferences.setState({ theme });
  },
  render: () => <App />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Ready for review.")).toBeVisible();
    await expect(document.documentElement).toHaveAttribute("data-theme", "light");
    const page = within(document.body);
    await userEvent.keyboard("{Control>}k{/Control}");
    await expect(await page.findByRole("combobox")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(page.queryByRole("dialog")).toBeNull();
    const actions = within(canvas.getByRole("group", { name: "Workspace shortcuts" }));
    await expect(actions.getByRole("button", { name: "New thread" })).toHaveAttribute(
      "data-tooltip",
      "New thread · " + (mac ? "⌘N" : "Ctrl N"),
    );
    const search = actions.getByRole("button", { name: "Search" });
    await expect(search).toHaveAttribute(
      "data-tooltip",
      "Search · Full search " + (mac ? "⌘K" : "Ctrl K"),
    );
    await userEvent.click(search);
    await userEvent.unhover(search);
    const input = await canvas.findByRole("combobox", { name: "Commands and threads" });
    await expect(input).toHaveFocus();
    await userEvent.type(input, "Settings");
    await waitFor(() => expect(canvas.getByRole("option", { name: /^Settings/ })).toBeVisible());
    await expect(page.queryByRole("dialog")).toBeNull();
  },
});
export const Navigation = meta.story({
  render: () => <Sidebar onOpenProject={noop} onEdit={noop} onPage={switchPage} onSearch={noop} />,
  beforeEach() {
    const prior = usePreferences.getState();
    usePreferences.setState({ labWorkflows: true, labScheduledTasks: true, labContexts: true });
    return () => usePreferences.setState(prior, true);
  },
  play: async ({ canvas, userEvent }) => {
    const settings = canvas.getByRole("button", { name: "Settings" });
    const usage = canvas.getByRole("button", { name: "Usage" });
    await expect(settings.getBoundingClientRect().left).toBeLessThan(
      usage.getBoundingClientRect().left,
    );
    for (const [label, page] of [
      ["Workflows", "workflows"],
      ["Scheduled tasks", "schedules"],
      ["Contexts", "contexts"],
      ["Usage", "usage"],
      ["Settings", "settings"],
    ] as const) {
      const button = canvas.getByRole("button", { name: label });
      if (page === "settings") await expect(button).toHaveTextContent("Settings");
      if (page === "usage") await expect(button).toHaveTextContent(/^$/);
      await userEvent.click(button);
      await expect(switchPage).toHaveBeenLastCalledWith(page);
    }
    const folders = useChats.getState().projectFolders;
    useChats.setState({
      projectFolders: [
        { id: "survey", root, name: "Observatory Toolkit", primary: true, kind: "external" },
      ],
    });
    const label = await canvas.findByText("Observatory Toolkit", { selector: ".project span" });
    const rail = label.closest<HTMLElement>(".sidebar")!;
    const width = rail.style.width;
    rail.style.width = "250px";
    await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    const resources = canvas.getByRole("button", {
      name: "Linked resources in Observatory Toolkit",
    });
    const create = canvas.getByRole("button", { name: "New thread in Observatory Toolkit" });
    const folder = canvas.getByRole("button", { name: "Observatory Toolkit" });
    const folderBounds = folder.getBoundingClientRect();
    const idle = resources.getBoundingClientRect();
    await expect(idle.right).toBeLessThanOrEqual(create.getBoundingClientRect().left);
    resources.focus();
    await expect(folder.getBoundingClientRect().right).toBe(folderBounds.right);
    await expect(folderBounds.height).toBeGreaterThanOrEqual(24);
    await expect(resources.getBoundingClientRect().left).toBe(idle.left);
    await expect(label.getBoundingClientRect().right).toBeLessThanOrEqual(
      resources.getBoundingClientRect().left,
    );
    resources.blur();
    rail.style.width = width;
    useChats.setState({ projectFolders: folders });
    const project = await canvas.findByRole("button", { name: "trails" });
    await userEvent.click(project);
    await expect(project).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(canvas.queryByText(thread.title)).toBeNull());
    await userEvent.click(project);
    await expect(canvas.getByText(thread.title)).toBeVisible();
    const archived = { ...thread, id: "prior", title: "Prior discussion", archived: true };
    useChats.setState({ threads: { demo: thread, prior: archived } });
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Archived" })).toHaveAttribute(
        "aria-description",
        "1",
      ),
    );
    const toggle = canvas.getByRole("button", { name: "Archived" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByText(archived.title)).toBeNull();
    await userEvent.click(toggle);
    const archive = within(canvas.getByRole("navigation", { name: "Archived" }));
    await expect(archive.getByText(archived.title)).toBeVisible();
    await expect(canvas.getByText(thread.title)).toBeVisible();
    await userEvent.click(archive.getByRole("button", { name: "trails" }));
    await waitFor(() => expect(archive.queryByText(archived.title)).toBeNull());
    await expect(canvas.getByText(thread.title)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("navigation", { name: "Archived" })).toBeNull());
    await userEvent.click(toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    await waitFor(() => expect(canvas.queryByRole("navigation", { name: "Archived" })).toBeNull());
  },
});

export const QueuedWorkflow = meta.story({
  render: () => <Sidebar onOpenProject={noop} onEdit={noop} onPage={switchPage} onSearch={noop} />,
  beforeEach() {
    const prior = usePreferences.getState();
    usePreferences.setState({ labWorkflows: true });
    return () => usePreferences.setState(prior, true);
  },
  play: async ({ canvas, userEvent }) => {
    const started = Date.now() - 60_000;
    const run = { id: "run", source: "Scheduled", startedAt: started, steps: [] };
    const flow: Workflow = {
      root,
      id: "nightly",
      revision: "1",
      enabled: true,
      nextRunAt: null,
      definition: {
        name: "Nightly review",
        trigger: { type: "schedule", timing: { type: "interval", minutes: 60 } },
        steps: [
          { id: "review", run: { type: "agents", agents: [{ provider: "claude", prompt: "Go" }] } },
        ],
      },
      pendingDeliveries: [],
      runs: [{ ...run, status: "running", queuedAt: started }],
    };
    useChats.setState({ workflows: [flow] });
    const group = await canvas.findByRole("button", { name: /^Nightly review/ });
    await expect(group).toHaveTextContent(/Queued$/);
    await userEvent.click(group);
    await expect(await canvas.findByText("queued")).toBeVisible();
    await expect(group).not.toHaveTextContent("Running");
  },
});

const references: ProjectResource[] = [
  {
    revision: "pr",
    category: "pull",
    title: "Restore the trail map on reconnect",
    target: "https://github.com/example/trails/pull/42",
    source: "thread",
    description: "",
    status: "checks passed",
  },
  {
    revision: "guide",
    category: "documentation",
    title: "Offline map guide",
    target: "https://docs.example.org/offline",
    source: "agent",
    description: "Cache limits and supported map formats.",
  },
  {
    revision: "file",
    category: "file",
    title: "Trail importer",
    target: "src/import.ts",
    root,
    description: "",
    source: "agent",
  },
];
function resourceSetup() {
  useChats.setState({
    projectFolders: [{ id: "atlas", root, name: "Atlas", primary: true, kind: "external" }],
  });
}
const sidebar = () => (
  <Sidebar onOpenProject={noop} onEdit={noop} onPage={switchPage} onSearch={noop} />
);
export const LinkedResources = meta.story({
  beforeEach: resourceSetup,
  render: sidebar,
  play: async ({ canvas, userEvent }) => {
    request.mockResolvedValueOnce(references as never);
    await userEvent.click(canvas.getByRole("button", { name: "Linked resources in Atlas" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByText("Offline map guide")).toBeVisible();
    await expect(request).toHaveBeenCalledWith({ type: "projectResources", projectId: "atlas" });
    const search = dialog.getByRole("searchbox");
    await userEvent.type(search, "cache");
    await expect(dialog.queryByText("Trail importer")).toBeNull();
    await userEvent.clear(search);
    await userEvent.click(dialog.getByText("Trail importer"));
    await expect(await dialog.findByText("export const ready = true;")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Back to resources" }));
    await expect(dialog.getByText(/checks passed/)).toBeVisible();
  },
});
export const DismissResource = meta.story({
  beforeEach: resourceSetup,
  render: sidebar,
  play: async ({ canvas, userEvent }) => {
    request.mockResolvedValueOnce(references as never);
    await userEvent.click(canvas.getByRole("button", { name: "Linked resources in Atlas" }));
    const dialog = within(await within(document.body).findByRole("dialog"));
    const dismiss = () =>
      userEvent.click(dialog.getByRole("button", { name: "Dismiss Offline map guide" }));
    await dismiss();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await expect(request).toHaveBeenCalledTimes(1);
    await dismiss();
    await userEvent.click(dialog.getByRole("button", { name: "Dismiss" }));
    await expect(request).toHaveBeenLastCalledWith({
      type: "dismissResource",
      projectId: "atlas",
      revision: "guide",
    });
    await expect(await dialog.findByText("Trail importer")).toBeVisible();
    await expect(dialog.queryByText("Offline map guide")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Dismiss Trail importer" }));
    await expect(dialog.getByRole("button", { name: "Dismiss" })).toBeEnabled();
  },
});
export const ResourceRecovery = meta.story({
  tags: ["phone"],
  beforeEach() {
    resourceSetup();
    request
      .mockRejectedValueOnce(new Error("Unable to load references"))
      .mockResolvedValueOnce([] as never);
  },
  render: () => <ProjectResources projectId="atlas" title="Atlas" close={noop} />,
  play: async ({ userEvent }) => {
    const dialog = within(await within(document.body).findByRole("dialog"));
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Unable to load references");
    await userEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await expect(await dialog.findByText(/Issues and pull requests appear/)).toBeVisible();
    await expect(request).toHaveBeenCalledTimes(2);
  },
});

export const ProjectLocation = meta.story({
  tags: ["phone"],
  beforeEach() {
    useChats.setState({ managedProjects: "D:/Tuki/projects" });
  },
  render: () => <ProjectDialog close={noop} openFolder={noop} />,
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    await userEvent.type(await dialog.findByLabelText("Project name"), "Trail guide");
    await userEvent.click(dialog.getByRole("button", { name: "Options" }));
    await expect(dialog.getByRole("button", { name: "Use an existing folder" })).toBeEnabled();
    await expect(dialog.getByLabelText("Initialize Git")).not.toBeChecked();
  },
});

export const ProjectPicker = meta.story({
  tags: ["phone"],
  render: function Example() {
    const [choice, setChoice] = useState<ProjectAppearanceEdit>({});
    return (
      <ProjectIconPicker
        name="Garden planner"
        value={choice}
        onChange={setChoice}
        disabled={false}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    const ui = within(document.body);
    await userEvent.click(
      canvas.getByRole("button", { name: "Icon and color for Garden planner" }),
    );
    const color = await ui.findByRole("radio", { name: "Green" });
    await expect(color).toBeChecked();
    await userEvent.click(color);
    const reset = ui.getByRole("button", { name: "Use automatic color" });
    await expect(reset).toBeEnabled();
    await expect(ui.getByRole("button", { name: "Automatic icon" })).toBeDisabled();
    await userEvent.click(reset);
    await expect(reset).toBeDisabled();
    await expect(reset).toHaveAccessibleName("Automatic color");
    const sprout = await ui.findByRole("gridcell", { name: "Sprout" });
    const plane = ui.getByRole("gridcell", { name: "Plane" });
    await userEvent.click(plane);
    await expect(plane).toHaveAttribute("aria-current", "true");
    await expect(sprout).toBeVisible();
    await userEvent.click(ui.getByRole("button", { name: "Use automatic icon" }));
    await expect(sprout).toHaveAttribute("aria-current", "true");
  },
});

export const ProjectCreation = meta.story({
  beforeEach() {
    useChats.setState({ managedProjects: "D:/Tuki/projects" });
  },
  render: () => <ProjectDialog close={noop} openFolder={noop} />,
  play: async ({ userEvent }) => {
    const dialog = within(document.body);
    const create = await dialog.findByRole("button", { name: "Create project" });
    await expect(create).toBeDisabled();
    await expect(dialog.queryByText("D:/Tuki/projects")).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "Options" }));
    await expect(dialog.getByText("D:/Tuki/projects")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Use an existing folder" })).toBeEnabled();
    await userEvent.type(dialog.getByLabelText("Project name"), " Workshop ");
    const git = dialog.getByLabelText("Initialize Git");
    await expect(git).not.toBeChecked();
    await userEvent.click(git);
    request.mockRejectedValueOnce(new Error("Folder unavailable"));
    await userEvent.click(create);
    await expect(await dialog.findByRole("alert")).toHaveTextContent("Folder unavailable");
    await expect(request).toHaveBeenCalledWith({
      type: "createProject",
      name: "Workshop",
      git: true,
    });
    await expect(create).toBeEnabled();
  },
});

export const ProjectGroups = meta.story({
  render: () => <App />,
  beforeEach() {
    const base = { id: "atlas", name: "Atlas", primary: true, root, kind: "external" } as const;
    const worktree = {
      ...base,
      primary: false,
      root: "D:/worktrees/cart",
      kind: "worktree",
    } as const;
    const scratch = {
      id: null,
      name: "No Project",
      root: "D:/scratch/chat",
      primary: false,
      kind: "scratch",
    } as const;
    useChats.setState({
      projectFolders: [base, worktree, scratch],
      threads: {
        demo: { ...thread, workspace: scratch.root },
        task: { ...thread, id: "task", workspace: worktree.root, title: "Review cart" },
      },
    });
  },
  play: async ({ canvas, userEvent }) => {
    if (!canvas.queryByRole("navigation", { name: "Projects" }))
      await userEvent.click(canvas.getByRole("button", { name: "Toggle sidebar" }));
    const nav = within(canvas.getByRole("navigation", { name: "Projects" }));
    await expect(nav.getByRole("button", { name: "No Project" })).toBeVisible();
    await expect(nav.getByText("Review cart")).toBeVisible();
    useChats.setState({ unavailableFolders: new Set(["D:/worktrees/cart"]) });
    await expect(await nav.findByText("Folder unavailable")).toHaveAttribute(
      "title",
      "D:/worktrees/cart",
    );
    await expect(nav.getByRole("button", { name: /^Review cart/ })).toHaveTextContent(
      "Folder unavailable",
    );
    useChats.setState({ unavailableFolders: new Set() });
    await waitFor(() => expect(nav.queryByText("Folder unavailable")).toBeNull());
    await userEvent.click(nav.getByRole("button", { name: "Atlas" }));
    await waitFor(() => expect(nav.queryByText("Review cart")).toBeNull());
    await expect(nav.getByText(thread.title)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Changes" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Project actions" })).toBeNull();
    await userEvent.click(nav.getByRole("button", { name: "New thread in Atlas" }));
    await expect(request).toHaveBeenCalledWith({
      type: "newThread",
      root,
      draft: "",
      provider: null,
      parentId: null,
    });
    await userEvent.click(nav.getByRole("button", { name: "New thread in No Project" }));
    await expect(request).toHaveBeenCalledWith({ type: "newScratch", draft: "", provider: null });
    const close = canvas.queryByRole("button", { name: "Close sidebar" });
    if (close) await userEvent.click(close);
    await userEvent.click(canvas.getByRole("button", { name: "Thread menu" }));
    const ui = within(document.body);
    await expect(ui.queryByRole("menuitem", { name: "Git worktrees" })).toBeNull();
    await userEvent.click(await ui.findByRole("menuitem", { name: "Turn into project" }));
    await userEvent.type(await ui.findByLabelText("Project name"), "Sketches");
    await userEvent.click(ui.getByRole("button", { name: "Create project" }));
    await expect(request).toHaveBeenCalledWith({
      type: "promoteScratch",
      threadId: thread.id,
      name: "Sketches",
    });
    await waitFor(() => expect(ui.queryByRole("dialog")).toBeNull());
  },
});
export const Toolbar = meta.story({
  render: () => (
    <div className="row" role="group" aria-label="Thread actions" style={{ width: "fit-content" }}>
      <IconButton {...actions[0]!} />
      <CopyButton getText={() => thread.title} />
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Find in thread" }));
    await expect(findThread).toHaveBeenCalledOnce();
    await expect(canvas.getByRole("button", { name: "Copy" })).toBeEnabled();
  },
});
