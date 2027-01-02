import { expect, type Page } from "@playwright/test";
import { crc32 } from "node:zlib";
import { mkdir, open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("a large desktop archive and a phone spreadsheet open at the adapter", async ({
  workspace,
  page: phone,
  pairPhone,
}, info) => {
  test.setTimeout(300_000);
  await phone.setViewportSize({ width: 390, height: 844 });
  const { desktop } = await pairPhone(phone);

  const archive = join(workspace.dir, "sample.zip");
  const size = 200 * 1024 * 1024;
  const handle = await open(archive, "wx");
  try {
    // A valid, uncompressed ZIP with a sparse zero-filled entry. Hash a
    // bounded buffer so the fixture itself never allocates the whole file.
    const name = Buffer.from("data.bin");
    const length = size - 30 - 46 - 22 - 2 * name.length;
    const zeros = Buffer.alloc(1024 * 1024);
    let crc = 0;
    for (let n = length; n > 0; n -= zeros.length) crc = crc32(zeros.subarray(0, n), crc);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(length, 18);
    header.writeUInt32LE(length, 22);
    header.writeUInt16LE(name.length, 26);
    await handle.write(Buffer.concat([header, name]));
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    const start = header.length + name.length + length;
    end.writeUInt32LE(start, 16);
    const tail = Buffer.concat([central, name, end]);
    await handle.write(tail, 0, tail.length, start);
  } finally {
    await handle.close();
  }
  await desktop.locator('.compose-tools input[type="file"]').setInputFiles(archive);
  await expect(button(desktop, "Cancel upload batch, sample.zip")).toBeVisible();
  await desktop.locator(".attachments").screenshot({ path: info.outputPath("upload.png") });
  await expect(button(desktop, "Remove attachment, sample.zip")).toBeVisible({
    timeout: 240_000,
  });
  await message(desktop).fill("Inspect uploaded file");
  await message(desktop).press("Enter");
  await expect(phone.getByText("Opened .zip " + size + " 80 0")).toBeVisible({ timeout: 30_000 });
  const data = Buffer.from("area,depth\nnorth,2\n");
  await phone
    .locator('.compose-tools input[type="file"]')
    .setInputFiles({ name: "survey.csv", mimeType: "text/csv", buffer: data });
  await expect(button(desktop, "Remove attachment, survey.csv")).toBeVisible();
  await message(phone).fill("Inspect uploaded file");
  await button(phone, "Send message").tap();
  await expect(desktop.getByText("Opened .csv " + data.length + " 97 10")).toBeVisible();
});

test("the folder picker inserts a reference without uploading the project", async ({
  workspace,
  page,
}) => {
  await mkdir(join(workspace.dir, "Field notes"));
  await writeFile(join(workspace.dir, "Field notes", "rain.csv"), "day,mm");
  await workspace.open("agent.ts");
  await button(page, "Attach").click();
  await page.getByRole("menuitem", { name: "Folder…" }).click();
  await page.getByRole("option", { name: "Field notes", exact: true }).click();
  await expect(message(page)).toHaveValue(JSON.stringify(workspace.dir + "/Field notes"));
  await expect(page.locator(".attachments")).toHaveCount(0);
});

test("number keys choose a format and the agent opens a screenshot from a free-text answer", async ({
  workspace,
  page,
}, info) => {
  const desktop = await workspace.open("agent.ts");
  await message(desktop).fill("pick a report");
  await message(desktop).press("Enter");
  const form = page.locator("form.question");
  await form.getByRole("radio", { name: "A table" }).press("2");
  await expect(form.getByRole("radio", { name: "A short list" })).toBeChecked();
  await form.getByRole("textbox", { name: /Heading/ }).fill("Field map");
  await form
    .getByLabel("Attach to Heading")
    .setInputFiles({ name: "map.png", mimeType: "image/png", buffer: await form.screenshot() });
  await expect(button(page, "Remove map.png")).toBeVisible();
  await page.addStyleTag({ content: ".composer-area {max-width:360px}" });
  await expect.poll(async () => (await form.boundingBox())?.width).toBeLessThanOrEqual(360);
  await form.screenshot({ path: info.outputPath("question-split.png") });
  await button(page, "Send answers").click();
  await expect(desktop.getByText("Opened the map screenshot for the list")).toBeVisible();
});

test("partial answers and a screenshot survive a switch and expire when another viewer answers", async ({
  workspace,
  page,
}, info) => {
  const desktop = await workspace.open("agent.ts");
  await message(desktop).fill("pick a marker");
  await message(desktop).press("Enter");
  const question = page.locator("form.question");
  const icon = question.getByRole("textbox", { name: /Icon/ });
  const note = question.getByRole("textbox", { name: /Note/ });
  await note.fill("north\nentrance");
  await note.press("1");
  await expect(note).toHaveValue("north\nentrance1");
  const screenshot = await question.screenshot();
  await question
    .getByLabel("Attach to Note")
    .setInputFiles({ name: "trail.png", mimeType: "image/png", buffer: screenshot });
  await expect(question.getByText("2 of 3 answered")).toBeVisible();
  await button(page, "New thread in No Project").click();
  await page.locator(".thread-name").filter({ hasText: "pick a marker" }).click();
  await expect(note).toHaveValue("north\nentrance1");
  await expect(button(page, "Remove trail.png")).toBeVisible();
  await expect(icon).toHaveValue("");
  await button(page, "Remove trail.png").scrollIntoViewIfNeeded();
  await question.screenshot({ path: info.outputPath("questions.png") });
  await page.setViewportSize({ width: 390, height: 720 });
  await button(page, "Remove trail.png").scrollIntoViewIfNeeded();
  await question.screenshot({ path: info.outputPath("questions-phone.png") });
  await desktop.locator("form.question").getByRole("textbox", { name: /Icon/ }).fill("x");
  await button(desktop, "Send answers").click();
  await button(desktop, "Skip 1 and send").click();
  await expect(question).toHaveCount(0);
  await expect(page.getByText(/Report accept/)).toContainText('"icon":"x"');
  await expect(page.getByText(/Report accept/)).not.toContainText("north");
});

test("approval shortcuts stay inside the request and the denial note precedes queued work", async ({
  workspace,
  page,
}, info) => {
  const desktop = await workspace.open("agent.ts");
  await message(desktop).fill("approval");
  await message(desktop).press("Enter");
  const approval = page.getByRole("group", { name: "Approval required" });
  await expect(approval).toBeVisible();
  await message(page).fill("a later message");
  await message(page).press("Enter");
  await expect(message(page)).toHaveValue("");
  await expect(approval).toBeVisible();
  await button(page, "Deny").press("a");
  await expect(button(page, "Allow once")).toBeFocused();
  await button(page, "Allow once").press("n");
  const note = approval.getByRole("textbox", { name: "Note to the agent" });
  await note.pressSequentially("Use the sample data.");
  await expect(note).toBeFocused();
  await expect(note).toHaveValue("Use the sample data.");
  await expect(approval.getByRole("button", { name: "Allow once" })).toHaveCount(0);
  await approval.screenshot({ path: info.outputPath("deny.png") });
  await button(page, "Deny and send note").click();
  await expect(desktop.getByText("Permission: deny")).toHaveCount(1);
  await expect(desktop.getByText("Received: Use the sample data.")).toHaveCount(1);
  await expect(desktop.getByText("Received: a later message")).toHaveCount(1);
});
