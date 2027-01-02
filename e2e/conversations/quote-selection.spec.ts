import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";
import { startAgent } from "../fixtures/scripted-workspace.ts";

test.use({ ignoreHTTPSErrors: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

for (const client of ["Electron", "web"]) {
  test(
    client + " requires a fresh selection to quote a changed file",
    async ({ workspace, context, page: web, pairPhone }) => {
      const replace = client === "Electron";
      const name = replace ? "routes.txt" : "guide.txt";
      const path = join(workspace.dir, name);
      const original = replace ? "Home\nLake\n" : "Other route\r\nAfter shift\r\n";
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: workspace.dir, windowsHide: true });
      git("init", "-q");
      await writeFile(path, original);
      git("add", name);
      const phone = await context.newPage();
      await phone.setViewportSize({ width: 320, height: 640 });
      const { desktop } = await pairPhone(phone);

      const [page, other] = replace ? [desktop, web] : [web, desktop];
      await page.setViewportSize({ width: 1280, height: 800 });
      await startAgent(page);
      await page.keyboard.press("Control+p");
      await page.getByRole("dialog").getByRole("combobox").fill(name);
      await page.getByRole("option", { name }).click();
      const panel = page.getByRole("region", { name: "Project files" });
      await panel.evaluate((el) => (el.style.width = "310px"));
      const contents = panel.getByLabel("File contents", { exact: true });
      const quote = button(page, "Quote selection");
      async function select(line: number, text: string) {
        await contents.focus();
        await page.keyboard.press("Control+Home");
        for (let i = 1; i < line; i++) await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Shift+End");
        await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
      }
      await select(2, replace ? "Lake" : "After shift");
      if (replace) {
        await message(web).fill("edit tracked file");
        await message(web).press("Enter");
        await button(web, "Allow once").click();
        await expect(contents).toContainText("Garden");
      } else {
        await writeFile(path, "North road leads past a hill.\r\n" + original);
        await message(phone).fill("Check routes");
        await button(phone, "Send message").click();
        await expect(contents).toContainText("North road");
      }
      await expect(contents).toBeFocused();
      await expect(message(other)).toHaveValue("");
      await message(other).fill("Review this.");
      await other.locator('.composer input[type="file"]').setInputFiles({
        name: "outline.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Outline"),
      });
      await expect(button(page, "Remove attachment, outline.txt")).toBeVisible();
      await expect(message(page)).toHaveValue("Review this.");
      await quote.click();
      await expect(panel.getByRole("status")).toHaveText("Select text in the file first.");
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("");
      for (const viewer of [page, other, phone]) {
        await expect(message(viewer)).toHaveValue("Review this.");
        await expect(button(viewer, "Remove attachment, outline.txt")).toBeVisible();
      }

      const line = replace ? 2 : 3;
      const text = replace ? "Garden" : "After shift";
      await select(line, text);
      // The notice disappears on click, before the unchanged document arrives.
      const refreshed = await page.evaluateHandle(() => {
        const api = window.tuki.workspace;
        const query = api.query;
        const ready = Promise.withResolvers<void>();
        api.query = async (root, request, target) => {
          const reply = await query(root, request, target);
          if (request.type === "document") {
            api.query = query;
            requestAnimationFrame(() => ready.resolve());
          }
          return reply;
        };
        return { ready: ready.promise };
      });
      await button(page, "Refresh").click();
      await refreshed.evaluate((refresh) => refresh.ready);
      await quote.press("Enter");
      for (const viewer of [page, other, phone]) {
        await expect(message(viewer)).toHaveValue(
          "Review this.\n\n" + name + ":" + line + "\n> " + text + "\n",
        );
        await expect(button(viewer, "Remove attachment, outline.txt")).toBeVisible();
      }
      await expect(page.locator(".message.user")).toHaveCount(1);

      // Even an equal-length replacement at the same position needs a new selection.
      const prefix = "Trail\n".repeat(250);
      await writeFile(path, prefix + "Last");
      await button(page, "Refresh").click();
      await expect(contents).toContainText("Trail");
      await contents.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Shift+Home");
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Last");
      await expect(panel.getByText("Last", { exact: true })).toBeInViewport();
      const scroll = () => panel.locator(".cm-scroller").evaluate((el) => el.scrollTop);
      const top = await scroll();
      expect(top).toBeGreaterThan(1000);
      await writeFile(path, prefix + "West");
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(panel.getByText("West", { exact: true })).toBeInViewport();
      await expect(contents).toBeFocused();
      await expect.poll(scroll).toBe(top);
      await quote.click();
      await expect(panel.getByRole("status")).toHaveText("Select text in the file first.");
    },
  );
}
