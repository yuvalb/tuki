import { expect } from "@playwright/test";
import { readFile, writeFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { peer } from "@tuki/testing/paths";
import { basename, join } from "node:path";
import { openLinkedHost } from "@tuki/testing/linked-hosts";

import { openThreadActions, runShellCommand } from "../fixtures/desktop.ts";
import { button, copyPairingLink, openPairingHost, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, trace: "off" });

test("create remote threads from desktop and web in separate checkouts", async ({
  workspace,
  page,
}) => {
  const root = workspace.dir;
  const worker = join(root, "studio");
  const repo = join(root, "git-origin");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      windowsHide: true,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git(root, "init", "--bare", "-b", "main", repo);
  git(root, "init", "-b", "main");
  git(root, "remote", "add", "origin", repo);
  await writeFile(join(root, "plan.txt"), "Trail map");
  git(root, "add", "plan.txt");
  git(root, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-m", "Start");
  git(root, "push", "origin", "main");
  git(root, "clone", repo, worker);
  const studio = await openLinkedHost("studio", worker, { execution: true });
  try {
    const desktop = await workspace.open(peer, {
      TUKI_LINKED_HOSTS: "1",
      TUKI_REMOTE_EXECUTION: "1",
    });
    const invitation = await studio.invite({ action: "inviteControl" });
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel(/This host.s name/).fill("Desk");
    await button(desktop, "Save name").click();
    await expect(button(desktop, "Save name")).toBeDisabled();
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await button(desktop, "Close settings").click();
    const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
    await prompt.fill("Trail planning");
    await prompt.press("Enter");
    await expect(page.getByText("Received: Trail planning", { exact: true })).toBeVisible();
    await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
    const tools = desktop.getByLabel("Workspace tools for this session");
    await expect(tools).not.toBeChecked();
    await tools.click();
    await expect(tools).toBeChecked();
    await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
    await expect(prompt).toHaveValue("");
    await prompt.fill(
      "tuki:" +
        JSON.stringify({
          name: "tuki_run_remote",
          arguments: {
            host: "auto",
            branch: "review-linked",
            provider: "claude",
            title: "Check map",
            message: "Inspect trail map",
          },
        }),
    );
    await prompt.press("Enter");
    const notice = page.locator(".task-wake");
    await expect(notice.getByRole("button", { name: "Check map" })).toBeVisible();
    const filter = page.getByText("Show hosts", { exact: true });
    await filter.click();
    const visible = page.getByRole("checkbox", { name: "studio", exact: true });
    await visible.uncheck();
    await expect(notice).toContainText("Remote thread unavailable");
    await expect(notice).not.toContainText("Check map");
    await expect(notice.getByRole("button")).toHaveCount(0);
    const remoteTask = { name: "studio / Check map", exact: true };
    await expect(desktop.locator(".task-wake").getByRole("button", remoteTask)).toBeEnabled();
    await visible.check();
    await filter.click();
    await notice.getByRole("button", remoteTask).click();
    await expect(page.getByText("Delegated from a linked computer", { exact: true })).toBeVisible();
    await expect(page.getByText("Received: Inspect trail map", { exact: true })).toBeVisible();
    await page.getByLabel("Active host").selectOption("");
    await expect(page.getByText("Received: Trail planning", { exact: true })).toBeVisible();
    await button(page, "Thread menu").click();
    await page.getByRole("menuitem", { name: "New remote thread" }).click();
    await button(desktop, "New thread in " + basename(root)).click();
    // The previous composer stays on screen until the server creates the thread.
    await expect(desktop.locator(".center .crumb strong")).toHaveText("New thread");
    await prompt.fill("Another trail");
    await prompt.press("Enter");
    await expect(desktop.getByText("Received: Another trail", { exact: true })).toBeVisible();
    await openThreadActions(desktop, "Trail planning");
    await desktop.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await button(desktop, "Archive").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await button(desktop, "Archived").click();
    const archived = desktop.getByRole("navigation", { name: "Archived" });
    await archived.getByText("Trail planning", { exact: true }).click();
    await button(desktop, "Thread menu").click();
    await expect(desktop.getByRole("menuitem", { name: "Rename thread" })).toBeVisible();
    await expect(desktop.getByRole("menuitem", { name: "New remote thread" })).toHaveCount(0);
    await desktop.keyboard.press("Escape");
    await openThreadActions(desktop, "Trail planning", "Archived");
    await desktop.getByRole("menuitem", { name: "Restore", exact: true }).click();
    for (const client of [desktop, page]) {
      await client
        .getByRole("navigation", { name: "Projects" })
        .getByText("Trail planning", { exact: true })
        .click();
    }
    for (const [client, branch] of [
      [desktop, "review-desktop"],
      [page, "review-web"],
    ] as const) {
      await button(client, "Thread menu").click();
      await client.getByRole("menuitem", { name: "New remote thread" }).click();
      await button(client, "Cancel").click();
      expect(git(worker, "branch", "--list", branch)).toBe("");
      await button(client, "Thread menu").click();
      await client.getByRole("menuitem", { name: "New remote thread" }).click();
      const dialog = client.getByRole("dialog");
      await dialog.getByLabel("Run on").selectOption(client === desktop ? { index: 1 } : "auto");
      await dialog.getByRole("combobox", { name: "Agent", exact: true }).selectOption("claude");
      if (client === page) await dialog.getByRole("checkbox", { name: "git", exact: true }).check();
      await dialog.getByLabel("New branch").fill(branch);
      const title = branch.padEnd(119, "t") + "\u{1F600}";
      const task = ("Inspect " + branch).padEnd(31_999, "x") + "\u{1F600}";
      const name = dialog.getByLabel("Title", { exact: true });
      const message = dialog.getByLabel("Task", { exact: true });
      await name.focus();
      await client.keyboard.insertText(title);
      await message.focus();
      await client.keyboard.insertText(task);
      expect(await name.inputValue()).toBe(title);
      expect(await message.inputValue()).toBe(task);
      await message.press("Escape");
      await button(client, "Keep editing").click();
      expect(await message.inputValue()).toBe(task);
      await dialog.getByRole("button", { name: "Start thread" }).click();
      await expect(dialog.getByRole("button", { name: "Open thread" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Close" }).click();
      const link = client.locator(".transcript").getByRole("button", { name: new RegExp(branch) });
      await expect(link).toContainText("studio");
      await link.click();
      await expect(client.getByText(/^Received: Inspect /)).toHaveText("Received: " + task);
      expect(
        studio.owner.views.some((view) =>
          Object.values(view.threads ?? {}).some((row) => row?.title === title),
        ),
      ).toBe(true);
      expect(git(worker, "rev-parse", branch)).toBe(git(root, "rev-parse", "HEAD"));
      expect(git(worker, "branch", "--show-current")).toBe("main");
    }
  } finally {
    await studio.dispose();
  }
});

test("a desktop invitation works once and revoke disconnects the other server", async ({
  workspace,
}) => {
  const desk = await openLinkedHost("desk", workspace.dir);
  try {
    let port = "";
    const { desktop, origin, close } = await openPairingHost({
      open(script, env) {
        port = env!.TUKI_REMOTE_PORT!;
        return workspace.open(script, { ...env, TUKI_LINKED_HOSTS: "1" });
      },
    });
    try {
      await button(desktop, "Settings").click();
      await desktop.getByRole("button", { name: "Clients", exact: true }).click();
      const name = desktop.getByLabel("This host’s name");
      const originalName = await name.inputValue();
      await name.fill("Studio");
      await desktop.mouse.click(5, 150);
      await button(desktop, "Keep editing").click();
      await expect(name).toHaveValue("Studio");
      await button(desktop, "General").click();
      await button(desktop, "Keep editing").click();
      await expect(name).toHaveValue("Studio");
      await desktop.keyboard.press("Control+u");
      await button(desktop, "Keep editing").click();
      await expect(name).toHaveValue("Studio");
      const search = desktop.getByRole("searchbox", { name: "Search settings" });
      await search.fill("keyboard shortcuts");
      await search.press("Enter");
      await button(desktop, "Discard changes").click();
      await expect(desktop.getByRole("heading", { name: "Keyboard shortcuts" })).toBeVisible();
      await button(desktop, "Clients").click();
      await expect(name).toHaveValue(originalName);
      await name.fill("Studio");
      await button(desktop, "Save name").click();
      await expect(name).toHaveValue("Studio");
      // Intercept the fixture invitation without touching the system clipboard.
      const copied = await desktop.evaluateHandle(() => {
        const value = { url: "" };
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (url: string) => {
              value.url = url;
            },
          },
        });
        return value;
      });
      await button(desktop, "Create private link").click();
      await button(desktop, "Copy host link").click();
      await expect(button(desktop, "Link copied")).toBeVisible();
      const { url } = await copied.jsonValue();
      await copied.dispose();
      expect(url.startsWith(origin + "/#host-link=")).toBe(true);
      // Reach the real paired web listener on loopback without trusting the fixture certificate.
      const invitation = url.replace(origin, "http://127.0.0.1:" + port);
      await desk.manage({ action: "link", invitation });
      const status = async () =>
        (await desk.manage({ action: "list" })).links.map((l) => [l.name, l.status]);
      await expect.poll(status).toEqual([["Studio", "connected"]]);
      await button(desktop, "Refresh hosts").click();
      const panel = desktop.locator(".linked-settings");
      await expect(panel.getByText("desk", { exact: true })).toBeVisible();
      await button(desktop, "Revoke").click();
      await button(desktop, "Cancel").click();
      expect(await status()).toEqual([["Studio", "connected"]]);
      await button(desktop, "Revoke").click();
      await button(desktop, "Confirm revoke").click();
      await expect.poll(status).toEqual([["Studio", "ended"]]);
      await button(desktop, "Refresh hosts").click();
      await expect(panel.getByText("desk", { exact: true })).toHaveCount(0);
      const [link] = (await desk.manage({ action: "list" })).links;
      await desk.manage({ action: "unlink", id: link!.id, revision: link!.revision });
      await expect(desk.manage({ action: "link", invitation })).rejects.toThrow(
        /used, expired or replaced/,
      );
    } finally {
      await close();
    }
  } finally {
    await desk.dispose();
  }
});

test("only the desktop owner links a host and all viewers lose its list on revocation", async ({
  workspace,
  context,
  page,
  pairPhone,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 640 });
  try {
    const { desktop } = await pairPhone(phone, { env: { TUKI_LINKED_HOSTS: "1" } });

    const threadId = studio.owner.views[0].selected;
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "Survey trail markers" },
    });
    await button(page, "Settings").click();
    await expect(page.getByRole("heading", { name: "Linked hosts" })).toHaveCount(0);
    await page.getByRole("button", { name: /Back to chat/ }).click();
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel("Private host link").fill(await studio.invite());
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await button(desktop, "Unlink").click();
    await button(desktop, "Cancel").click();
    await button(desktop, "Close settings").click();
    await button(phone, "Threads").click();
    const lists = [desktop, page, phone].map((viewer) =>
      viewer.getByRole("region", { name: "studio · View only" }),
    );
    for (const list of lists) {
      await expect(list.getByText("Survey trail markers")).toBeVisible();
      await expect(list.locator("button")).toHaveCount(0);
    }
    const { grants } = await studio.manage({ action: "list" });
    expect(grants).toHaveLength(1);
    await studio.manage({ action: "revoke", id: grants[0]!.id });
    for (const list of lists) {
      await expect(list.getByText("Access ended")).toBeVisible();
      await expect(list.getByText("Survey trail markers")).toHaveCount(0);
    }
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await button(desktop, "Unlink").click();
    await button(desktop, "Confirm unlink").click();
    await expect(button(desktop, "Unlink")).toHaveCount(0);
    await button(desktop, "Close settings").click();
    for (const list of lists) await expect(list).toHaveCount(0);
  } finally {
    await phone.close();
    await studio.dispose();
  }
});

test("switching keeps computer order, names reconnects and leaves the composer clear", async ({
  workspace,
  page: web,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  try {
    const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
    const message = desktop.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Local project");
    await message.press("Enter");
    await expect(desktop.getByText("Received: Local project", { exact: true })).toBeVisible();
    await studio.owner.request({
      type: "thread",
      threadId: studio.owner.views[0].selected,
      action: { type: "submit", text: "Survey trail" },
    });
    const invitation = await studio.invite({ action: "inviteControl" });
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel(/This host.s name/).fill("Desk");
    await button(desktop, "Save name").click();
    await expect(button(desktop, "Save name")).toBeDisabled();
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await button(desktop, "Close settings").click();
    const names = desktop.locator(".linked-heading bdi");
    await expect(names).toHaveText(["Desk", "studio"]);
    await web.goto("about:blank");
    const gate = join(workspace.dir, ".hold-follow-up");
    await writeFile(gate, "");
    await message.fill("delayed follow-up");
    await message.press("Enter");
    await expect(desktop.locator(".composer .stop")).toBeVisible();
    await desktop.locator(".linked-thread").filter({ hasText: "Survey trail" }).click();
    await expect(desktop.getByLabel("Active host")).not.toHaveValue("");
    await expect(names).toHaveText(["Desk", "studio"]);
    const desk = desktop.getByRole("region", { name: "Desk · This computer" });
    await expect(desk.locator("time")).toBeVisible();
    await rm(gate);
    await expect(desk.getByLabel("Unread")).toBeVisible();
    await expect(button(desktop, "Settings")).toHaveCount(0);
    await button(desktop, "Return to Desk").click();
    await expect(button(desktop, "Settings")).toBeVisible();
    await desktop.locator(".linked-thread").filter({ hasText: "Survey trail" }).click();
    await expect(desktop.getByLabel("Active host")).not.toHaveValue("");
    await studio.stop();
    await expect(desktop.getByText(/Reconnecting to studio/)).toBeVisible();
    await studio.start();
    await expect(message).toBeEnabled({ timeout: 30000 });
    const [grant] = (await studio.manage({ action: "list" })).grants;
    await studio.manage({ action: "revoke", id: grant!.id });
    await expect(desktop.getByLabel("Active host")).toHaveValue("");
    await expect(desktop.getByText("Access ended", { exact: true })).toBeVisible();
    await expect(desktop.locator(".host-error")).toHaveCount(0);
    await expect(desktop.locator(".host-ended")).toHaveCount(0, { timeout: 12000 });
    await button(desktop, "Settings").click();
  } finally {
    await studio.dispose();
  }
});

for (const via of ["thread", "picker"]) {
  test(`opening an unread thread on a fresh link via the ${via} marks it read on the sharing host`, async ({
    workspace,
  }) => {
    const studio = await openLinkedHost("studio", workspace.dir);
    try {
      const { desktop, close } = await openPairingHost({
        open: (script, env) => workspace.open(script, { ...env, TUKI_LINKED_HOSTS: "1" }),
      });
      try {
        const threadId = studio.owner.views[0].selected;
        const child = () =>
          studio.owner.views
            .flatMap((view) => Object.values(view.threads ?? {}))
            .findLast((row) => row?.parentId === threadId);
        await studio.owner.request({
          type: "thread",
          threadId,
          action: { type: "submit", text: "delegate" },
        });
        await expect.poll(() => child()?.unread).toBe(true);
        const invitation = await studio.invite({ action: "inviteControl" });
        await button(desktop, "Settings").click();
        await desktop.getByRole("button", { name: "Clients", exact: true }).click();
        await desktop.getByLabel("Private host link").fill(invitation);
        await button(desktop, "Link host").click();
        await expect(button(desktop, "Unlink")).toBeVisible();
        await button(desktop, "Close settings").click();
        const list = desktop.getByRole("region", { name: "studio · Control" });
        const row = list.getByRole("button", { name: child()!.title });
        await expect(row).toBeVisible();
        expect(child()?.unread).toBe(true);
        if (via === "picker") {
          // Restore the unread child, even when the parent was updated more recently.
          const picker = desktop.getByLabel("Active host");
          if (process.platform === "win32" || process.platform === "darwin") {
            await expect(picker).toHaveCSS("app-region", "no-drag");
          }
          const host = await picker.getByRole("option", { name: /studio/ }).getAttribute("value");
          const childId = studio.owner.views
            .flatMap((view) => Object.entries(view.threads ?? {}))
            .find(([, summary]) => summary?.parentId === threadId)![0];
          await desktop.evaluate(([host, id]) => sessionStorage.setItem(host + ":lastThread", id), [
            host!,
            childId,
          ] as const);
          await picker.selectOption(host!);
        } else {
          await row.click();
        }
        await expect(desktop.getByLabel("Active host")).not.toHaveValue("");
        await expect.poll(() => child()?.unread).toBe(false);
      } finally {
        await close();
      }
    } finally {
      await studio.dispose();
    }
  });
}

test("The thread list follows a linked request across access changes and reconnects", async ({
  workspace,
  context,
  page,
  pairPhone,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 640 });
  try {
    const { desktop } = await pairPhone(phone, { env: { TUKI_LINKED_HOSTS: "1" } });

    const threadId = studio.owner.views[0].selected;
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "approval" },
    });
    const viewers = [desktop, page, phone];
    const studioRows = (client: typeof page) =>
      client.locator(".linked-projects").filter({ hasText: /studio/i });
    const link = async (control: boolean) => {
      await button(desktop, "Settings").click();
      await desktop.getByRole("button", { name: "Clients", exact: true }).click();
      if (control) {
        await button(desktop, "Unlink").click();
        await button(desktop, "Confirm unlink").click();
        await expect(button(desktop, "Unlink")).toHaveCount(0);
      }
      const invitation = await studio.invite({
        action: control ? "inviteControl" : "invite",
      });
      await desktop.getByLabel("Private host link").fill(invitation);
      await button(desktop, "Link host").click();
      await expect(button(desktop, "Unlink")).toBeVisible();
      await button(desktop, "Close settings").click();
    };
    await link(false);
    await button(phone, "Threads").click();
    for (const client of viewers) {
      await expect(
        client.locator(".linked-thread").filter({ hasText: "Needs attention" }),
      ).toBeVisible();
      await expect(studioRows(client)).toContainText("View only");
      await expect(studioRows(client).getByRole("button")).toHaveCount(0);
    }
    await link(true);
    for (const client of viewers) {
      await studioRows(client)
        .getByRole("button", { name: /approval/i })
        .click();
      await expect(client.locator(".approval-host")).toContainText("studio");
      await expect(button(client, "Allow once")).toBeVisible();
    }
    await desktop.getByLabel("Active host").selectOption({ index: 0 });
    await expect(studioRows(desktop)).toContainText("Needs attention");
    await button(phone, "Allow once").click();
    await expect(studioRows(desktop)).not.toContainText("Needs attention");
    await expect(phone.locator(".message.agent").last()).toContainText("Permission: once");
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "disconnect mid-answer" },
    });
    const failed = studioRows(desktop).getByRole("button", { name: /Turn failed/ });
    await expect(failed).toBeVisible();
    await failed.click();
    await expect(desktop.getByText("Partial reply before disconnect")).toBeVisible();
    await desktop.getByLabel("Active host").selectOption({ index: 0 });
    await studio.stop();
    await expect(studioRows(desktop)).toContainText("Offline");
    await studio.start();
    await expect(studioRows(desktop)).toContainText("Control");
  } finally {
    await phone.close();
    await studio.dispose();
  }
});

test("an offline host keeps its own review comments available for recovery", async ({
  workspace,
  page,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  try {
    const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
    const threadId = studio.owner.views[0].selected;
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "publish checklist" },
    });
    await desktop.evaluate(
      (thread) =>
        window.tuki.remote.request({
          type: "importThread",
          data: { thread, entries: [], usage: [] },
        }),
      {
        id: threadId,
        title: "Local work",
        workspace: workspace.dir,
        provider: "claude",
        updated: Date.now(),
      },
    );
    const localThread = desktop.locator(".thread-name").filter({ hasText: "Local work" });
    await localThread.click();
    await expect(localThread).toHaveAttribute("aria-current", "page");
    const local = desktop.getByRole("textbox", { name: "Message", exact: true });
    await local.fill("publish checklist");
    await expect(button(desktop, "Send message")).toBeEnabled();
    await local.press("Enter");
    const comment = async (text: string) => {
      await button(desktop, "Comment on step 2").click();
      await desktop.getByLabel("Comment", { exact: true }).fill(text);
      await button(desktop, "Add comment").click();
    };
    await comment("Review at home");
    const invitation = await studio.invite({ action: "inviteControl" });
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel(/This host.s name/).fill("Desk");
    await button(desktop, "Save name").click();
    await expect(button(desktop, "Save name")).toBeDisabled();
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await button(desktop, "Close settings").click();
    const picker = desktop.getByLabel("Active host");
    await expect(picker.getByRole("option", { name: "studio", exact: true })).toBeEnabled();
    await picker.selectOption({ label: "studio" });
    await expect(picker).not.toHaveValue("");
    await expect(button(desktop, "Unsaved edits")).toHaveCount(0);
    await comment("Review in studio");
    await picker.selectOption({ index: 0 });
    await expect(picker).toHaveValue("");
    await studio.stop();
    await button(desktop, "Unsaved edits · studio").click();
    const recovered = desktop.getByRole("dialog").getByRole("textbox");
    await expect(recovered).toHaveValue(/Review in studio/);
    await desktop
      .getByRole("button", {
        name: /Discard local copy.*studio.*Plan comments.*source unavailable/,
      })
      .click();
    await button(desktop, "Discard changes").click();
    await expect(button(desktop, "Unsaved edits · studio")).toHaveCount(0);
    await button(desktop, "Unsaved edits").click();
    await expect(recovered).toHaveValue(/Review at home/);
    await expect(page.getByRole("button", { name: /Unsaved edits/ })).toHaveCount(0);
  } finally {
    await studio.dispose();
  }
});

test("switching hosts leaves drafts and pending approvals on their own computer", async ({
  workspace,
  context,
  page,
  pairPhone,
}) => {
  const watches: (string | null)[] = [];
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload !== "string" || !payload.includes('"watchThread"')) return;
      const { command } = JSON.parse(payload);
      if (command?.type === "watchThread") watches.push(command.threadId);
    });
  });
  const studio = await openLinkedHost("studio", workspace.dir);
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 640 });
  try {
    const { desktop } = await pairPhone(phone, { env: { TUKI_LINKED_HOSTS: "1" } });

    const threadId = studio.owner.views[0].selected;
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "approval" },
    });
    const invitation = await studio.invite({ action: "inviteControl" });
    const local = desktop.getByRole("textbox", { name: "Message", exact: true });
    await local.fill("Local trail");
    await local.press("Enter");
    await expect(desktop.locator(".message.agent").last()).toContainText("Received: Local trail");
    await button(desktop, "New thread in No Project").click();
    await expect(desktop.locator(".crumb strong")).toHaveText("New thread");
    await local.fill("Local bridge");
    await local.press("Enter");
    await expect(desktop.locator(".message.agent").last()).toContainText("Received: Local bridge");
    await desktop.locator(".thread-name").filter({ hasText: "Local trail" }).click();
    await expect(desktop.locator(".crumb strong")).toHaveText("Local trail");
    await local.fill("Stay on Desk");
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Clients", exact: true }).click();
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await expect(button(desktop, "Unlink")).toBeVisible();
    await button(desktop, "Close settings").click();
    await button(desktop, "Terminal").click();
    await runShellCommand(desktop, "echo shell-before-switch");
    const output = desktop.locator(".xterm-rows").first();
    await expect(output).toContainText("shell-before-switch");
    await button(desktop, "Terminal").click();
    await button(page, "Side chats").click();
    await page.getByRole("menuitem", { name: "New side chat" }).click();
    await expect.poll(() => watches.at(-1)).toEqual(expect.any(String));
    await page.getByRole("textbox", { name: "Side message" }).fill("Check the return route");
    await button(phone, "Threads").click();
    await expect(phone.getByRole("region", { name: "studio · Control" })).toContainText(
      "Needs attention",
    );
    for (const client of [desktop, page, phone]) {
      const list = client.getByRole("region", { name: "studio · Control" });
      await list.getByRole("button", { name: /approval/i }).click();
      await expect(client.locator(".approval-host")).toContainText("studio · " + studio.remote);
      await expect(button(client, "Allow once")).toBeVisible();
    }
    await expect.poll(() => watches.at(-1)).toBeNull();
    await button(desktop, "Thread menu").click();
    await expect(desktop.getByRole("menuitem", { name: "Rename thread" })).toBeVisible();
    await expect(desktop.getByRole("menuitem", { name: "Previous thread" })).toHaveCount(0);
    await desktop.keyboard.press("Escape");
    const localChats = desktop.getByRole("group", { name: "Side chats for Local trail" });
    await localChats.getByRole("button", { name: /Side chat/ }).click();
    await expect(desktop.locator(".center .crumb strong")).toHaveText("Local trail");
    await expect(desktop.getByRole("textbox", { name: "Side message" })).toHaveValue(
      "Check the return route",
    );
    await expect(local).toHaveValue("Stay on Desk");
    await desktop.keyboard.press("Control+Tab");
    await expect(desktop.locator(".crumb strong")).toHaveText("Local bridge");
    await desktop.keyboard.press("Control+Tab");
    await expect(local).toHaveValue("Stay on Desk");
    await button(desktop, "Terminal").click();
    await expect(output).toContainText("shell-before-switch");
    await runShellCommand(desktop, "echo shell-after-switch");
    await expect(output).toContainText("shell-after-switch");
    await button(desktop, "Terminal").click();
    await expect(button(desktop, "Allow once")).toHaveCount(0);
    // Returning home remounts the workspace, but the disconnect belongs to the device.
    const held = Promise.withResolvers<void>();
    await phone.route("**/pair", async (route) => {
      await held.promise;
      await route.abort();
    });
    await button(phone, "Thread options").click();
    await button(phone, "Disconnect this device").click();
    await button(phone, "Disconnect").click();
    await expect(button(phone, "Disconnecting…")).toBeDisabled();
    await phone.evaluate(() => window.dispatchEvent(new Event("tuki-show-chat")));
    held.resolve();
    await expect(phone.getByLabel("Active host")).toHaveValue("");
    await expect(button(phone, "Try again")).toBeEnabled();
    await button(phone, "Cancel").click();
    await expect(phone.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "Stay on Desk",
    );
    await phone.getByLabel("Active host").selectOption({ index: 1 });
    await button(phone, "Allow once").click();
    for (const client of [phone, page])
      await expect(client.locator(".message.agent").last()).toContainText("Permission: once");
    await desktop.getByLabel("Active host").selectOption({ index: 1 });
    await expect(desktop.locator(".message.agent").last()).toContainText("Permission: once");
    // Opening an alert for the current thread must reveal the conversation
    // even when there is no selection change to dismiss a compact panel.
    const originalSize = page.viewportSize()!;
    await page.setViewportSize({ width: 640, height: 720 });
    await button(page, "Toggle sidebar").click();
    await button(phone, "Threads").click();
    for (const client of [page, phone]) {
      await expect(client.getByRole("textbox", { name: "Message", exact: true })).toBeHidden();
      await client.evaluate(() => localStorage.setItem("tuki.notifications", "attention"));
      await expect(client.getByText("1 waiting", { exact: true })).toHaveCount(0);
    }
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "approval" },
    });
    for (const client of [page, phone]) {
      await button(client, "Open thread").click();
      await expect(button(client, "Allow once")).toBeVisible();
      await expect(client.locator(".approval-host")).toContainText("studio");
    }
    await button(phone, "Allow once").click();
    await expect(button(desktop, "Allow once")).toHaveCount(0);
    // A different host can have a saved panel that would cover the alert's destination.
    await page.setViewportSize(originalSize);
    await button(page, "Open thread sidebar").click();
    await expect(page.getByRole("region", { name: "Thread details" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Agent access" })).toHaveCount(0);
    await page.getByLabel("Active host").selectOption({ index: 0 });
    await expect(page.getByLabel("Active host")).toHaveValue("");
    await expect(page.getByText("1 waiting", { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 640, height: 720 });
    await studio.owner.request({
      type: "thread",
      threadId,
      action: { type: "submit", text: "approval" },
    });
    await button(page, "Open thread").click();
    await expect(page.getByLabel("Active host")).not.toHaveValue("");
    await expect(button(page, "Allow once")).toBeVisible();
    const activeHost = await page.getByLabel("Active host").inputValue();
    const saved = await page.evaluate(
      ([host, id]) => JSON.parse(sessionStorage.getItem(host + ":panelTabs")!)[id],
      [activeHost, threadId] as const,
    );
    expect(saved.tabs).toContain("details");
    await button(page, "Allow once").click();
    await expect(button(desktop, "Allow once")).toHaveCount(0);
    await page.setViewportSize(originalSize);
    const exported = join(workspace.dir, "studio.md");
    await workspace.application.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, exported);
    await button(desktop, "Thread menu").click();
    await desktop.getByRole("menuitem", { name: "Export Markdown" }).click();
    await expect
      .poll(() => readFile(exported, "utf8").catch(() => ""))
      .toContain("Permission: once");
    const [grant] = (await studio.manage({ action: "list" })).grants;
    await studio.manage({ action: "revoke", id: grant!.id });
    for (const client of [desktop, page, phone]) {
      await expect(client.getByLabel("Active host")).toHaveValue("");
      await expect(client.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
        "Stay on Desk",
      );
    }
  } finally {
    await phone.close();
    await studio.dispose();
  }
});

test("a desktop with client management can pair and revoke on the selected linked host", async ({
  workspace,
}) => {
  const studio = await openLinkedHost("studio", workspace.dir);
  try {
    const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
    await button(desktop, "Settings").click();
    await button(desktop, "Clients").click();
    await desktop.getByLabel("This host’s name").fill("Desk");
    await button(desktop, "Save name").click();
    const origin = "https://studio.example.org";
    const invitation = await studio.invite({ action: "inviteManager", control: false });
    await desktop.getByLabel("Private host link").fill(invitation);
    await button(desktop, "Link host").click();
    await button(desktop, "Manage clients").click();
    await button(desktop, "Pair web browser").click();
    await expect(
      desktop.getByRole("img", { name: "Private workspace pairing code" }),
    ).toBeVisible();
    const link = new URL(await copyPairingLink(desktop));
    expect(link.origin).toBe(origin);
    const paired = await fetch(studio.remote + "/pair", {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify({ version: 1, pair: link.hash.slice(6), name: "Field browser" }),
    });
    expect(paired.status).toBe(204);
    const linked = desktop.locator(".linked-settings");
    await linked.getByRole("button", { name: "Refresh devices" }).click();
    await expect(linked.getByText("Field browser")).toBeVisible();
    await linked.getByRole("button", { name: "Revoke", exact: true }).click();
    await linked.getByRole("button", { name: "Confirm revoke" }).click();
    await expect(linked.getByText("Field browser")).toHaveCount(0);
    expect((await studio.owner.request({ type: "phones", action: "list" })).devices).toEqual([]);
  } finally {
    await studio.dispose();
  }
});
