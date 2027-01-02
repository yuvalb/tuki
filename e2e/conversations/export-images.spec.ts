import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });

async function download(page: Page, action: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent("download"), action()]);
  return readFile(await file.path(), "utf8");
}

test("Markdown keeps the original prompt and both reply images across reload and sharing", async ({
  workspace,
  page: web,
  context,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await web.setViewportSize({ width: 1280, height: 800 });
  const { desktop } = await pairPhone(phone);

  const swatch = (color: string) =>
    web.evaluate((fill) => {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 95;
      const paint = canvas.getContext("2d")!;
      paint.fillStyle = fill;
      paint.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL();
    }, color);
  const orange = await swatch("orange");
  const blue = await swatch("blue");
  const green = await swatch("green");
  const bytes = (url: string) => Buffer.from(url.split(",")[1]!, "base64");
  await desktop.locator('input[type="file"]').setInputFiles({
    name: "orange.png",
    mimeType: "image/png",
    buffer: bytes(orange),
  });
  await expect(button(desktop, "Remove image, orange.png")).toBeVisible();
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  const replies = desktop.getByRole("img", { name: "Agent attachment" });
  for (const [index, url] of [blue, green].entries()) {
    await writeFile(join(workspace.dir, "swatch.png"), bytes(url));
    await message.fill("Show swatch");
    await message.press("Enter");
    await expect(message).toHaveValue("");
    await expect(desktop.getByText("Swatch finished", { exact: true })).toHaveCount(index + 1);
    await expect(replies.nth(index)).toHaveJSProperty("naturalWidth", 160);
    await expect(replies.nth(index)).toHaveJSProperty("naturalHeight", 95);
    if (!index) {
      await desktop.reload();
      await expect(replies.first()).toHaveAttribute("src", blue);
    }
  }
  const path = join(workspace.dir, "colors.md");
  await workspace.application.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, path);
  async function exportMenu(page: Page) {
    await button(page, "Thread menu").click();
    await page.getByRole("menuitem", { name: "Export Markdown" }).click();
  }
  await exportMenu(desktop);
  await expect.poll(() => readFile(path, "utf8").catch(() => "")).toContain("Swatch finished");
  const saved = await readFile(path, "utf8");
  await expect(web.getByRole("img", { name: "Agent attachment" })).toHaveCount(2);
  const downloaded = await download(web, () => exportMenu(web));
  await expect(phone.getByRole("img", { name: "Agent attachment" })).toHaveCount(2);
  await button(phone, "Thread options").tap();
  const shared = await download(phone, () => button(phone, "Share conversation").tap());
  for (const markdown of [saved, downloaded, shared]) {
    const tokens = markdown.matchAll(
      /!\[[^\]\n]*\]\((data:image\/png;base64,[\w+/=]+)\)|Swatch (?:attached|finished)/g,
    );
    expect(Array.from(tokens, (match) => match[1] ?? match[0])).toEqual([
      orange,
      "Swatch attached",
      blue,
      "Swatch finished",
      "Swatch attached",
      green,
      "Swatch finished",
    ]);
  }
});
