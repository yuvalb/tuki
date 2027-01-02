import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { openThreadActions } from "../fixtures/desktop.ts";
import { button, test } from "../fixtures/phone-browser.ts";

async function edit(page: Page, current: string, title: string) {
  await openThreadActions(page, current);
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
  const input = page.getByRole("textbox", { name: "Thread title" });
  await expect(input).toHaveValue(current);
  await input.fill(title);
}

test("a stale rename keeps the draft and never reaches the agent", async ({
  workspace,
  page,
  browser,
  pairPhone,
}) => {
  let paused = false;
  const held: (() => void)[] = [];
  const submitted: string[] = [];
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const action = JSON.parse(String(frame)).command?.action;
      if (action?.type === "renameThread") submitted.push(action.expectedTitle);
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (paused && !JSON.parse(String(frame)).error) held.push(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  const phone = await browser.newPage({
    ignoreHTTPSErrors: true,
    viewport: { width: 390, height: 844 },
  });
  const { desktop } = await pairPhone(phone);
  try {
    const log = join(workspace.dir, "titles.jsonl");
    await writeFile(log, "");
    const titles = () => readFile(log, "utf8");
    const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
    await prompt.fill("Map colors");
    await prompt.press("Enter");
    await expect(desktop.getByText("Received: Map colors")).toBeVisible();
    const phoneTitle = phone.locator(".phone-title strong");
    await expect(phoneTitle).toHaveText("Map colors");
    const dialog = page.getByRole("dialog", { name: "Rename thread" });
    const input = dialog.getByRole("textbox");
    const save = button(page, "Save");
    await edit(page, "Map colors", "Gold");
    await edit(desktop, "Map colors", "Green");
    await button(desktop, "Save").click();
    await expect(phoneTitle).toHaveText("Green");
    await expect.poll(titles).toBe('"Green"\n');
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("Green");
    await expect(input).toHaveValue("Gold");
    await expect(save).toBeDisabled();
    await input.press("Enter");
    await button(page, "Cancel").click();
    await button(page, "Discard changes").click();
    await expect(dialog).toBeHidden();
    expect(submitted).toEqual([]);

    await edit(page, "Green", "Gold");
    paused = true;
    await edit(desktop, "Green", "Blue");
    await button(desktop, "Save").click();
    await expect(phoneTitle).toHaveText("Blue");
    await save.click();
    await expect(alert).toContainText("The thread title changed");
    await expect(input).toHaveValue("Gold");
    expect(submitted).toEqual(["Green"]);
    paused = false;
    for (const deliver of held.splice(0)) deliver();
    await expect(alert).toContainText("Blue");
    await expect(save).toBeDisabled();
    await button(page, "Keep editing").click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("Gold");
    await prompt.fill("Keep this draft");
    await expect(
      page.getByRole("textbox", { name: "Message", exact: true, includeHidden: true }),
    ).toHaveValue("Keep this draft");
    await save.click();
    await expect(dialog).toBeHidden();
    await expect(phoneTitle).toHaveText("Gold");
    await expect(desktop.locator(".center .crumb strong")).toHaveText("Gold");
    await expect.poll(titles).toBe('"Green"\n"Blue"\n"Gold"\n');
    expect(submitted).toEqual(["Green", "Blue"]);
    await page.reload();
    await expect(page.locator(".center .crumb strong")).toHaveText("Gold");
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "Keep this draft",
    );
    await expect(page.getByText(/Could not confirm the session title change/)).toHaveCount(0);
  } finally {
    await phone.close();
  }
});
