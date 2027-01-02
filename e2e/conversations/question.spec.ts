import { type Page, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";

for (const version of ["1", "2"]) {
  test(
    "ACP v" + version + " sends exact form answers from desktop and web",
    async ({ workspace, page: web }) => {
      const desktop = await workspace.open(`${import.meta.dirname}/../fixtures/question.ts`, {
        TUKI_TEST_QUESTIONS: version,
      });
      const input = desktop.getByRole("textbox", { name: "Message", exact: true });
      const projectName = "Trail reports for the northern nature reserve";
      await desktop.getByRole("button", { name: "Settings", exact: true }).click();
      await desktop.getByRole("button", { name: "Projects", exact: true }).click();
      const projects = desktop.getByRole("region", { name: "Projects" });
      await projects.locator(".project-rename").first().click();
      await projects.getByLabel("Display name").fill(projectName);
      await projects.getByRole("button", { name: "Save changes" }).click();
      await expect(projects.locator(".project-rename").first()).toContainText(projectName);
      await desktop.keyboard.press("Escape");
      await input.fill("Prepare reports");
      await input.press("Enter");
      const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
      await expect(web.getByText("First report")).toBeVisible();
      await web
        .locator(".shortcuts")
        .getByRole("button", { name: /^New thread/ })
        .click();
      const waiting = web
        .locator(".thread-name")
        .filter({ has: web.getByLabel("Needs attention") });
      await expect(waiting).toBeVisible();
      const fold = web.locator(".sidebar").getByRole("button", { name: projectName, exact: true });
      await fold.click();
      await web.mouse.move(0, 0);
      await button(web, "Toggle sidebar").focus();
      const count = fold.locator(".workflow-count");
      await expect(count).toHaveText("1");
      const titleBox = await fold.getByText(projectName, { exact: true }).boundingBox();
      const countBox = await count.boundingBox();
      expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(countBox!.x);
      await button(web, "Toggle sidebar").click();
      await expect(button(web, "Toggle sidebar")).toContainText("1");
      await button(web, "Toggle sidebar").click();
      await fold.click();
      await waiting.click();
      for (const [page, title, batch, count] of [
        [desktop, "First report", "9007199254740993", "9223372036854775807"],
        [web, "Second report", "-9223372036854775808", "9007199254740995"],
      ] as const) {
        for (const viewer of [desktop, web]) await expect(viewer.getByText(title)).toBeVisible();
        const batchField = page.getByLabel(/^batch/);
        const countField = page.getByLabel(/^count/);
        await expect(batchField).toHaveValue("9007199254740993");
        await countField.fill("9007199254740992");
        await button(page, "Send answers").click();
        await expect(page.getByRole("alert")).toContainText("count");
        await countField.clear();
        await countField.pressSequentially(count);
        await expect(countField).toHaveValue(count);
        await batchField.fill(page === web ? "-9223372036854775809" : "9223372036854775808");
        await button(page, "Send answers").click();
        await expect(page.getByRole("alert")).toContainText("batch");
        await batchField.fill(batch);
        // Chromium's number spinner rounds 19-digit integers into scientific notation.
        const boundary = page === web ? batchField : countField;
        await boundary.press(page === web ? "ArrowUp" : "ArrowDown");
        expect(await boundary.inputValue()).toBe(page === web ? batch : count);
        if (page === web) await page.getByRole("checkbox", { name: "text", exact: true }).check();
        await button(page, "Send answers").click();
        await button(page, "Skip 1 and send").click();
      }
      for (const [page, title, action] of [
        [web, "Cancel report", "Cancel"],
        [desktop, "Decline link", "Decline"],
        [web, "Accept link", "Accept"],
      ] as const) {
        for (const viewer of [desktop, web]) await expect(viewer.getByText(title)).toBeVisible();
        if (action !== "Cancel") {
          await expect(page.getByText("example.org", { exact: true })).toBeVisible();
          // Keep the system clipboard untouched in both clients.
          const copied = await page.evaluateHandle(() => {
            const urls: string[] = [];
            Object.defineProperty(navigator, "clipboard", {
              value: { writeText: async (url: string) => urls.push(url) },
            });
            return urls;
          });
          await button(page, "Copy URL").click();
          expect(await copied.jsonValue()).toEqual(["https://example.org/auth"]);
          await copied.dispose();
          await expect(page.getByText(title)).toBeVisible();
        }
        await button(page, action).click();
      }
      for (const viewer of [desktop, web])
        await expect(viewer.getByText("Accept link")).toHaveCount(0);
      const answers = async () => {
        const trace = await readFile(join(workspace.dir, "answers.jsonl"), "utf8");
        return trace
          .trim()
          .split("\n")
          .map((line) =>
            JSON.parse(line, (_, value: unknown, context?: { source?: string }) => {
              if (typeof value !== "number") return value;
              if (!context?.source) throw new Error("Missing exact numeric source");
              return BigInt(context.source);
            }),
          );
      };
      await expect.poll(answers).toEqual(
        [
          {
            action: "accept",
            content: { batch: 9007199254740993n, count: 9223372036854775807n, formats: [] },
          },
          {
            action: "accept",
            content: {
              batch: -9223372036854775808n,
              count: 9007199254740995n,
              formats: ["text"],
            },
          },
          { action: "cancel" },
          { action: "decline" },
          { action: "accept" },
        ].map((result, index) => ({ jsonrpc: "2.0", id: "question-" + index, result })),
      );
    },
  );
}
