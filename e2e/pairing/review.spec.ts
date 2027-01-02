import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 844 } });

test("Next unread follows file access and the current filter", async ({
  workspace,
  page,
  pairPhone,
}) => {
  const root = workspace.dir;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, windowsHide: true });
  git("init", "-q", "-b", "main");
  await writeFile(join(root, ".git/info/exclude"), "profile/\n");
  await writeFile(join(root, "notes.md"), "Fictional untracked notes\n");
  const { desktop } = await pairPhone(page);

  await button(page, "Changes").tap();
  await expect(page.getByTitle("notes.md", { exact: true })).toBeDisabled();
  await expect(button(page, "Next unread")).toHaveCount(0);
  await expect(page.getByText("Review untracked files on your computer.")).toBeVisible();
  await button(page, "Back to chat").tap();
  await writeFile(join(root, "index.html"), "<p>Trail</p>\n");
  await writeFile(join(root, "style.css"), "p { color: green; }\n");
  git("add", "index.html", "style.css");
  await writeFile(join(root, "index.html"), "<p>Lake</p>\n");
  await button(page, "Changes").tap();
  await expect(page.getByTitle("style.css", { exact: true })).toBeVisible();
  const next = button(page, "Next unread");
  for (const name of ["Changes / index.html", "Staged / index.html", "Staged / style.css"]) {
    await next.tap();
    await expect(page.locator(".ws-title")).toHaveText(name);
    const viewed = page.getByRole("checkbox", { name: "Viewed" });
    await viewed.tap();
    await expect(viewed).toBeChecked();
  }
  await expect(page.getByText("3/3 reviewed")).toBeVisible();
  await expect(next).toBeDisabled();
  await button(desktop, "Changes").click();
  const filter = desktop.getByPlaceholder("Filter changes");
  await filter.fill("style.css");
  const panel = desktop.locator(".ws-panel");
  await expect(panel.getByTitle("index.html", { exact: true })).toHaveCount(0);
  await button(desktop, "Next unread").click();
  await expect(panel.locator(".ws-title")).toHaveText("Staged / style.css");
  await expect(panel.getByText("0/1 reviewed")).toBeVisible();
  await panel.getByRole("checkbox", { name: "Viewed" }).click();
  await expect(panel.getByText("1/1 reviewed")).toBeVisible();
  await expect(button(desktop, "Next unread")).toBeDisabled();
  await button(desktop, "Go back").click();
  await filter.fill("notes");
  await expect(panel.getByText("0/1 reviewed")).toBeVisible();
  await button(desktop, "Next unread").click();
  await expect(panel.locator(".ws-title")).toHaveText("Untracked / notes.md");
  await button(desktop, "Go back").click();
  await filter.clear();
  await expect(panel.getByText("1/4 reviewed")).toBeVisible();

  await mkdir(join(root, "docs/map"), { recursive: true });
  for (const file of ["docs/a.txt", "docs/map/lake.ts", "docs/z.ts"])
    await writeFile(join(root, file), "// Trail map\n");
  git("add", "docs");
  await button(desktop, "Refresh").click();
  await filter.fill(".ts");
  await expect(panel.getByText("0/2 reviewed")).toBeVisible();
  await expect(panel.locator(".ws-change .ws-row").first()).toHaveAttribute(
    "title",
    "docs/map/lake.ts",
  );
  await button(desktop, "Next unread").click();
  await expect(panel.locator(".ws-title")).toHaveText("Staged / docs/map/lake.ts");
});
