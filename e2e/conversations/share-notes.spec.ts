import { expectStoredText } from "../fixtures/stored-file.ts";
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

const input = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const note = (page: Page) => page.getByLabel("Message with files");
const target = (page: Page) => page.getByLabel("Destination thread");
const canLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

async function attach(page: Page, ...names: string[]) {
  await page.locator('.composer input[type="file"]').setInputFiles(
    names.map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(name),
    })),
  );
  for (const name of names) await expect(button(page, "Remove attachment, " + name)).toBeVisible();
}

async function open(page: Page) {
  await button(page, "Attach").click();
  await page.getByRole("menuitem", { name: "Share files" }).click();
  await expect(target(page)).toHaveValue("");
  await expect(note(page)).toHaveValue("");
  await target(page).selectOption({ label: "Review (Claude Code)" });
}

test("share notes stay private through file changes and thread switches", async ({
  workspace,
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { desktop } = await pairPhone(phone, {
    script: "session-options.ts",
    env: { TUKI_TEST_PREVIEW: "v1-live-plans" },
  });

  for (const title of ["Source", "Review"]) {
    if (title === "Review") {
      await desktop
        .getByRole("button", { name: /^New thread in (?!No Project)/ })
        .first()
        .click();
      await expect(desktop.locator(".crumb strong")).toHaveText("New thread");
    }
    await expect(input(desktop)).toHaveValue("");
    await input(desktop).fill(title);
    await input(desktop).press("Enter");
    await expect(desktop.locator(".message.user .bubble")).toHaveText(title);
    await expect(input(desktop)).toHaveValue("");
  }
  await input(desktop).fill("Other draft");
  await expect(web.locator(".thread-name").filter({ hasText: "Review" })).toBeVisible();
  await input(web).fill("Source draft");
  await expect(input(phone)).toHaveValue("Source draft");
  await attach(web, "east.txt", "west.txt");
  await open(web);
  await note(web).fill("Check the west route");
  await button(phone, "Remove attachment, east.txt").tap();
  await expect(button(web, "Send copy")).toBeDisabled();
  await expect(button(web, "Copy to draft")).toBeDisabled();
  await expect(web.locator(".share-panel [role=alert]")).toContainText("Attachments changed");
  expect(await canLeave(web)).toBe(false);
  await expect(note(web)).toHaveValue("Check the west route");
  await expect(web.locator(".share-panel")).toContainText("west.txt");
  await button(web, "Use these files").click();
  await expect(button(web, "Send copy")).toBeEnabled();
  await attach(phone, "north.txt");
  await expect(button(web, "Send copy")).toBeDisabled();
  await expect(web.locator(".share-panel")).toContainText("north.txt");
  await web.setViewportSize({ width: 320, height: 680 });
  await expect(button(web, "Use these files")).toBeInViewport({ ratio: 1 });
  await expect(note(web)).toBeInViewport({ ratio: 1 });
  await button(web, "Use these files").click();
  await web.setViewportSize({ width: 1280, height: 720 });
  await expect(note(web)).toHaveValue("Check the west route");
  await web.locator(".thread-name").filter({ hasText: "Review" }).click();
  await expect(input(web)).toHaveValue("Other draft");
  await expect(note(web)).toHaveCount(0);
  await expect(button(desktop, "Unsaved edits")).toHaveCount(0);
  await web.locator(".thread-name").filter({ hasText: "Source" }).click();
  await expect(input(web)).toHaveValue("Source draft");
  await open(web);
  await expect(note(web)).toHaveValue("Check the west route");
  await button(web, "Cancel sharing").click();
  await button(web, "Keep editing").click();
  await expect(note(web)).toHaveValue("Check the west route");
  await button(web, "Send copy").click();
  await expect(note(web)).toHaveCount(0);
  await expect(desktop.locator(".message.user .bubble").last()).toHaveText(
    "[west.txt] [north.txt] Check the west route",
  );
  await expect(input(desktop)).toHaveValue("Other draft");
  await expect(input(phone)).toHaveValue("Source draft");
  expect(await canLeave(web)).toBe(true);
  await open(web);
  await expect(note(web)).toHaveValue("");
  await note(web).fill("Do not send");
  await note(web).press("Escape");
  await expect(button(web, "Attach")).toBeFocused();
  expect(await canLeave(web)).toBe(false);
  await open(web);
  await expect(note(web)).toHaveValue("Do not send");
  await button(web, "Cancel sharing").click();
  await button(web, "Discard changes").click();
  await expect(note(web)).toHaveCount(0);
  await open(web);
  await expect(note(web)).toHaveValue("");
  expect(await canLeave(web)).toBe(true);

  // The same source and destination on another viewer must have a separate note.
  await desktop.locator(".thread-name").filter({ hasText: "Source" }).click();
  await open(desktop);
  await note(desktop).fill("Desktop only");
  await button(phone, "Remove attachment, west.txt").tap();
  await button(phone, "Remove attachment, north.txt").tap();
  await expect(desktop.locator(".share-panel [role=alert]")).toContainText("All files removed");
  await expect(button(desktop, "Send copy")).toBeDisabled();
  await expect(button(desktop, "Use these files")).toHaveCount(0);
  await expect(note(desktop)).toHaveValue("Desktop only");
  await expect(note(web)).toHaveValue("");
  await attach(phone, "west.txt");
  await button(desktop, "Use these files").click();
  await expect(button(desktop, "Send copy")).toBeEnabled();
  await expect(note(desktop)).toHaveValue("Desktop only");
  await button(desktop, "Cancel sharing").click();
  await button(desktop, "Discard changes").click();
  await expect(note(desktop)).toHaveCount(0);
  const prompts = async () =>
    (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((call) => call.method === "session/prompt")
      .map((call) => call.params.prompt);
  await expect
    .poll(prompts)
    .toEqual([
      [{ type: "text", text: "Source" }],
      [{ type: "text", text: "Review" }],
      [
        { type: "text", text: "Check the west route" },
        expect.objectContaining({ type: "text" }),
        expect.objectContaining({ type: "text" }),
      ],
    ]);
  const sent = (await prompts())[2];
  await expectStoredText(sent[1], "west.txt", "west.txt");
  await expectStoredText(sent[2], "north.txt", "north.txt");
});

test("a late share reply cannot close a reopened panel or erase an identical new note", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v1-live-plans",
  });
  await input(desktop).fill("Review");
  await input(desktop).press("Enter");
  // The empty composer can arrive before the other viewer sees the first title.
  await expect(page.locator(".crumb strong")).toHaveText("Review");
  await expect(input(desktop)).toHaveValue("");
  await page
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(page.locator(".crumb strong")).toHaveText("New thread");
  await input(page).fill("Source");
  await input(page).press("Enter");
  await expect(page.locator(".crumb strong")).toHaveText("Source");
  await expect(input(page)).toHaveValue("");
  await attach(page, "east.txt");
  await open(page);
  await note(page).fill("Review this");
  const held = await page.evaluateHandle(() => {
    const remote = window.tuki.remote,
      original = remote.request;
    const release = Promise.withResolvers<void>(),
      done = Promise.withResolvers<void>();
    remote.request = async (command) => {
      const result = await original(command);
      if (command.type === "thread" && command.action.type === "sendAttachments") {
        await release.promise;
        done.resolve();
      }
      return result;
    };
    return {
      resume() {
        remote.request = original;
        release.resolve();
        return done.promise;
      },
    };
  });
  await button(page, "Send copy").click();
  await expect(desktop.locator(".message.user .bubble").last()).toHaveText(
    "[east.txt] Review this",
  );
  await page.locator(".thread-name").filter({ hasText: "Review" }).click();
  await expect(note(page)).toHaveCount(0);
  await page.locator(".thread-name").filter({ hasText: "Source" }).click();
  await open(page);
  await expect(note(page)).toHaveValue("Review this");
  await expect(button(page, "Send copy")).toBeDisabled();
  await note(page).fill("Different");
  await note(page).fill("Review this");
  await held.evaluate((g) => g.resume());
  await held.dispose();
  await expect(note(page)).toHaveValue("Review this");
  await expect(button(page, "Send copy")).toBeEnabled();
  await button(page, "Unsaved edits").click();
  const edits = page.getByRole("dialog", { name: "Unsaved edits" });
  await edits.getByText("Discard local copy").click();
  const confirmation = page.getByRole("dialog", { name: "Discard changes?" });
  await expect(confirmation).toContainText(/Source.*To Review/);
  await button(desktop, "Thread menu").click();
  await desktop.getByRole("menuitem", { name: "Rename thread", exact: true }).click();
  const field = desktop.getByLabel("Thread title", { exact: true });
  await field.fill("Final review");
  await field.press("Enter");
  await expect(desktop.locator(".center .crumb strong")).toHaveText("Final review");
  await expect(confirmation).toHaveCount(0);
  await expect(edits.getByRole("textbox", { name: /Source.*To Final review/ })).toHaveValue(
    "Review this",
  );
  await edits.getByRole("button", { name: "Close", exact: true }).click();
  await expect(target(page)).toHaveValue("");
  await target(page).selectOption({ label: "Final review (Claude Code)" });
  await expect(note(page)).toHaveValue("Review this");
  await button(page, "Cancel sharing").click();
  await expect(confirmation).toBeVisible();
  await button(desktop, "Thread menu").click();
  await desktop.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await desktop.getByRole("dialog").getByRole("button", { name: "Archive", exact: true }).click();
  await expect(target(page)).toHaveValue("");
  await expect(confirmation).toHaveCount(0);
  await expect(note(page)).toHaveValue("");
  await expect(button(page, "Send copy")).toBeDisabled();
  await button(page, "Unsaved edits").click();
  await expect(edits.getByRole("textbox")).toHaveValue("Review this");
  await edits.getByText("Discard local copy").click();
  await button(page, "Discard changes").click();
  await expect.poll(() => canLeave(page)).toBe(true);
});
