import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true });

test("open the same side chat request from desktop, web and the paired phone", async ({
  context,
  page: web,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 640 });
  const { desktop } = await pairPhone(phone);

  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("/side approval");
  await message.press("Enter");
  await expect(
    desktop.locator(".side-view").getByRole("button", { name: "Allow once" }),
  ).toBeVisible();
  // A small display clamps the window, and the open side chat then covers the thread list.
  await desktop.setViewportSize({ width: 1280, height: 720 });
  await button(phone, "Threads").click();
  for (const page of [web, desktop, phone]) {
    const row = page
      .locator(".sidebar .thread-name, .phone-threads button")
      .filter({ hasText: "approval" });
    await expect(row).toHaveAccessibleName(/Needs attention/);
    await row.click();
    await expect(page.locator(".side-origin")).toContainText("Started from");
    await expect(button(page, "Allow once")).toBeVisible();
  }
  await button(phone, "Allow once").click();
  for (const page of [web, desktop, phone]) {
    await expect(page.locator(".message.agent").last()).toContainText("Permission: once");
    await expect(button(page, "Allow once")).toHaveCount(0);
  }
});

test("answer one project from a phone and keep the other request live across reload", async ({
  workspace,
  context,
  page: web,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 640 });
  const { desktop } = await pairPhone(phone);
  const pending = (page: Page) =>
    page
      .getByRole("button", { name: /Needs attention/ })
      .and(page.locator(".sidebar .thread-name, .phone-threads button"));
  const request = async () => {
    await desktop.getByRole("textbox", { name: "Message", exact: true }).fill("approval");
    await button(desktop, "Send message").click();
    await expect(button(desktop, "Allow once")).toBeVisible();
  };

  await request();
  await button(phone, "Thread options").click();
  await button(phone, "Mark as unread").click();
  await expect(desktop.locator(".thread-name").getByLabel("Unread")).toBeVisible();
  await button(phone, "Mark as read").click();
  await expect(desktop.locator(".thread-name").getByLabel("Unread")).toHaveCount(0);
  await button(phone, "Mark as unread").click();
  await button(phone, "Back to chat").click();
  await button(desktop, "Thread menu").click();
  for (const action of ["Settle", "Archive", "Delete"])
    await expect(desktop.getByRole("menuitem", { name: action, exact: true })).toBeDisabled();
  await desktop.keyboard.press("Escape");
  await desktop.keyboard.press("Control+k");
  for (const action of ["Settle", "Archive", "Delete"]) {
    await desktop.getByRole("combobox", { name: "Commands and threads" }).fill(action);
    await expect(desktop.getByRole("option", { name: action, exact: true })).toBeDisabled();
  }
  await desktop.keyboard.press("Escape");
  await button(desktop, "New project").click();
  await desktop.getByRole("textbox", { name: "Project name" }).fill("Notebook");
  await button(desktop, "Create project").click();
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await request();
  await button(phone, "Threads").click();
  for (const page of [desktop, web, phone]) {
    await expect(pending(page)).toHaveCount(2);
    await expect(page.locator(".project-list, .phone-list").first()).toContainText(
      basename(workspace.dir),
    );
  }
  await button(desktop, "Mark all as read").click();
  await expect(button(phone, "Mark all as read")).toHaveCount(0);
  await expect(pending(desktop)).toHaveCount(2);
  await desktop.keyboard.press("Control+Shift+Period");
  await expect(desktop.locator(".center .crumb span")).toHaveText(basename(workspace.dir));
  await desktop.keyboard.press("Control+Shift+Period");
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await desktop.keyboard.press("Control+Slash");
  await desktop.getByRole("button", { name: /Change Next waiting thread/ }).click();
  await desktop.getByLabel("Record shortcut").press("Control+Shift+KeyA");
  await desktop.getByRole("button", { name: "Save", exact: true }).click();
  await desktop.keyboard.press("Escape");
  await desktop.keyboard.press("Control+k");
  await desktop.getByRole("combobox", { name: "Commands and threads" }).fill("Next waiting thread");
  await expect(
    desktop.getByRole("option", { name: /Next waiting thread/ }).locator("kbd"),
  ).toHaveText(/(?:Ctrl Shift |⇧⌘)A/);
  await desktop.keyboard.press("Escape");
  await desktop.keyboard.press("Control+Shift+KeyA");
  await expect(desktop.locator(".center .crumb span")).toHaveText(basename(workspace.dir));
  await desktop.keyboard.press("Control+Shift+KeyA");
  await expect(desktop.locator(".center .crumb span")).toHaveText("Notebook");
  await pending(phone).filter({ hasText: "Notebook" }).click();
  await expect(phone.locator(".phone-title small")).toHaveText("Notebook");
  await expect(button(desktop, "Allow once")).toBeVisible();
  await button(phone, "Allow once").click();
  await expect(desktop.locator(".message.agent").last()).toContainText("Permission: once");
  await button(phone, "Threads").click();
  await expect(phone.getByRole("searchbox")).toBeVisible();
  for (const page of [desktop, web, phone]) {
    await expect(pending(page)).toHaveCount(1);
    await expect(page.locator(".project-list, .phone-list").first()).toContainText(
      basename(workspace.dir),
    );
  }
  await phone.reload();
  await button(phone, "Threads").click();
  await expect(pending(phone)).toContainText(basename(workspace.dir));
  await pending(desktop).click();
  await expect(button(desktop, "Allow once")).toBeVisible();
  await button(web, "Allow once").click();
  for (const page of [desktop, web, phone]) {
    await expect(pending(page)).toHaveCount(0);
    await expect(button(page, "Allow once")).toHaveCount(0);
  }
});
