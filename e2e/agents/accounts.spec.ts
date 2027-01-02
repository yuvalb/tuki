import { type Locator, type Page, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/phone-browser.ts";
import { shownPath } from "../fixtures/scripted-workspace.ts";

const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });
const card = (page: Page, name = "Claude Code") => page.getByRole("region", { name, exact: true });
const headerAccount = (page: Page) =>
  page.locator(".center .topbar").getByRole("group", { name: "Thread account" });
const account = (page: Page, name: string) =>
  card(page)
    .getByRole("listitem")
    .filter({ has: button(page, "Manage " + name) });

async function openProviders(page: Page) {
  await page.keyboard.press("Control+Comma");
  await button(page, "Providers & accounts").click();
  await expect(card(page)).toBeVisible();
}
async function openAddAccount(page: Page) {
  await button(card(page), "Add account").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("Add a Claude Code account");
  return dialog;
}
async function manage(page: Page, name: string, item: string) {
  await button(card(page), "Manage " + name).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
async function send(page: Page, text: string) {
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill(text);
  await prompt.press("Enter");
}

test("a second account signs in, runs in its own folder and is removed without touching the first", async ({
  page: web,
  workspace,
}) => {
  let desktop = await workspace.open(peer);
  await expect(button(desktop, /^Select model, Claude Code(,|$)/)).toBeVisible();
  await expect(headerAccount(desktop)).toHaveCount(0);
  await openProviders(desktop);

  // Cancelling creates nothing.
  const dialog = await openAddAccount(desktop);
  await expect(dialog.getByRole("button", { name: "Add and sign in" })).toBeDisabled();
  await dialog.getByLabel("Name").fill("Work");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card(desktop).getByRole("listitem")).toHaveCount(1);

  await openAddAccount(desktop);
  await dialog.getByLabel("Name").fill("Work");
  await dialog.getByRole("button", { name: "Add and sign in" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Claude Code · Work account");
  await dialog.getByRole("button", { name: "Sign in via terminal" }).click();
  const terminal = dialog.locator(".xterm-rows");
  await expect(terminal).toContainText("ACP login terminal ready");
  await desktop.keyboard.type("account work@example.com");
  await desktop.keyboard.press("Enter");
  await expect(terminal).toContainText("Test account saved");
  // Closing the dialog from the terminal returns to the account and its new sign-in.
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog.getByText(/work@example\.com/)).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(account(desktop, "Work")).toContainText("work@example.com");
  await expect(account(desktop, "Default")).not.toContainText("work@example.com");

  const base = join(await realpath(join(workspace.dir, "profile")), "agent-accounts");
  const [id] = await readdir(base);
  const folder = join(base, id!);
  expect(JSON.parse(await readFile(join(folder, "sign-in.json"), "utf8"))).toMatchObject({
    email: "work@example.com",
  });

  await expect(card(desktop).getByRole("button", { name: /^New thread/ })).toHaveCount(0);
  await desktop.keyboard.press("Escape");
  await desktop.keyboard.press("Control+k");
  await desktop.getByRole("combobox").fill("New Claude Code · Work thread");
  await desktop.getByRole("option", { name: /New Claude Code · Work thread/ }).click();
  await expect(headerAccount(desktop)).toHaveText("Work");
  if (process.platform === "win32" || process.platform === "darwin") {
    await expect(headerAccount(desktop)).toHaveCSS("app-region", "no-drag");
  }
  await expect(button(desktop, /^Select model, Claude Code · Work(,|$)/)).toBeVisible();
  await send(desktop, "report account folder");
  await expect(
    desktop.getByText("Account folder: " + shownPath(folder), { exact: true }),
  ).toBeVisible();

  // The browser shows and uses the account. Adding and removing stay in Electron.
  await web
    .getByRole("button", { name: /report account folder/ })
    .first()
    .click();
  await expect(
    web.getByText("Account folder: " + shownPath(folder), { exact: true }),
  ).toBeVisible();
  await expect(headerAccount(web)).toHaveText("Work");
  await expect(button(web, /^Select model, Claude Code · Work(,|$)/)).toBeVisible();
  await openProviders(web);
  await expect(account(web, "Work")).toContainText("work@example.com");
  await expect(button(web, "Add account")).toHaveCount(0);
  await button(card(web), "Manage Work").click();
  await expect(web.getByRole("dialog")).toBeVisible();
  await expect(web.getByRole("menuitem", { name: "Remove account" })).toHaveCount(0);
  await web.keyboard.press("Escape");
  await expect(web.getByRole("dialog")).toHaveCount(0);

  await openProviders(desktop);
  await manage(desktop, "Work", "Rename");
  await dialog.getByLabel("Name").fill("Studio");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(account(web, "Studio")).toBeVisible();
  await web.keyboard.press("Escape");
  await expect(headerAccount(web)).toBeVisible();
  await expect(headerAccount(web)).toHaveText("Studio");

  await workspace.close();
  desktop = await workspace.open(peer);
  await expect(headerAccount(desktop)).toHaveText("Studio");
  await expect(button(desktop, /^Select model, Claude Code · Studio(,|$)/)).toBeVisible();
  await send(desktop, "report account folder");
  await expect(
    desktop.getByText("Account folder: " + shownPath(folder), { exact: true }),
  ).toHaveCount(2);
  // A restart would continue an unfinished turn and keep the account in use.
  await expect(button(desktop, "Send message")).toBeVisible();

  await openProviders(desktop);
  await expect(account(desktop, "Studio")).toContainText("work@example.com");
  await button(card(desktop), "Manage Studio").click();
  await expect(desktop.getByRole("menuitem", { name: "Disconnect to remove" })).toBeDisabled();
  await workspace.close();
  desktop = await workspace.open(peer);

  await openProviders(desktop);
  await manage(desktop, "Studio", "Remove account");
  const removal = desktop.getByRole("dialog");
  await removal.getByRole("checkbox", { name: /Also delete its folder/ }).check();
  await removal.getByRole("button", { name: "Remove account" }).click();
  await expect(card(desktop).getByRole("listitem")).toHaveCount(1);
  await expect.poll(() => existsSync(folder)).toBe(false);
  await desktop.keyboard.press("Escape");
  await expect(
    desktop.getByText("Account folder: " + shownPath(folder), { exact: true }),
  ).toHaveCount(2);
  await expect(desktop.getByText("Select a model to start chatting.")).toBeVisible();
  await expect(headerAccount(desktop)).toHaveCount(0);
});

test.describe("Account changes on a paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 640 } });

  test("the open thread follows its first account through a rename and removal of its neighbor", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    const label = headerAccount(phone);
    await expect(label).toHaveCount(0);
    await openProviders(desktop);
    const dialog = await openAddAccount(desktop);
    await dialog.getByLabel("Name").fill("Work");
    await dialog.getByRole("button", { name: "Add and sign in" }).click();
    await expect(dialog.getByRole("heading")).toHaveText("Claude Code · Work account");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(label).toHaveText("Default");

    const codexDefault = button(card(desktop, "Codex"), "Manage Default");
    await expect(codexDefault).toBeVisible();
    await manage(desktop, "Default", "Rename");
    await dialog.getByLabel("Name").fill("Personal");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(label).toHaveText("Personal");
    await expect(codexDefault).toBeVisible();
    await expect(button(phone, "Thread options")).toBeInViewport({ ratio: 1 });

    await manage(desktop, "Work", "Remove account");
    await dialog.getByRole("button", { name: "Remove account" }).click();
    await expect(card(desktop).getByRole("listitem")).toHaveCount(1);
    await expect(label).toHaveCount(0);
    await expect(button(phone, "Thread options")).toBeVisible();
  });
});

test("an existing folder keeps its files after its account is removed", async ({ workspace }) => {
  const own = join(await realpath(workspace.dir), "studio-settings");
  await mkdir(own);
  const desktop = await workspace.open(peer);
  await workspace.application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, own);
  await openProviders(desktop);
  const dialog = await openAddAccount(desktop);
  await dialog.getByLabel("Name").fill("Studio");
  await dialog.getByRole("radio", { name: /Use a folder I already have/ }).check();
  await expect(dialog.getByRole("button", { name: "Add and sign in" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Choose folder" }).click();
  await expect(dialog.getByText(own, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Add and sign in" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Claude Code · Studio account");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await manage(desktop, "Studio", "Remove account");
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await expect(dialog.getByText("Its folder stays on this computer.")).toBeVisible();
  await dialog.getByRole("button", { name: "Remove account" }).click();
  await expect(card(desktop).getByRole("listitem")).toHaveCount(1);
  expect(existsSync(own)).toBe(true);
});
