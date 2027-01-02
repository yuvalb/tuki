import { expect, type Page } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const modes = (page: Page) => page.getByRole("group", { name: "Streaming mode" });
const answers = (page: Page) => page.locator(".message.agent");
async function choose(page: Page, name: string) {
  await page.keyboard.press("Control+,");
  const choice = modes(page).getByRole("button", { name });
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(modes(page)).toBeHidden();
}

async function send(page: Page, text: string) {
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill(text);
  await input.press("Enter");
  await expect(page.locator(".composer .stop")).toBeVisible();
}

test("a partial reply follows this viewer's mode across tools, switching and reconnect", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const gates = ["line", "paragraph", "report"].map((name) => join(workspace.dir, ".hold-" + name));
  const release = (index: number) => rm(gates[index]!, { force: true });
  await Promise.all(gates.map((file) => writeFile(file, "")));
  try {
    await choose(desktop, "Tokens");
    await send(desktop, "Summarize the trail report");
    await expect(answers(desktop)).toContainText("bridge repairs");
    await expect(page.locator(".composer .stop")).toBeVisible();
    await expect(answers(page)).toHaveCount(0);
    await release(0);
    await expect(answers(desktop)).toContainText("best time");
    await expect(answers(page).locator("strong")).toHaveText("north trail");
    await expect(answers(page)).not.toContainText("best time");
    await page.keyboard.press("Control+f");
    await page.getByRole("searchbox", { name: "Find in thread" }).fill("best time");
    await expect(page.locator(".thread-find output")).toHaveText("No matches");
    await page.keyboard.press("Escape");
    await choose(page, "Messages");
    await expect(answers(page)).toHaveCount(0);
    await release(1);
    await expect(page.getByText("Check sunrise")).toBeVisible();
    await expect(answers(desktop)).toContainText("just before sunrise.");
    await page.reload();
    await expect(page.getByText("Check sunrise")).toBeVisible();
    await expect(answers(page)).toHaveCount(0);
    await choose(page, "Tokens");
    await expect(answers(page)).toContainText("just before sunrise.");
    await choose(page, "Paragraphs");
    await expect(answers(page)).toContainText("bridge repairs");
    await expect(answers(page)).not.toContainText("best time");
    await choose(page, "Messages");
    await expect(answers(page)).toHaveCount(0);
    await release(2);
    const expected = [
      "The north trail is open. The bridge repairs are complete.",
      "The best time to start is just before sunrise.",
    ];
    await expect(answers(page).locator("p")).toHaveText(expected);
    await page.reload();
    await expect(answers(page).locator("p")).toHaveText(expected);
  } finally {
    await Promise.all(gates.map((_, i) => release(i)));
  }
});

test("Messages keeps approvals actionable and releases partial text on stop and failure", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await choose(page, "Messages");
  await choose(desktop, "Tokens");
  await send(desktop, "approval mid-answer");
  await expect(answers(desktop)).toContainText("Checking the trail");
  const allow = button(page, "Allow once");
  await expect(allow).toBeVisible();
  await expect(answers(page)).toHaveCount(0);
  await allow.click();
  await expect(answers(page).last()).toContainText("Permission: once");
  await send(desktop, "stop mid-answer");
  await expect(answers(desktop).last()).toContainText("Partial reply before stopping");
  await expect(page.getByText("Check files")).toBeVisible();
  await expect(answers(page).last()).toContainText("Permission: once");
  await page.locator(".composer .stop").click();
  await expect(answers(page).last()).toContainText("Partial reply before stopping");
  const gate = join(workspace.dir, ".hold-disconnect");
  await writeFile(gate, "");
  try {
    await send(desktop, "disconnect mid-answer");
    await expect(answers(desktop).last()).toContainText("Partial reply before disconnect");
    await expect(answers(page).last()).toContainText("Partial reply before stopping");
  } finally {
    await rm(gate);
  }
  await expect(answers(page).last()).toContainText("Partial reply before disconnect");
});

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 720 } });
  test("changing mode on a phone leaves desktop streaming unchanged", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);
    const gate = join(workspace.dir, ".hold-body");
    try {
      await writeFile(gate, "");
      await choose(desktop, "Tokens");
      await send(desktop, "Stream after many tools");
      await expect(answers(desktop)).toContainText("function example");
      // A fresh phone receives only the newest 100 entries, without the prompt.
      await phone.reload();
      await expect(phone.locator(".composer .stop")).toBeVisible();
      await expect(button(phone, "Load earlier messages")).toBeAttached();
      await expect(answers(phone)).toHaveCount(0);
      await button(phone, "Thread options").tap();
      await expect(
        modes(phone).getByRole("button", { name: "Paragraphs", pressed: true }),
      ).toBeVisible();
      await modes(phone).getByRole("button", { name: "Tokens" }).tap();
      await button(phone, "Back to chat").tap();
      await expect(answers(phone)).toContainText("function example");
      await button(phone, "Thread options").tap();
      await modes(phone).getByRole("button", { name: "Messages" }).tap();
      await button(phone, "Back to chat").tap();
      await expect(answers(phone)).toHaveCount(0);
      await expect(answers(desktop)).toContainText("function example");
      await rm(gate);
      await expect(answers(phone)).toContainText("Finished streaming.");
      await expect(answers(phone).locator("pre")).toHaveCount(1);
    } finally {
      await rm(gate, { force: true });
    }
  });
});
