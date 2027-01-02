import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";
import { openThreadActions } from "../fixtures/desktop.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";
import { test } from "../fixtures/scripted-workspace.ts";

test.use({ timezoneId: "America/New_York", locale: "en-US" });

async function send(page: Page, text: string) {
  const prompt = page.getByRole("textbox", { name: "Message", exact: true });
  await prompt.fill(text);
  await prompt.press("Enter");
  await expect(page.getByText("Received: " + text)).toBeVisible();
}

async function choose(page: Page, title: string, action: string) {
  await openThreadActions(page, title);
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

async function rename(page: Page, from: string, to: string) {
  await choose(page, from, "Rename");
  await page.getByLabel("Thread title").fill(to);
  await button(page, "Save").click();
  await expect(page.locator(".thread-name").getByText(to, { exact: true })).toBeVisible();
}

const year = new Date().getFullYear() + 1;
const date = year + "-04-04T11:00";

test("custom snooze keeps the reviewed thread through a delayed rename and title reuse", async ({
  workspace,
  page,
  browser,
}) => {
  let paused = false;
  const held: (() => void)[] = [];
  const attempts: string[] = [];
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const command = JSON.parse(String(frame)).command;
      if (command?.action?.type === "setOrganization") attempts.push(command.threadId);
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (paused && !JSON.parse(String(frame)).error) held.push(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  const phone = await browser.newPage({
    timezoneId: "Asia/Tokyo",
    locale: "en-US",
    ignoreHTTPSErrors: true,
    hasTouch: true,
    viewport: { width: 390, height: 780 },
  });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await send(desktop, "Orchid");
    await desktop.keyboard.press("Control+n");
    await expect(desktop.locator(".center .crumb strong")).toHaveText("New thread");
    await send(desktop, "Gold");
    await choose(page, "Orchid", "Snooze…");
    const dialog = page.getByRole("dialog", { name: "Snooze thread" });
    const input = dialog.getByLabel("Wake date and time");
    await input.fill(date);
    await rename(desktop, "Orchid", "Iris");
    await expect(dialog.getByRole("alert")).toContainText("Iris");
    await expect(button(page, "Snooze")).toBeDisabled();
    await rename(desktop, "Iris", "Orchid");
    await expect(dialog.getByRole("alert")).toContainText("“Orchid” changed");
    await expect(button(page, "Snooze")).toBeDisabled();
    await button(page, "Review changes").click();
    await expect(input).toHaveValue(date);
    await expect(button(page, "Snooze")).toBeEnabled();
    expect(attempts).toEqual([]);
    paused = true;
    await rename(desktop, "Orchid", "Plum");
    await rename(desktop, "Gold", "Orchid");
    await button(phone, "Threads").tap();
    const plum = phone.getByRole("button", { name: /Plum/ });
    const orchid = phone.getByRole("button", { name: /Orchid/ });
    await expect(plum).toBeVisible();
    await expect(orchid).toBeVisible();
    await button(page, "Snooze").click();
    await expect(dialog.getByRole("alert")).toContainText("Orchid");
    await expect(button(page, "Snooze")).toBeDisabled();
    await expect(input).toHaveValue(date);
    await expect(plum.locator("time[title]")).toHaveCount(0);
    paused = false;
    for (const deliver of held.splice(0)) deliver();
    await expect(dialog.getByRole("alert")).toContainText("Plum");
    await expect(button(page, "Snooze")).toBeDisabled();
    await expect(page.locator(".error-strip")).toHaveCount(0);
    await button(page, "Review changes").click();
    await expect(dialog).toContainText("Plum");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(date);
    expect(attempts).toHaveLength(1);
    await button(page, "Snooze").click();
    await expect(dialog).toBeHidden();
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    await button(phone, "Snoozed").tap();
    await expect(plum.locator("time")).toHaveAttribute("datetime", year + "-04-04T15:00:00.000Z");
    await expect(plum.locator("time")).toHaveText(/Apr 5, 12:00 AM/);
    await button(phone, "Snoozed").tap();
    await expect(orchid).toBeVisible();
    await expect(orchid.locator("time[title]")).toHaveCount(0);
    await page.reload();
    await button(page, "Snoozed").click();
    await expect(
      page.locator(".thread-name").filter({ hasText: "Plum" }).locator("time"),
    ).toHaveText(/Apr 4, 11:00 AM/);
  } finally {
    await phone.close();
    await close();
  }
});

test("custom snooze preserves a date across an organization change and cancel", async ({
  workspace,
  page,
}) => {
  let deliver: (() => void) | undefined;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (JSON.parse(String(frame)).command?.action?.type === "setOrganization")
        deliver = () => server.send(frame);
      else server.send(frame);
    });
  });
  const desktop = await workspace.open("agent.ts");
  await send(desktop, "Orchid");
  await choose(page, "Orchid", "Snooze…");
  const input = page.getByLabel("Wake date and time");
  await input.fill(date);
  await button(page, "Snooze").click();
  await expect.poll(() => !!deliver).toBe(true);
  await expect(input).toBeDisabled();
  await choose(desktop, "Orchid", "Snooze…");
  await button(desktop, "In 1 hour").click();
  await button(desktop, "Snoozed").click();
  // The row hides the wake time under its action button while hovered.
  await desktop.locator(".center .crumb strong").hover();
  const wake = desktop.locator(".thread-name time[title]");
  await expect(wake).toBeVisible();
  const original = await wake.getAttribute("datetime");
  deliver!();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("snoozed");
  await expect(page.locator(".error-strip")).toHaveCount(0);
  await expect(button(page, "Snooze")).toBeDisabled();
  await button(page, "Review changes").click();
  await expect(input).toHaveValue(date);
  await expect(button(page, "Snooze")).toBeEnabled();
  await page.setViewportSize({ width: 320, height: 480 });
  await expect(button(page, "Cancel")).toBeInViewport({ ratio: 1 });
  await button(page, "Cancel").click();
  await expect(input).toHaveCount(0);
  await expect(wake).toHaveAttribute("datetime", original!);
});

test("custom snooze rejects skipped local minutes and previews repeated minutes", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("agent.ts");
  await send(desktop, "Orchid");
  await choose(page, "Orchid", "Snooze…");
  const input = page.getByLabel("Wake date and time");
  const dialog = page.getByRole("dialog");
  const sunday = (month: number, start: number) =>
    String(start + ((7 - new Date(Date.UTC(year, month - 1, start)).getUTCDay()) % 7)).padStart(
      2,
      "0",
    );
  const spring = year + "-03-" + sunday(3, 8);
  const fall = year + "-11-" + sunday(11, 1);
  await input.fill("2000-01-01T12:00");
  await expect(dialog.getByRole("alert")).toContainText("future");
  await input.fill(spring + "T02:30");
  await expect(dialog.getByRole("alert")).toContainText("doesn’t exist");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(button(page, "Snooze")).toBeDisabled();
  await input.fill(spring + "T01:30");
  await expect(dialog.getByRole("status")).toContainText("GMT-05:00");
  await input.fill(spring + "T03:30");
  await expect(dialog.getByRole("status")).toContainText("GMT-04:00");
  await input.fill(fall + "T01:30");
  await expect(dialog.getByRole("status")).toContainText("first");
  await expect(dialog.getByRole("status")).toContainText("GMT-04:00");
  await button(page, "Snooze").click();
  await expect(dialog).toBeHidden();
  await button(desktop, "Snoozed").click();
  await expect(desktop.locator(".thread-name time[title]")).toHaveAttribute(
    "datetime",
    fall + "T05:30:00.000Z",
  );
});

test("the palette and menu agree, and snooze and Undo reach another viewer", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("agent.ts");
  await send(desktop, "Map the park");
  await expect(desktop.getByText("Received: Map the park")).toBeVisible();
  await desktop.getByRole("button", { name: "Thread menu", exact: true }).click();
  const menu = await desktop.getByRole("menuitem").evaluateAll((items) =>
    items.map((item) => ({
      name: item.textContent!,
      disabled: item.getAttribute("aria-disabled") === "true",
    })),
  );
  await desktop.keyboard.press("Escape");
  await desktop.keyboard.press("Control+k");
  const palette = desktop.getByRole("dialog", { name: "Commands and threads" });
  for (const item of menu) {
    await palette.getByRole("combobox").fill(item.name);
    const action = palette.getByRole("option").filter({ hasText: item.name }).first();
    if (item.disabled) await expect(action).toHaveAttribute("aria-disabled", "true");
    else await expect(action).toBeEnabled();
  }
  await palette.getByRole("combobox").fill("Snooze for 1 hour");
  await palette.getByRole("option", { name: "Snooze for 1 hour", exact: true }).click();
  const wake = page.locator(".thread-name time[title]").first();
  await expect(desktop.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Snoozed", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Snoozed", exact: true }).click();
  await expect(wake).toBeVisible();
  await desktop.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Snoozed", exact: true })).toHaveCount(0);
});

test("a project snooze keeps individual wake choices and exposes only the approval", async ({
  workspace,
  page,
  browser,
}) => {
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    hasTouch: true,
    viewport: { width: 390, height: 780 },
  });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    await send(desktop, "Review route");
    await choose(page, "Review route", "Snooze…");
    await button(page, "Until I wake it").click();
    const projects = page.getByRole("navigation", { name: "Projects", exact: true });
    const snoozed = desktop.getByRole("navigation", { name: "Snoozed", exact: true });
    await expect(button(page, "Snoozed")).toBeVisible();
    await projects
      .locator(".project")
      .filter({ has: page.locator(".project-more") })
      .first()
      .hover();
    await projects.locator(".project-more").first().click();
    await page.getByRole("menuitem", { name: "Snooze project…" }).click();
    const dialog = page.getByRole("dialog", { name: "Snooze project" });
    await dialog.getByRole("button", { name: "Until I wake it" }).click();
    await expect(dialog).toBeHidden();
    await expect(projects.locator(".project-more")).toHaveCount(0);
    await button(desktop, "Snoozed").click();
    await expect(snoozed.getByText("Review route")).toBeVisible();
    await expect(snoozed.getByText("Until I wake it", { exact: true })).toHaveCount(2);
    await button(phone, "Threads").click();
    await button(phone, "Snoozed").tap();
    await expect(phone.getByText(/Project snoozed/)).toBeVisible();
    const search = phone.getByRole("searchbox", { name: "Search threads" });
    await search.fill("No matching project");
    await expect(phone.getByText(/Project snoozed/)).toHaveCount(0);
    await search.fill(basename(workspace.dir).toUpperCase());
    await expect(phone.locator(".project-wake .app-icon")).toBeVisible();
    await search.clear();
    await expect(button(phone, "Wake now")).toHaveCount(0);
    await snoozed.locator(".project").hover();
    await snoozed.locator(".project-more").click();
    await desktop.getByRole("menuitem", { name: "New thread", exact: true }).click();
    await expect(desktop.locator(".center .crumb strong")).toHaveText("New thread");
    await send(desktop, "Check signs");
    await expect(snoozed.getByText("Check signs")).toBeVisible();
    await expect(projects.getByText("Check signs")).toHaveCount(0);
    const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
    await prompt.fill("approval");
    await prompt.press("Enter");
    await expect(projects.locator(".thread-name")).toHaveCount(1, { timeout: 15000 });
    await expect(projects.getByText("Review route")).toHaveCount(0);
    await expect(snoozed.getByRole("button", { name: "Wake now" })).toBeVisible();
    await snoozed.getByRole("button", { name: "Wake now" }).click();
    await expect(phone.getByText(/Project snoozed/)).toHaveCount(0);
    await expect(snoozed.getByText("Review route")).toBeVisible();
    await expect(snoozed.getByText("Until I wake it", { exact: true })).toHaveCount(1);
    await openThreadActions(desktop, "Review route", "Snoozed");
    await desktop.getByRole("menuitem", { name: "Wake now", exact: true }).click();
    await expect(button(page, "Snoozed")).toHaveCount(0);
    await expect(projects.getByText("Review route")).toBeVisible();
  } finally {
    await close();
    await phone.close();
  }
});
