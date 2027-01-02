import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { githubPeer, peer } from "@tuki/testing/paths";
import { deleteReviewedThread } from "../fixtures/desktop.ts";
import { test } from "../fixtures/scripted-workspace.ts";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const field = (p: Page, name: string) => p.getByRole("textbox", { name, exact: true });
const escape = (p: Page) => p.keyboard.press("Escape");
async function keep(p: Page) {
  await button(p, "Keep editing").click();
  await expect(button(p, "Discard changes")).toHaveCount(0);
}

for (const nested of [true, false])
  test(
    "Edit file protects changes " + (nested ? "inside Find" : "on reload"),
    async ({ workspace, page }) => {
      writeFileSync(join(workspace.dir, "trail.txt"), "Original");
      const desktop = await workspace.open(peer);
      const p = nested ? desktop : page;
      await button(p, "Files").click();
      await p.getByTitle("trail.txt", { exact: true }).click();
      await button(p, "Edit file").click();
      const editor = p.getByLabel("Edit file contents");
      await editor.focus();
      await p.keyboard.press("ControlOrMeta+a");
      await p.keyboard.type("Revised");
      await expect(editor).toHaveText("Revised");
      if (nested) {
        await p.keyboard.press("ControlOrMeta+f");
        await p.locator(".cm-search").waitFor();
        await escape(p);
        await expect(p.locator(".cm-search")).toHaveCount(0);
        await expect(editor).toHaveText("Revised");
        await expect(button(p, "Discard changes")).toHaveCount(0);
      } else {
        const warning = p.waitForEvent("dialog", { timeout: 3500 }).then(async (d) => {
          await d.dismiss();
          return d.type();
        });
        void p.reload().catch(() => {});
        expect(await warning).toBe("beforeunload");
      }
      await escape(p);
      await keep(p);
      await expect(editor).toHaveText("Revised");
      await escape(p);
      await button(p, "Discard changes").click();
      await button(p, "Edit file").click();
      await expect(editor).toHaveText("Original");
      await editor.press("End");
      await editor.press("x");
      await editor.press("Backspace");
      await expect(editor).toHaveText("Original");
      await escape(p);
      await expect(editor).toHaveCount(0);
    },
  );

for (const name of [
  "Project actions",
  "New project",
  "Session setup",
  "Rename thread",
  "Pinned phrases",
  "Display name",
]) {
  test("protect " + name, async ({ workspace }) => {
    const p = await workspace.open(peer);
    const click = (n: string) => button(p, n).click();
    if (name === "Pinned phrases" || name === "Display name") {
      await click("Settings");
      await click(name === "Display name" ? "Projects" : "Lab");
      if (name === "Display name") {
        await p.locator(".project-rename").first().click();
        await field(p, name).fill("Temporary");
        await field(p, name).press("Escape");
        await expect(p.locator(".project-rename").first()).toBeFocused();
        await p.locator(".project-rename").first().click();
        await field(p, name).fill("Trails");
        await click("General");
        await escape(p);
        await click("Settings");
        await click("Projects");
        await expect(field(p, name)).toHaveValue("Trails");
        return;
      }
      await p.getByRole("switch", { name }).click();
      await escape(p);
      await click("Pin a phrase");
    } else if (name === "Session setup" || name === "Rename thread") {
      if (name === "Rename thread") {
        await field(p, "Message").fill("Map");
        await field(p, "Message").press("Enter");
        await expect(p.locator(".message.agent").last()).toContainText("Received: Map");
      }
      await click("Thread menu");
      await p.getByRole("menuitem", { name, exact: true }).click();
    } else {
      await click(name);
      if (name === "Project actions") await click("Add local action");
    }
    const box = field(
      p,
      {
        "Project actions": "Button label",
        "New project": "Project name",
        "Session setup": "Additional instructions",
        "Pinned phrases": "Phrase",
        "Rename thread": "Thread title",
      }[name]!,
    );
    await box.fill("New text");
    if (name === "Project actions") {
      await p.mouse.click(5, 5);
      await keep(p);
    }
    await escape(p);
    await keep(p);
    await expect(box).toHaveValue("New text");
    await escape(p);
    await click("Discard changes");
    await expect(box).toHaveCount(0);
  });
}

test("commit draft survives Files and switching threads", async ({ workspace }) => {
  execFileSync("git", ["init", "-q", "-b", "main", workspace.dir], { windowsHide: true });
  writeFileSync(join(workspace.dir, "map.txt"), "Trail");
  execFileSync("git", ["-C", workspace.dir, "add", "map.txt"], { windowsHide: true });
  const p = await workspace.open(peer);
  await p.setViewportSize({ width: 1024, height: 768 });
  await field(p, "Message").fill("Trail map");
  await field(p, "Message").press("Enter");
  await expect(p.locator(".message.agent").last()).toContainText("Received: Trail map");
  await button(p, "Changes").click();
  const msg = field(p, "Commit message");
  await msg.fill("Describe the route");
  await button(p, "Files").click();
  await button(p, "Changes").click();
  await expect(msg).toHaveValue("Describe the route");
  // On a narrow desktop the tools panel replaces the project sidebar.
  await button(p, "Changes").click();
  await button(p, "New thread in " + basename(workspace.dir)).click();
  await expect(p.locator(".crumb strong")).toHaveText("New thread");
  await button(p, "Changes").click();
  await expect(msg).toHaveValue("");
  await button(p, "Changes").click();
  await p
    .getByRole("navigation", { name: "Projects" })
    .getByRole("button", { name: /^Trail map/ })
    .click();
  await expect(p.locator(".message.agent").last()).toContainText("Received: Trail map");
  await button(p, "Changes").click();
  await expect(msg).toHaveValue("Describe the route");
});

test("an unstaged commit message can be recovered after another viewer deletes its thread", async ({
  workspace,
  page,
}) => {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", workspace.dir, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  writeFileSync(join(workspace.dir, "map.txt"), "Trail");
  git("add", "map.txt");
  const desktop = await workspace.open(peer);
  const threadId = crypto.randomUUID();
  await desktop.evaluate(
    (thread) =>
      window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries: [], usage: [] },
      }),
    {
      id: threadId,
      title: "Trail map",
      workspace: workspace.dir,
      provider: "claude",
      updated: Date.now(),
    },
  );
  const row = page
    .getByRole("navigation", { name: "Projects" })
    .getByText("Trail map", { exact: true });
  await row.click();
  await expect(page.locator(".center .crumb strong")).toHaveText("Trail map");
  await button(page, "Changes").click();
  const message = field(page, "Commit message");
  await message.fill("Describe the route");
  await button(page, "Unstage map.txt").click();
  await expect(message).toHaveCount(0);
  await button(page, "Changes").click();
  const canLeave = () =>
    page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await canLeave()).toBe(false);
  await expect(button(desktop, "Unsaved edits")).toHaveCount(0);
  await button(page, "Unsaved edits").click();
  const recovered = page.getByRole("dialog").getByRole("textbox");
  await expect(recovered).toHaveValue("Describe the route");
  await button(page, "Close").click();
  await deleteReviewedThread(desktop, threadId);
  await expect(row).toHaveCount(0);
  await button(page, "Unsaved edits").click();
  await expect(recovered).toHaveValue("Describe the route");
  const discard = page.getByRole("button", {
    name: /Discard local copy.*Commit message.*Saved as .*Trail map.*source unavailable/,
  });
  await discard.click();
  await keep(page);
  await expect(recovered).toHaveValue("Describe the route");
  await discard.click();
  await button(page, "Discard changes").click();
  await expect(button(page, "Unsaved edits")).toHaveCount(0);
  expect(await canLeave()).toBe(true);
});

test("HTML source survives preview, Files and a second browser tab", async ({ workspace }) => {
  writeFileSync(join(workspace.dir, "index.html"), "<h1>Original</h1>");
  const p = await workspace.open(peer);
  const click = async (name: string) => {
    if (name !== "New tab") return button(p, name).click();
    await button(p, "Add tab").click();
    await p.getByRole("menuitem", { name: /New browser page/ }).click();
  };
  await click("Files");
  await p.getByTitle("index.html", { exact: true }).click();
  await click("Open HTML");
  await p.getByRole("button", { name: /^Offline preview/ }).click();
  await click("HTML source");
  const source = field(p, "HTML source");
  for (const action of ["Show preview", "Files", "New tab"]) {
    await source.fill("Edited " + action);
    await click(action);
    if (action === "Files") await click("Browser");
    if (action.startsWith("New")) {
      await p.getByLabel("Browser address").waitFor();
      await p
        .locator(".panel-tab[data-page]")
        .filter({ hasText: /index|Original|preview/i })
        .first()
        .click();
    }
    await click("HTML source");
    await expect(source).toHaveValue("Edited " + action);
  }
  await click("New tab");
  await click("Paste HTML");
  await source.fill("<main>Draft</main>");
  const address = p.getByLabel("Browser address");
  await address.fill("http://127.0.0.1:1/");
  await address.press("Enter");
  await keep(p);
  await expect(source).toHaveValue("<main>Draft</main>");
});

for (const name of ["Description", "Message", "Line comment"])
  test("GitHub restores " + name, async ({ workspace }) => {
    execFileSync("git", ["init", "-q", "-b", "main", workspace.dir], { windowsHide: true });
    execFileSync(
      "git",
      ["-C", workspace.dir, "remote", "add", "origin", "git@github.com:example/project.git"],
      { windowsHide: true },
    );
    const p = await workspace.open(peer, {
      TUKI_TEST_GH_COMMAND: JSON.stringify([process.execPath, githubPeer, workspace.dir]),
    });
    await button(p, "Changes").click();
    const panel = p.getByRole("dialog", { name: "GitHub" });
    const box = panel.getByRole("textbox", { name, exact: true });
    async function open() {
      await button(p, "GitHub").click();
      if (name === "Description") await button(p, "New pull request").click();
      else {
        await panel.getByRole("button", { name: /Fix search/ }).click();
        if (name === "Line comment") {
          await button(p, "View diff").click();
          await panel
            .getByRole("button", { name: "Comment on src/search.ts, removed line 10" })
            .click();
        }
      }
    }
    await open();
    await box.fill("Check route");
    await escape(p);
    await expect(panel).toHaveCount(0);
    await open();
    await expect(box).toHaveValue("Check route");
    if (name === "Message") {
      await escape(p);
      writeFileSync(join(workspace.dir, "head"), "b".repeat(40));
      await open();
      await expect(box).toHaveValue("");
      await expect(panel.getByRole("textbox", { name: "Earlier draft" })).toHaveValue(
        "Check route",
      );
      await box.fill("New message");
      await button(p, "Discard earlier draft").click();
      await button(p, "Discard changes").click();
      await expect(panel.getByRole("textbox", { name: "Earlier draft" })).toHaveCount(0);
      await expect(box).toHaveValue("New message");
    }
  });

test("A rejected save compares the latest file without discarding the draft", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await button(desktop, "New project").click();
  await field(desktop, "Project name").fill("Trails");
  await button(desktop, "Create project").click();
  const project = desktop.locator(".center .crumb span");
  await expect(project).toHaveText("Trails");
  const root = await project.getAttribute("title");
  if (!root) throw new Error("Missing project");
  await button(web, "New thread in Trails").click();
  await expect(web.locator(".center .crumb span")).toHaveText("Trails");
  const file = join(root, "notes.md");
  writeFileSync(file, "Fictional untracked notes\n");
  for (const [p, text] of [
    [desktop, "Desktop draft"],
    [web, "Web saved"],
  ] as const) {
    await button(p, "Files").click();
    await button(p, "notes.md").click();
    await button(p, "Edit file").click();
    await p.getByLabel("Edit file contents").focus();
    await p.keyboard.press("ControlOrMeta+a");
    await p.keyboard.type(text);
    await p.keyboard.press("Enter");
    await expect(p.getByLabel("Edit file contents")).toContainText(text);
  }
  await button(web, "Save changes").click();
  await expect(web.getByRole("dialog")).toHaveCount(0);
  await expect(web.getByLabel("File contents", { exact: true })).toContainText("Web saved");
  await button(desktop, "Save changes").click();
  const dialog = desktop.getByRole("dialog");
  const draft = desktop.getByLabel("Edit file contents");
  await expect(dialog.getByRole("alert")).toContainText("changed");
  expect(readFileSync(file, "utf8")).toBe("Web saved\n");
  await expect(button(desktop, "Save changes")).toBeDisabled();
  await button(desktop, "Compare").click();
  await expect(dialog.getByLabel("Latest on disk")).toContainText("Web saved");
  await expect(draft).toContainText("Desktop draft");
  const copied = await desktop.evaluateHandle(() => {
    const data = { text: "" };
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          data.text = text;
        },
      },
    });
    return data;
  });
  await button(desktop, "Copy my changes").click();
  await expect.poll(async () => (await copied.jsonValue()).text).toBe("Desktop draft\n");
  const receipt = dialog.getByText("Copied your changes.");
  await expect(receipt).toBeVisible();
  await draft.press("x");
  await expect(receipt).toHaveCount(0);
  await expect(draft).toContainText("x");
  await button(desktop, "Reload latest").click();
  await keep(desktop);
  await expect(draft).toContainText("Desktop draft");
  unlinkSync(file);
  await button(desktop, "Reload latest").click();
  await button(desktop, "Discard changes").click();
  await expect(button(desktop, "Compare")).toHaveCount(0);
  await expect(button(desktop, "Copy my changes")).toBeEnabled();
  await expect(draft).toContainText("Desktop draft");
  await expect(button(desktop, "Save changes")).toBeDisabled();
  writeFileSync(file, "Another save\n");
  await button(desktop, "Reload latest").click();
  await button(desktop, "Discard changes").click();
  await expect(draft).toHaveText("Another save");
  await button(desktop, "Cancel").click();
  await button(desktop, "Edit file").click();
  await expect(draft).toHaveText("Another save");
  expect(readFileSync(file, "utf8")).toBe("Another save\n");
});
