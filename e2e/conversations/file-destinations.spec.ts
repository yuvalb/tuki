import { expect, type Page } from "@playwright/test";
import { basename, join } from "node:path";
import { readFile } from "node:fs/promises";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const removals = (page: Page) => page.getByRole("button", { name: /^Remove attachment,/ });
async function attach(page: Page, ...names: string[]) {
  await page.locator('input[type="file"]').setInputFiles(
    names.map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("private fixture"),
    })),
  );
  for (const name of names) await expect(button(page, "Remove attachment, " + name)).toBeVisible();
}
async function send(page: Page, text: string) {
  await message(page).fill(text);
  await message(page).press("Enter");
  await expect(page.getByText("Received: " + text, { exact: true })).toBeVisible();
  await expect(message(page)).toHaveValue("");
}

async function openShare(page: Page) {
  const trigger = button(page, "Attach");
  await trigger.focus();
  await page.keyboard.press("Enter");
  const item = page.getByRole("menuitem", { name: "Share files" });
  await expect(item).toBeVisible();
  await page.keyboard.press("s");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  const select = page.getByLabel("Destination thread");
  await expect(select).toBeFocused();
  await expect(select).toBeInViewport();
  return select;
}

test("Share files clears a rejected destination and confirms the copied draft by keyboard", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const create = button(desktop, "New thread in " + basename(workspace.dir));
  await send(desktop, "Full inbox");
  await attach(desktop, "one.txt", "two.txt", "three.txt", "four.txt");
  await expect(removals(web)).toHaveCount(4);
  await create.click();
  await expect(desktop.locator(".message.user")).toHaveCount(0);
  await send(desktop, "Empty inbox");
  await create.click();
  await expect(desktop.locator(".message.user")).toHaveCount(0);
  await send(desktop, "Source");
  await message(desktop).fill("Source draft");
  const files = Array.from({ length: 7 }, (_, index) => "report-" + (index + 1) + ".txt");
  await attach(desktop, ...files);
  await openShare(desktop);
  await desktop.keyboard.press("Escape");
  await expect(button(desktop, "Attach")).toBeFocused();
  await expect(desktop.getByLabel("Destination thread")).toHaveCount(0);

  await web.locator(".thread-name").filter({ hasText: "Source" }).click();
  await expect(message(web)).toHaveValue("Source draft");
  await web.setViewportSize({ width: 320, height: 780 });
  const select = await openShare(web);
  const panel = web.getByRole("group", { name: "Share files" });
  const copy = button(web, "Copy to draft");
  const choose = async (key: string, name: string) => {
    await web.keyboard.press(key);
    await expect(select.locator("option:checked")).toContainText(name);
    await web.keyboard.press("Tab");
    await expect(web.getByLabel("Message with files")).toBeFocused();
    await web.keyboard.press("Tab");
    await expect(copy).toBeFocused();
    await expect(copy).toBeInViewport();
  };
  await choose("End", "Full inbox");
  await web.keyboard.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("eight files");
  await web.keyboard.press("Tab");
  await expect(select).toBeFocused();
  await choose("ArrowUp", "Empty inbox");
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await web.keyboard.press("Enter");
  await expect(button(web, "Attach")).toBeFocused();
  const status = web
    .getByRole("status")
    .filter({ hasText: "Copied 7 files to the draft in Empty inbox." });
  await expect(status).toBeInViewport();
  await expect(message(web)).toHaveValue("Source draft");
  await expect(removals(web)).toHaveCount(7);
  await desktop.locator(".thread-name").filter({ hasText: "Empty inbox" }).click();
  for (const name of files)
    await expect(button(desktop, "Remove attachment, " + name)).toBeVisible();
  await expect(removals(desktop)).toHaveCount(7);
  await expect(message(desktop)).toHaveValue("");
  await desktop.locator(".thread-name").filter({ hasText: "Full inbox" }).click();
  await expect(removals(desktop)).toHaveCount(4);
  await openShare(web);
  await expect(status).toHaveCount(0);
  await button(web, "Cancel sharing").click();
  await expect(button(web, "Attach")).toBeFocused();
});

test("a held Send copy reply confirms only the queue and respects newer focus", async ({
  workspace,
  page: web,
}) => {
  let receipt: number | undefined;
  let release: (() => void) | undefined;
  let forbidden = true;
  await web.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.action?.type === "sendAttachments") {
        if (forbidden) {
          forbidden = false;
          // A viewer cannot share from a thread it neither selected nor watches.
          server.send(
            JSON.stringify({ id, command: { ...command, threadId: command.action.targetId } }),
          );
          return;
        }
        receipt = id;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (receipt !== undefined && JSON.parse(String(frame)).id === receipt) {
        receipt = undefined;
        release = () => socket.send(frame);
      } else socket.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  await send(desktop, "Review notes");
  await message(desktop).fill("Keep this draft");
  await button(web, "New thread in " + basename(workspace.dir)).click();
  await expect(web.locator(".message.user")).toHaveCount(0);
  await message(web).fill("Source draft");
  await attach(web, "notes.txt");
  const select = await openShare(web);
  await select.selectOption({ index: 1 });
  await web.getByLabel("Message with files").fill("Check notes");
  const submit = button(web, "Send copy");
  await submit.click();
  await expect(web.locator(".share-panel [role=alert]")).toContainText("Select this thread first");
  await expect(desktop.locator(".message.user")).toHaveCount(1);
  await submit.click();
  await expect(select).toBeDisabled();
  await expect(desktop.locator(".message.user .bubble").last()).toHaveText(
    "[notes.txt] Check notes",
  );
  await expect.poll(() => !!release).toBe(true);
  const result = web.getByRole("status").filter({ hasText: "Queued 1 file for Review notes." });
  await expect(result).toHaveCount(0);
  await message(web).focus();
  await web.keyboard.press("End");
  await web.keyboard.type(" revised");
  release!();
  await expect(result).toBeVisible();
  await expect(message(web)).toBeFocused();
  await expect(message(web)).toHaveValue("Source draft revised");
  await expect(message(desktop)).toHaveValue("Keep this draft");
  await expect(desktop.locator(".message.user")).toHaveCount(2);
  await web.locator(".thread-name").filter({ hasText: "Review notes" }).click();
  await expect(message(web)).toHaveValue("Keep this draft");
  await expect(result).toHaveCount(0);
});

test("file sharing and manual tasks distinguish two identical titles and reject a stale selection", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const newThread = button(desktop, "New thread in " + basename(workspace.dir));
  for (const draft of ["First draft", "Second draft"]) {
    await send(desktop, "Monthly review");
    await message(desktop).fill(draft);
    if (draft === "First draft") await expect(message(web)).toHaveValue(draft);
    await newThread.click();
    await expect(message(desktop)).toHaveValue("");
  }
  await message(desktop).fill("Source draft");
  await attach(desktop, "May.txt", "June.txt");
  const choose = async () => {
    await button(desktop, "Attach").click();
    await desktop.getByRole("menuitem", { name: "Share files" }).click();
    const select = desktop.getByLabel("Destination thread");
    const choices = select.locator("option");
    await expect(choices.nth(1)).toContainText("Second draft");
    await expect(choices.nth(2)).toContainText("First draft");
    await select.selectOption({ index: 2 });
    await expect(desktop.locator(".share-panel [role=status]")).toContainText("First draft");
    return desktop.locator(".share-panel strong").innerText();
  };
  const reviewed = await choose();
  await button(desktop, "Copy to draft").click();
  await expect(desktop.locator(".share-result")).toHaveText(
    "Copied 2 files to the draft in " + reviewed + ".",
  );
  await expect(button(desktop, "Attach")).toBeFocused();
  for (const file of ["May.txt", "June.txt"])
    await expect(button(web, "Remove attachment, " + file)).toBeVisible();
  await expect(message(web)).toHaveValue("First draft");
  await choose();
  await desktop.getByLabel("Message with files").fill("Check notes");
  await button(desktop, "Send copy").click();
  await expect(desktop.locator(".share-result")).toHaveText("Queued 2 files for " + reviewed + ".");
  await expect(web.locator(".message.user .bubble").last()).toHaveText(
    "[May.txt] [June.txt] Check notes",
  );
  await expect(message(web)).toHaveValue("First draft");
  await expect(message(desktop)).toHaveValue("Source draft");
  await expect(removals(web)).toHaveCount(2);
  await desktop
    .getByRole("button", { name: /Project activity in / })
    .first()
    .click();
  await button(desktop, "Task").click();
  const dialog = desktop.getByRole("dialog", { name: "Add task" });
  const owner = dialog.getByRole("combobox");
  const selected = owner.locator("option").filter({ hasText: "First draft" });
  await owner.selectOption({ label: await selected.innerText() });
  await dialog.getByLabel("Task title").fill("Review totals");
  await button(web, "Thread menu").click();
  await web.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const archive = web.getByRole("dialog").getByRole("button", { name: "Archive", exact: true });
  await archive.click();
  await expect(dialog.getByRole("alert")).toContainText("destination changed");
  await expect(button(desktop, "Create task")).toBeDisabled();
  await expect(dialog.getByLabel("Task title")).toHaveValue("Review totals");
  await owner.selectOption({ label: "Monthly review" });
  await button(desktop, "Create task").click();
  await expect(desktop.locator(".pa-node").filter({ hasText: "Review totals" })).toBeVisible();
});

test("delayed Windows dictation cannot replace a reused prompt or its Undo history", async ({
  workspace,
  page: web,
}) => {
  test.skip(process.platform !== "win32", "Local dictation is Windows only");
  const desktop = await workspace.open(peer);
  const finish = await workspace.application.evaluateHandle(({ BrowserWindow }) => {
    const { ipc } = BrowserWindow.getAllWindows()[0]!.webContents;
    const speech = Promise.withResolvers<string>();
    ipc.removeHandler("dictation:settings");
    ipc.removeHandler("dictation:start");
    ipc.handle("dictation:settings", () => ({ selected: "windows", models: [] }));
    ipc.handle("dictation:start", (event) => {
      event.sender.send("dictation:activity", { type: "level", value: 40 });
      return speech.promise;
    });
    return speech.resolve;
  });
  await send(desktop, "Compare reports");
  await message(desktop).fill("Original draft");
  await attach(desktop, "December.txt");
  await expect(message(web)).toHaveValue("Original draft");
  await button(desktop, "Dictate").click();
  await button(desktop, "Stop dictation").click();
  await desktop.locator(".message.user").hover();
  await button(desktop, "Reuse prompt").click();
  await button(desktop, "Replace text and keep files").click();
  await expect(message(desktop)).toHaveValue("Compare reports");
  await expect(message(web)).toHaveValue("Compare reports");
  await finish.evaluate((resolve) => resolve("Late words"));
  await expect(desktop.getByText("Late words", { exact: true })).toBeVisible();
  await expect(message(desktop)).toHaveValue("Compare reports");
  await expect(web.getByText("Late words")).toHaveCount(0);
  await button(desktop, "Discard").click();
  await message(desktop).press("ControlOrMeta+z");
  for (const page of [desktop, web]) {
    await expect(message(page)).toHaveValue("Original draft");
    await expect(button(page, "Remove attachment, December.txt")).toBeVisible();
    await expect(page.locator(".message.user")).toHaveCount(1);
  }
});

test.describe("document labels", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });
  test("Find visits filenames in order on desktop and paired touch, Markdown leaves bytes out, reuse preserves work", async ({
    workspace,
    context,
    page: web,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await attach(desktop, "May.txt", "June.txt");
    await send(desktop, "Compare these reports");
    await expect(phone.getByText("[June.txt]")).toBeVisible();
    for (const page of [desktop, phone]) {
      if (page === desktop) await page.keyboard.press("Control+f");
      else {
        await button(phone, "Thread options").tap();
        await button(phone, "Find in thread").tap();
      }
      const find = page.getByRole("searchbox", { name: "Find in thread" });
      await find.fill(".TXT");
      await expect(page.locator(".thread-find output")).toHaveText("1 of 2");
      const active = () =>
        page.evaluate(
          () => [...(CSS.highlights.get("thread-match") ?? [])][0]?.startContainer.textContent,
        );
      await expect.poll(active).toContain("May.txt");
      await button(page, "Next match").click();
      await expect.poll(active).toContain("June.txt");
      await find.fill("June.txt");
      await expect(page.locator(".thread-find output")).toHaveText("1 of 1");
      await button(page, "Close search").click();
    }
    const path = join(workspace.dir, "reports.md");
    await workspace.application.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, path);
    await button(desktop, "Thread menu").click();
    await desktop.getByRole("menuitem", { name: "Export Markdown" }).click();
    await expect
      .poll(() => readFile(path, "utf8").catch(() => ""))
      .toMatch(/May\.txt[^]*June\.txt/);
    const markdown = await readFile(path, "utf8");
    expect(markdown).not.toContain("Attached file ");
    expect(markdown).not.toContain("private fixture");
    expect(markdown).not.toContain(Buffer.from("private fixture").toString("base64"));
    await message(desktop).fill("Save for later");
    await attach(desktop, "December.txt");
    const review = async () => {
      await desktop.locator(".message.user").hover();
      await button(desktop, "Reuse prompt").click();
    };
    await review();
    const dialog = desktop.getByRole("dialog", { name: "Reuse prompt text?" });
    await expect(dialog).toContainText("May.txt, June.txt");
    await expect(dialog).toContainText("December.txt");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(message(desktop)).toHaveValue("Save for later");
    await review();
    const confirm = button(desktop, "Replace text and keep files");
    await confirm.click();
    await expect(message(web)).toHaveValue("Compare these reports");
    await expect(message(desktop)).toHaveValue("Compare these reports");
    await message(desktop).press("ControlOrMeta+z");
    await expect(message(desktop)).toHaveValue("Save for later");
    await expect(message(web)).toHaveValue("Save for later");
    await review();
    await message(web).fill("Newer draft");
    await expect(confirm).toBeDisabled();
    await desktop.keyboard.press("Escape");
    await expect(message(desktop)).toHaveValue("Newer draft");
    await expect(button(web, "Remove attachment, December.txt")).toBeVisible();
    await expect(web.locator(".message.user")).toHaveCount(1);
  });
});
