import { openThreadActions, test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("header and sidebar share actions by mouse and keyboard", async ({
  desktop: { page, button, send },
}) => {
  await send("Review the route");
  await expect(page.getByText("Received: Review the route")).toBeVisible();
  const row = page.locator(".thread-name").filter({ hasText: "Review the route" });
  const check = async () => {
    for (const name of [
      "Labels…",
      "Pin",
      "Settle",
      "Snooze…",
      "Archive",
      "Delete",
      "New side chat",
      "Git worktrees",
      "Continue in new thread",
      "Fork agent session",
    ])
      await expect(page.getByRole("menuitem", { name, exact: true })).toBeEnabled({
        timeout: 3000,
      });
    await page.keyboard.press("Escape");
  };
  await button("Thread menu").click();
  await check();
  await row.click({ button: "right" });
  await check();
  await page.mouse.move(700, 400);
  await row.focus();
  await row.press("Shift+F10");
  await check();
  await expect(row).toBeFocused({ timeout: 2000 });
  await page.keyboard.press("Tab");
  const more = button("Actions for Review the route");
  await expect(more).toBeFocused();
  await page.keyboard.press("Enter");
  await check();
  await expect(more).toBeFocused({ timeout: 2000 });
  const project = page
    .locator(".project > button:first-child")
    .filter({ hasText: "workspace" })
    .first();
  await project.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Remove project" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.move(700, 400);
  await project.focus();
  await project.press("Shift+F10");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(project).toBeFocused({ timeout: 2000 });
  await project.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Remove project" }).click();
  await expect(page.getByRole("dialog")).toContainText("Files and worktrees stay on disk");
  await button("Cancel").click();
  await page.keyboard.press("Control+n");
  await expect(page.locator(".center .crumb strong")).toHaveText("New thread");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "New side chat" }).click();
  await expect(page.locator(".center .crumb strong")).toHaveText("Review the route");
  await expect(page.getByRole("textbox", { name: "Side message" })).toBeVisible();
});

test("closing a thread menu preserves focus that moved to the composer", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("Plan the route");
  await expect(page.getByText("Received: Plan the route")).toBeVisible();
  await openThreadActions(page, "Plan the route", "Projects");
  for (const action of ["Pin", "Unpin"]) {
    if (action === "Unpin") await button("Thread menu").click();
    // Focus the composer as soon as the menu disappears, before deferred restoration.
    await page.getByRole("menuitem", { name: action, exact: true }).evaluate((item) => {
      const observer = new MutationObserver(() => {
        if (item.isConnected) return;
        observer.disconnect();
        document.getElementById("prompt")!.focus();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      (item as HTMLElement).click();
    });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.type(action);
    await expect(prompt()).toHaveValue(action, { timeout: 2000 });
    await prompt().fill("");
  }
});

test("rename, pin, archive, restore and delete a thread without losing a second draft", async ({
  desktop: { page, button, prompt, send },
}) => {
  await send("Discuss theme");
  await expect(page.getByText("Received: Discuss theme")).toBeVisible();
  const action = async (title: string, name: string, group = "Projects") => {
    await openThreadActions(page, title, group);
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await action("Discuss theme", "Rename");
  await page.getByRole("textbox", { name: "Thread title" }).fill("Theme choices");
  await button("Save").click();
  await action("Theme choices", "Pin");
  await page.keyboard.press("Control+n");
  await expect(page.locator(".center .crumb strong")).toHaveText("New thread");
  await prompt().fill("Keep this draft");
  await action("Theme choices", "Archive");
  await button("Archive").click();
  await expect(button("Archived")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".thread-undo")).toContainText("Archived · Theme choices");
  await expect(
    page.locator(".thread-name").getByText("Theme choices", { exact: true }),
  ).toHaveCount(0);
  await button("Archived").click();
  await expect(button("Archived")).toHaveAttribute("aria-expanded", "true");
  const body = page
    .locator(".archive-section > .disclosure-body")
    .filter({ has: page.getByRole("navigation", { name: "Archived" }) });
  await expect(body).toHaveCSS("transition-duration", "0.16s");
  await button("Archived").click();
  await button("Archived").click();
  await expect(page.getByRole("navigation", { name: "Archived" })).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(body).toHaveCSS("transition-duration", "0s");
  await expect(page.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await action("Theme choices", "Restore", "Archived");
  await expect(page.getByText("No archived threads")).toBeVisible();
  await button("Archived").click();
  await expect(page.getByRole("navigation", { name: "Archived" })).toHaveCount(0);
  await action("Theme choices", "Unpin");
  await expect(page.locator(".thread-undo")).toContainText("Unpinned · Theme choices");
  await action("Theme choices", "Delete");
  await button("Delete").click();
  await expect(page.getByText("Theme choices", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("Keep this draft");
  await expect(page.getByText("Theme choices", { exact: true })).toHaveCount(0);
});

test("deleting a parent preserves a child and its draft across reload", async ({
  desktop: { page, button, prompt, send, threadAction },
}) => {
  await send("Original parent");
  await expect(page.getByText("Received: Original parent")).toBeVisible();
  await threadAction("New subthread");
  await expect(button(/^Open parent thread, .+/)).toBeVisible();
  await prompt().fill("Keep child");
  await openThreadActions(page, "Original parent");
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await button("Delete").click();
  await expect(button(/^Open parent thread, .+/)).toHaveCount(0);
  await page.reload();
  await expect(prompt()).toHaveValue("Keep child");
  await expect(button(/^Open parent thread, .+/)).toHaveCount(0);
});

test("project folds survive sidebar toggles and custom snoozes show a wake date", async ({
  desktop: { page, button, send },
}) => {
  await send("Plan the next walk");
  await expect(page.getByText("Received: Plan the next walk")).toBeVisible();
  const group = page
    .locator("section")
    .filter({ has: page.locator(".thread-name").filter({ hasText: "Plan the next walk" }) })
    .last();
  const toggle = group.locator(".project button[aria-expanded]").first();
  const title = await toggle.getAttribute("title");
  await toggle.click();
  await button("Toggle sidebar").click();
  await button("Toggle sidebar").click();
  const closed = page
    .locator(".project button[aria-expanded=false]")
    .filter({ hasNotText: "No Project" })
    .first();
  await expect(closed).toHaveAttribute("title", title!);
  await closed.click();
  await button("Thread menu").click();
  await page.getByRole("menuitem", { name: "Snooze…", exact: true }).click();
  const input = page.getByLabel("Wake date and time");
  await input.fill("2020-01-01T09:00");
  await expect(page.getByRole("alert")).toContainText("future");
  await input.fill("2035-01-15T09:00");
  await button("Snooze").click();
  await button("Snoozed").click();
  await expect(page.locator("time[title^=Wakes]")).toContainText(/Jan 15/);
});
