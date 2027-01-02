import { useState } from "react";
import type { Page } from "../app/Navigation";
import { expect, fn, within, waitFor } from "storybook/test";
import preview from "../../.storybook/preview";
import { PreferencesPage } from "./PreferencesPage";
import { Agents } from "./Agents";
import { AgentAccount } from "../chat/AgentAccount";
import type { TerminalCommand, TerminalEvent } from "../platform/workspace";
import {
  setupWorkspace,
  workspaceFrame,
  root,
  thread,
  noop,
  unavailableAccount,
  accountRequest,
  request,
  switchPage,
} from "../../.storybook/workspace";

const meta = preview.meta({
  title: "Workspace/Client",
  beforeEach: setupWorkspace,
  decorators: [workspaceFrame],
});

export const Preferences = meta.story({
  render: function PreferencesStory() {
    const [page, setPage] = useState<Page>("settings");
    return (
      <PreferencesPage
        page={page}
        onClose={noop}
        onPage={(v) => {
          setPage(v);
          switchPage(v);
        }}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    const destination = within(canvas.getByRole("group", { name: "Open web links in" }));
    await expect(destination.getByRole("button", { name: "Sidebar browser" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await userEvent.click(destination.getByRole("button", { name: "External browser" }));
    await expect(request).toHaveBeenCalledWith({
      type: "preferences",
      changes: { openLinksExternally: true },
    });
    await expect(canvas.getByRole("button", { name: "General" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(canvas.queryByRole("button", { name: "Workflows" })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Scheduled tasks" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Lab" }));
    for (const [name, changes, error] of [
      ["Thread profiler", { labThreadProfiler: true }, "Permission denied."],
      ["Scheduled tasks", { labScheduledTasks: true }, "Settings could not be saved."],
    ] as const) {
      const control = canvas.getByRole("switch", { name });
      request.mockRejectedValueOnce(new Error(error));
      await userEvent.click(control);
      await expect(request).toHaveBeenLastCalledWith({ type: "preferences", changes });
      await expect(await canvas.findByRole("alert")).toHaveTextContent(error);
      await expect(control).not.toBeChecked();
    }
    await userEvent.click(canvas.getByRole("button", { name: "Permissions" }));
    await expect(switchPage).toHaveBeenCalledWith("permissions");
    request.mockResolvedValueOnce([]);
    await userEvent.click(canvas.getByRole("button", { name: "Providers & accounts" }));
    await expect(switchPage).toHaveBeenCalledWith("providers");
    await expect(canvas.queryByRole("button", { name: /^New thread/ })).toBeNull();
    await expect(canvas.getByLabelText("Search agents")).not.toBeVisible();
    await userEvent.click(canvas.getByText("Add an agent"));
    const heading = canvas.getByRole("heading", { name: "Providers & accounts" });
    const install = canvas.getByRole("searchbox", { name: "Search agents" });
    await expect(
      install.getBoundingClientRect().bottom - heading.getBoundingClientRect().top,
    ).toBeLessThan(420);
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(install).not.toBeVisible();
  },
});
export const UsageHistory = meta.story({
  beforeEach() {
    Object.assign(window.tuki.remote, { request: fn(async () => []) });
  },
  render: () => <PreferencesPage page="usage" onClose={noop} onPage={noop} />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Limits unavailable")).toBeVisible();
  },
});
export const AgentRegistry = meta.story({
  beforeEach() {
    Object.assign(window.tuki.remote, { request: fn(async () => []) });
  },
  render: () => (
    <div className="prefs" style={{ display: "block" }}>
      <div className="prefs-body">
        <Agents />
      </div>
    </div>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByText("Add an agent"));
    await expect(await canvas.findByText("OpenCode")).toBeVisible();
  },
});
export const Account = meta.story({
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    await expect(await within(document.body).findByText(/Work \(active\)/)).toBeVisible();
  },
});

export const AccountUnavailable = meta.story({
  beforeEach() {
    accountRequest.mockResolvedValueOnce(unavailableAccount);
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText("This agent does not report sign-in status.")).toBeVisible();
    await expect(body.getByText(/no ACP sign-in method/)).toBeVisible();
    await expect(body.queryByRole("button", { name: /Sign in|Sign out/ })).toBeNull();
  },
});

export const AccountExternalLogin = meta.story({
  beforeEach() {
    accountRequest.mockResolvedValueOnce({ ...unavailableAccount, state: "unauthenticated" });
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText("unauthenticated")).toBeVisible();
    await expect(body.getByText(/set them up with the provider/)).toBeVisible();
    await expect(body.queryByRole("button", { name: /Sign in|Sign out/ })).toBeNull();
  },
});

export const AccountNotRequired = meta.story({
  beforeEach() {
    accountRequest.mockResolvedValueOnce({ ...unavailableAccount, state: "not_required" });
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText("not required")).toBeVisible();
    await expect(body.queryByText(/no ACP sign-in method/)).toBeNull();
    await expect(body.queryByRole("button", { name: /Sign in|Sign out/ })).toBeNull();
  },
});

export const AccountPending = meta.story({
  beforeEach() {
    accountRequest.mockReturnValueOnce(new Promise(() => {}));
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText("Contacting agent...")).toBeVisible();
    await expect(body.getByRole("button", { name: "Close" })).toBeEnabled();
    await expect(body.queryByText(/no ACP sign-in method/)).toBeNull();
  },
});

export const AccountFailure = meta.story({
  beforeEach() {
    accountRequest.mockRejectedValueOnce(new Error("Agent unavailable"));
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async () => {
    const body = within(document.body);
    await expect(await body.findByText(/Agent unavailable/)).toBeVisible();
    await expect(body.queryByText("Contacting agent...")).toBeNull();
    await expect(body.queryByRole("button", { name: /Sign in|Sign out/ })).toBeNull();
  },
});

const login = "00000000-0000-4000-8000-000000000001";
export const AccountTerminal = meta.story({
  beforeEach() {
    const signedOut = {
      ...unavailableAccount,
      canLogout: true,
      terminals: [{ id: login, name: "Sign in via terminal" }],
    };
    accountRequest.mockResolvedValueOnce(signedOut).mockResolvedValueOnce(signedOut);
  },
  render: () => <AgentAccount thread={thread} close={noop} />,
  play: async ({ userEvent }) => {
    const body = within(document.body);
    let receive: ((event: TerminalEvent) => void) | undefined;
    window.tuki.workspace.onTerminal = (_id, listener) => {
      receive = listener;
      return () => {
        receive = undefined;
      };
    };
    const terminal = fn((command: TerminalCommand) => {
      if (command.type === "open" && command.login === login && command.root === root)
        receive?.({ data: "Sign-in terminal ready" });
    });
    window.tuki.workspace.terminal = terminal;
    const open = async () => {
      await userEvent.click(await body.findByText("Sign in via terminal"));
      await expect(await body.findByText("Agent sign-in")).toBeVisible();
      await waitFor(() =>
        expect(document.querySelector(".login-terminal .xterm-rows")).toHaveTextContent(
          "Sign-in terminal ready",
        ),
      );
      await expect(body.queryByText("New terminal")).toBeNull();
    };
    await expect(await body.findByText("Sign in via terminal")).toBeEnabled();
    await expect(body.queryByText(/no ACP sign-in method/)).toBeNull();
    await userEvent.click(body.getByText("Sign out"));
    await expect(body.getByText("Confirm sign out")).toBeVisible();
    await open();
    const id = terminal.mock.calls[0]![0].id;
    await userEvent.click(body.getByRole("button", { name: "Close terminal panel" }));
    await waitFor(() => expect(terminal).toHaveBeenLastCalledWith({ type: "close", id }));
    await expect(body.queryByText("Agent sign-in")).toBeNull();
    await expect(await body.findByText("Sign out")).toBeVisible();
    await expect(body.queryByText("Confirm sign out")).toBeNull();
    // Closing the terminal asks the agent for the new sign-in. Opening it does not.
    await expect(accountRequest).toHaveBeenCalledTimes(2);
    await open();
    await expect(accountRequest).toHaveBeenCalledTimes(2);
  },
});
