import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { startAgent } from "../fixtures/scripted-workspace.ts";
import { test } from "../fixtures/phone-browser.ts";

async function routes(dir: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, windowsHide: true, encoding: "utf8" });
  const route = join(dir, "routes.txt");
  git("init", "-q");
  await writeFile(route, "Home\nLake\nTrail\n");
  git("add", "routes.txt");
  await writeFile(route, "Home\nGarden\nTrail\n");
  return git;
}

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

for (const client of ["Electron", "web"]) {
  test(
    client + " protects unsent diff comments during keyboard review",
    async ({ workspace, page: web }) => {
      const git = await routes(workspace.dir);
      const desktop = await workspace.open(peer);
      const [page, other] = client === "Electron" ? [desktop, web] : [web, desktop];
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await startAgent(page);
      await message(page).fill("Check both routes.");
      await expect(message(other)).toHaveValue("Check both routes.");
      await page.keyboard.press("Control+Shift+g");
      const panel = page.getByRole("region", { name: "Git changes" });
      await panel.getByRole("button", { name: /M routes.txt/ }).click();
      await expect(panel.locator(".cm-line.tok-inserted")).toHaveText("+Garden");
      if (page === web) {
        await page.getByRole("separator").last().press("End");
        await expect
          .poll(() => panel.evaluate((node) => node.clientWidth))
          .toBeLessThanOrEqual(320);
      }
      const line = button("Comment on added line 2");
      const note = page.getByRole("textbox", { name: "Comment", exact: true });
      async function add(text: string) {
        await line.press("Enter");
        await note.fill(text);
        await button("Add comment").press("Enter");
        await expect(note).toHaveCount(0);
      }
      const review = button("Review comments (1)");
      const first = "Never remove the route";
      await add(first);
      await expect(review).toBeFocused();
      await expect(line).toHaveAttribute("aria-description", "1 comment");
      const heading = page.getByRole("heading", { name: "Review comments" });
      await page.keyboard.press("Enter");
      await expect(heading).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByText(first, { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(review).toBeFocused();
      await expect(line).toHaveAttribute("aria-description", "1 comment");

      await add("Second note");
      const both = button("Review comments (2)");
      await expect(both).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(heading).toBeFocused();
      await page.keyboard.press("Enter");
      const target = " on routes.txt added line 2";
      const removeFirst = button("Remove comment 1" + target);
      const removeSecond = button("Remove comment 2" + target);
      const edit = button("Edit comment 2" + target);
      await expect(removeFirst).toHaveAccessibleDescription(first);
      await expect(removeSecond).toHaveAccessibleDescription("Second note");
      await edit.press("Enter");
      await expect(note).toBeFocused();
      await expect(note).toHaveValue("Second note");
      await note.press("Escape");
      await expect(edit).toBeFocused();
      await page.keyboard.press("Enter");
      await note.fill("Check the garden.");
      await note.press("Control+Enter");
      await expect(edit).toBeFocused();
      await expect(removeSecond).toHaveAccessibleDescription("Check the garden.");
      await removeSecond.press("Enter");
      const keep = button("Keep comment");
      await expect(keep).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(removeSecond).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(keep).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(removeSecond).toBeFocused();
      await button("Back").press("Enter");
      await expect(both).toBeFocused();
      await expect(line).toHaveAttribute("aria-description", "2 comments");

      await page.keyboard.press("Enter");
      await removeSecond.press("Enter");
      const confirm = page.getByRole("dialog", { name: "Remove comment 2" + target + "?" });
      await expect(confirm).toContainText("Check the garden.");
      await expect(confirm).not.toContainText(first);
      await expect(keep).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(button("Remove comment")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(heading).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByText(first, { exact: true })).toBeVisible();
      await expect(page.getByText("Check the garden.", { exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(review).toBeFocused();
      await expect(line).toHaveAttribute("aria-description", "1 comment");
      await page.keyboard.press("Enter");
      await removeFirst.press("Enter");
      await expect(keep).toBeFocused();
      await button("Remove comment").press("Enter");
      await expect(panel).toBeFocused();
      await expect(review).toHaveCount(0);
      await expect(line).not.toHaveAttribute("aria-description");
      await expect(panel.locator(".cm-content")).toContainText("Trail");
      expect(git("show", ":routes.txt").trim()).toBe("Home\nLake\nTrail");
      for (const viewer of [page, other]) {
        await expect(message(viewer)).toHaveValue("Check both routes.");
        await expect(viewer.locator(".message.user")).toHaveCount(0);
      }
    },
  );
}

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 700 } });
  test("touch review keeps a comment until removal is confirmed", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    await routes(workspace.dir);
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    const button = (name: string) => phone.getByRole("button", { name, exact: true });
    await button("Changes").tap();
    await phone.getByRole("button", { name: /M routes.txt/ }).tap();
    const line = button("Comment on added line 2");
    await line.tap();
    await phone
      .getByRole("textbox", { name: "Comment", exact: true })
      .fill("Never remove the route");
    await button("Add comment").tap();
    await button("Review comments (1)").tap();
    await button("Remove comment 1 on routes.txt added line 2").tap();
    await expect(button("Keep comment")).toBeInViewport();
    await expect(button("Remove comment")).toBeInViewport();
    await button("Keep comment").tap();
    await button("Back").tap();
    await expect(line).toHaveAttribute("aria-description", "1 comment");
    await expect(desktop.locator(".message.user")).toHaveCount(0);
    await expect(message(desktop)).toHaveValue("");
  });
});
