import { test, startAgent } from "../fixtures/scripted-workspace.ts";
import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { openPhone } from "../fixtures/phone-browser.ts";
import { peer } from "@tuki/testing/paths";

test("the work summary separates agent reports from current Git paths", async ({
  workspace,
  page,
}) => {
  const root = workspace.dir;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
  git("init", "-q", "-b", "main");
  await writeFile(join(root, ".git", "info", "exclude"), "profile/\ntuki.json\n");
  const preview = "http://localhost:3000/";
  await writeFile(
    join(root, "tuki.json"),
    JSON.stringify({
      actions: [{ id: "garden", label: "Garden", command: "npm run dev", preview }],
    }),
  );
  const other = join(root, "outside.txt");
  await writeFile(other, "staged");
  git("add", "outside.txt");
  await writeFile(other, "unstaged");
  const desktop = await workspace.open(peer);
  await startAgent(desktop);
  await desktop
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Revise the garden twice");
  await desktop.getByRole("button", { name: "Send message" }).click();
  for (const viewer of [desktop, page]) {
    const result = viewer.getByRole("region", { name: "Work summary" });
    await expect(result).toContainText("1 file reported");
    await result.getByRole("button", { name: "Review changes (2 in Git)" }).click();
    await expect(viewer.getByRole("button", { name: "Stage notes.txt" })).toBeVisible();
    await result.getByRole("button", { name: "Open files" }).click();
    await expect(viewer.getByRole("region", { name: "Project files" })).toBeVisible();
    await result.getByRole("button", { name: "Run project" }).click();
    const dialog = viewer.getByRole("dialog", { name: "Run project" });
    await expect(dialog.getByText("npm run dev")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Run Garden" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Use this address" }).click();
    await expect(dialog.getByRole("textbox", { name: /Already running/ })).toHaveValue(preview);
    await viewer.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("Rosemary");
  const summary = page.getByRole("region", { name: "Work summary" });
  await summary.getByRole("button", { name: "Review changes (2 in Git)" }).click();
  await expect(page.getByRole("button", { name: "Stage notes.txt" })).toBeVisible();
  git("add", "notes.txt", "outside.txt");
  git("-c", "user.name=Example", "-c", "user.email=author@example.org", "commit", "-qm", "Garden");
  await page
    .getByRole("region", { name: "Git changes" })
    .getByRole("button", { name: "Refresh", exact: true })
    .click();
  await expect(page.getByText("No local changes.", { exact: true })).toBeVisible();
  await expect(summary.getByRole("button", { name: /Review changes/ })).toHaveCount(0);
  await expect(summary).toContainText("1 file reported");
  await workspace.close();
  const reopened = await workspace.open(peer);
  await expect(reopened.getByRole("region", { name: "Work summary" })).toContainText(
    "1 file reported",
  );
});

test("no Git and partial work keep files available without claiming a complete count", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await startAgent(desktop);
  const result = desktop.getByRole("region", { name: "Work summary" });
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Update garden notes today");
  await desktop.getByRole("button", { name: "Send message" }).click();
  await expect(result).toContainText("File count unavailable");
  await expect(result.getByRole("button", { name: "Open files" })).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill("Pause garden edits");
  await desktop.getByRole("button", { name: "Send message" }).click();
  await expect(result).toContainText("Partial work");
  await expect(result).toContainText("1 file reported");
  await expect(result.getByRole("button", { name: /Review changes/ })).toHaveCount(0);
});

test("the project dialog shows the destination and reuses the host folder flow", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("New project").click();
  const parent = join(workspace.dir, "profile", "managed", "projects");
  await expect(page.getByText(parent, { exact: true })).toHaveCount(0);
  await button("Options").click();
  await expect(page.getByText(parent, { exact: true })).toBeVisible();
  await button("Use an existing folder").click();
  await expect(page.getByLabel("Folder path")).toBeVisible();
  await button("Cancel").click();
  await button("New project").click();
  await page.getByLabel("Project name").fill("Orchard");
  await button("Options").click();
  await page.getByLabel("Initialize Git").check();
  await button("Create project").click();
  const location = page.locator(".welcome-project bdi");
  await expect(location).toContainText(join(parent, "orchard-"));
  const folder = await location.innerText();
  expect(
    execFileSync("git", ["-C", folder, "branch", "--show-current"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim(),
  ).toBe("main");
});

test.describe("paired review", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 760 } });
  test("only reviewable files and actions appear on a chat-only phone", async ({
    workspace,
    page,
  }) => {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: workspace.dir, windowsHide: true });
    git("init", "-q", "-b", "main");
    await writeFile(join(workspace.dir, ".git", "info", "exclude"), "profile/\n");
    await writeFile(join(workspace.dir, "untracked.txt"), "Garden plan");
    await writeFile(join(workspace.dir, "notes.txt"), "Mint");
    git("add", "notes.txt");
    const { desktop, close } = await openPhone(workspace, page);
    try {
      await startAgent(desktop);
      await desktop
        .getByRole("textbox", { name: "Message", exact: true })
        .fill("Revise the garden twice");
      await desktop.getByRole("button", { name: "Send message" }).click();
      const result = page.getByRole("region", { name: "Work summary" });
      await expect(result).toContainText("1 file reported");
      await expect(result.getByRole("button", { name: "Open files" })).toHaveCount(0);
      await expect(result.getByRole("button", { name: "Run project" })).toHaveCount(0);
      await result.getByRole("button", { name: "Review changes (1 available)" }).click();
      await expect(page.getByRole("region", { name: "Git changes" })).toBeVisible();
      await expect(page.getByTitle("untracked.txt", { exact: true })).toBeDisabled();
      await expect(page.getByTitle("notes.txt", { exact: true })).toHaveCount(2);
      await desktop.keyboard.press("Control+Shift+g");
      const stage = (name: string) => desktop.getByRole("button", { name, exact: true });
      await stage("Stage untracked.txt").click();
      await expect(page.getByTitle("untracked.txt", { exact: true })).toBeEnabled();
      await stage("Unstage notes.txt").click();
      // The partially staged file already offered Stage before the first reset.
      await expect(stage("Unstage notes.txt")).toHaveCount(0);
      await expect(stage("? notes.txt")).toBeVisible();
      await stage("Unstage untracked.txt").click();
      await expect(stage("? untracked.txt")).toBeVisible();
      expect(git("ls-files").toString()).toBe("");
      await expect(page.getByTitle("notes.txt", { exact: true })).toHaveCount(1);
      await expect(page.getByTitle("notes.txt", { exact: true })).toBeDisabled();
      await expect(page.getByTitle("untracked.txt", { exact: true })).toBeDisabled();
      await page.getByRole("button", { name: "Back to chat" }).tap();
      const review = result.getByRole("button", { name: /Review changes/ });
      await expect(review).toHaveCount(0);
      await stage("Stage notes.txt").click();
      await expect(stage("Unstage notes.txt")).toBeVisible();
      expect(git("ls-files").toString().trim()).toBe("notes.txt");
      await expect(review).toHaveText("Review changes (1 available)");
      await stage("Stage untracked.txt").click();
      await expect(stage("Unstage untracked.txt")).toBeVisible();
      expect(git("ls-files").toString().trim()).toBe("notes.txt\nuntracked.txt");
      await expect(review).toHaveText("Review changes (2 available)");
      await stage("Unstage untracked.txt").click();
      await expect(stage("Stage untracked.txt")).toBeVisible();
      await expect(review).toHaveText("Review changes (1 available)");
      await review.tap();
      await expect(page.getByTitle("notes.txt", { exact: true })).toBeEnabled();
      await page.getByRole("button", { name: "Next unread" }).tap();
      await expect(page.locator(".ws-title")).toHaveText("Staged / notes.txt");
      await expect(page.getByText("0/1 reviewed")).toBeVisible();
      await stage("Stage untracked.txt").click();
      await expect(page.getByText("0/2 reviewed")).toBeVisible();
      await page.getByRole("button", { name: "Next unread" }).tap();
      await expect(page.locator(".ws-title")).toHaveText("Staged / untracked.txt");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        320,
      );
    } finally {
      await close();
    }
  });
});
