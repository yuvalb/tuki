import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { runShellCommand } from "../fixtures/desktop.ts";
import { resizeWorkspaceWindow } from "../fixtures/desktop-window.ts";
import { test } from "../fixtures/scripted-workspace.ts";

for (const client of ["web", "Electron"]) {
  test(
    client + " keeps a live test run below chat while reading a diff",
    async ({ workspace, page: web }) => {
      const cwd = workspace.dir;
      const git = (...args: string[]) => execFileSync("git", args, { cwd, windowsHide: true });
      git("init", "-q");
      await writeFile(join(cwd, "routes.txt"), "Lake\n");
      git("add", "routes.txt");
      // Keep the disposable app profile and test markers out of the diff.
      await writeFile(join(cwd, ".gitignore"), "*\n");
      await writeFile(join(cwd, "routes.txt"), "Garden\n");
      await writeFile(
        join(cwd, "routes.test.cjs"),
        `
      const fs = require("node:fs");
      require("node:test")("garden route", async () => {
        fs.appendFileSync("runs.txt", "start\\n");
        for (let attempt = 0; !fs.existsSync("continue"); attempt++) {
          if (attempt > 600) throw Error("Still waiting");
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        require("node:assert/strict").equal(fs.readFileSync("routes.txt", "utf8").trim(), "Garden");
        fs.appendFileSync("runs.txt", "pass\\n");
      });
    `,
      );
      const desktop = await workspace.open(peer);
      const page = client === "web" ? web : desktop;
      if (page === web) await page.setViewportSize({ width: 1440, height: 900 });
      const right = page.getByRole("tablist", { name: "Right panel" });
      const bottom = page.getByRole("tablist", { name: "Bottom panel" });
      await page.keyboard.press("Control+Shift+g");
      await page.keyboard.press("Control+Backquote");
      await runShellCommand(page, "node --test --test-reporter=spec routes.test.cjs");
      const runs = () => readFile(join(cwd, "runs.txt"), "utf8").catch(() => "");
      await expect.poll(runs).toBe("start\n");
      const terminal = await page.locator(".xterm-helper-textarea").elementHandle();
      await page.getByRole("button", { name: "Tab actions" }).click();
      await page.getByRole("menuitem", { name: "Move to bottom" }).click();
      await expect(bottom.getByRole("tab", { selected: true })).toHaveText("Terminal");
      await expect(right.getByRole("tab", { selected: true })).toHaveText("Changes");
      const changes = page.getByRole("region", { name: "Git changes" });
      await changes.getByRole("button", { name: /M routes.txt/ }).click();
      const diff = changes.locator(".cm-line.tok-inserted");
      await expect(diff).toHaveText("+Garden");
      const box = await page.locator('[data-dock="bottom"]').boundingBox();
      expect(box!.y).toBeGreaterThan(
        (await page.getByRole("textbox", { name: "Message", exact: true }).boundingBox())!.y,
      );
      expect(box!.x + box!.width).toBeLessThan(
        (await page.locator('[data-dock="right"]').boundingBox())!.x,
      );
      if (page === web) {
        await page.setViewportSize({ width: 320, height: 700 });
        await expect(page.locator(".panel-tabs:visible")).toHaveCount(1);
        const terminalTab = page.getByRole("tab", { name: "Terminal", exact: true });
        const changesTab = page.getByRole("tab", { name: "Changes", exact: true });
        await terminalTab.press("ArrowLeft");
        await expect(changesTab).toBeFocused();
        await page.keyboard.press("ArrowRight");
        await expect(terminalTab).toBeFocused();
        await page.keyboard.press("ArrowLeft");
        await expect(changesTab).toBeFocused();
        await expect(diff).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await expect(bottom.getByRole("tab", { selected: true })).toHaveText("Terminal");
      await expect(right.getByRole("tab", { selected: true })).toHaveText("Changes");
      await expect(diff).toBeVisible();
      expect(await terminal.evaluate((el) => el.isConnected)).toBe(true);
      await writeFile(join(cwd, "continue"), "");
      // Earlier rows can scroll out of xterm when a long shell prompt returns.
      await expect(page.locator(".xterm-rows")).toContainText("pass 1");
      expect(await runs()).toBe("start\npass\n");
      await page.reload();
      await expect(right.getByRole("tab", { selected: true })).toHaveText("Changes");
      await expect(page.locator(".xterm-helper-textarea")).toHaveCount(0);
      await page.keyboard.press("Control+Backquote");
      await expect(bottom.getByRole("tab", { selected: true })).toHaveText("Terminal");
      await expect(page.locator(".xterm-rows")).toContainText(/\S/);
      expect(await runs()).toBe("start\npass\n");
    },
  );
}

test("a remapped terminal shortcut follows the tab to the bottom panel", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() =>
    localStorage.setItem("tuki.shortcuts", JSON.stringify({ terminal: "Ctrl+Shift+X" })),
  );
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await page.keyboard.press("Control+Shift+g");
  const right = page.locator('[data-dock="right"]');
  const bottom = page.locator('[data-dock="bottom"]');
  await right.getByRole("button", { name: "Tab actions" }).click();
  await page.getByRole("menuitem", { name: "Move to bottom" }).click();
  await bottom.getByRole("button", { name: "Add tab" }).click();
  const terminal = page.getByRole("menuitem", { name: /^Terminal/ });
  await expect(terminal).toHaveAttribute("aria-keyshortcuts", /^(Control|Meta)\+Shift\+X$/);
  await terminal.click();
  const input = bottom.locator(".xterm-helper-textarea");
  await expect(input).toHaveCount(1);
  await input.press("Control+Shift+x");
  await expect(bottom).toHaveCount(0);
  await page.keyboard.press("Control+Shift+x");
  await expect(bottom.getByRole("tab", { selected: true })).toHaveText("Terminal");
  await expect(right).toHaveCount(0);
  const shell = bottom.getByRole("button", { name: /^Terminal 1/ });
  await shell.click({ button: "middle" });
  await expect(shell).toBeVisible();
  await bottom.getByRole("tab", { name: "Terminal" }).click({ button: "middle" });
  await expect(bottom.getByRole("tab", { selected: true })).toHaveText("Changes");
  await page.keyboard.press("Control+Shift+x");
  await expect(page.getByRole("button", { name: /^Terminal 1/ })).toBeVisible();
});

test("closing or moving the tab next to a saved terminal never starts a shell", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Control+Shift+e");
  await expect(page.getByRole("tab", { name: "Files" })).toBeVisible();
  for (const action of ["close", "move"]) {
    await page.evaluate(() => {
      const id = sessionStorage.getItem("lastThread")!;
      sessionStorage.setItem(
        "panelTabs",
        JSON.stringify({
          [id]: { tabs: [], bottom: { tabs: ["terminal", "files"], active: "files" } },
        }),
      );
    });
    await page.reload();
    const bottom = page.locator('[data-dock="bottom"]');
    await expect(bottom.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    if (action === "close") {
      await bottom.getByRole("button", { name: "Close Files tab" }).click();
    } else {
      await bottom.getByRole("button", { name: "Tab actions" }).click();
      await page.getByRole("menuitem", { name: "Move to right" }).click();
      await expect(page.getByRole("tablist", { name: "Right panel" })).toHaveText("Files");
    }
    await expect(bottom).toHaveCount(0);
    await expect(page.locator(".xterm-helper-textarea")).toHaveCount(0);
  }
});

test("dragging and tab actions share one saved order and maximizing is temporary", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 900 });
  const right = page.locator('[data-dock="right"]');
  const bottom = page.locator('[data-dock="bottom"]');
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const action = async (name: string) => {
    await right.getByRole("button", { name: "Tab actions" }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  };
  await page.keyboard.press("Control+Shift+g");
  await page.keyboard.press("Control+Shift+e");
  await action("Move left");
  await expect(right.getByRole("tab")).toHaveText(["Files", "Changes"]);
  await action("Move right");
  await expect(right.getByRole("tab")).toHaveText(["Changes", "Files"]);
  await tab("Files").dragTo(tab("Changes"), { targetPosition: { x: 30, y: 12 } });
  await expect(right.getByRole("tab")).toHaveText(["Files", "Changes"]);
  const source = (await tab("Changes").boundingBox())!;
  await page.mouse.move(source.x + 12, source.y + 15);
  await page.mouse.down();
  await page.mouse.move(source.x + 25, source.y + 25, { steps: 4 });
  const target = page.locator(".panel-target.bottom");
  await expect(target).toBeVisible();
  await target.hover();
  // The first move enters the newly mounted target. The next dispatches dragover.
  await target.hover();
  await expect(target).toHaveAttribute("data-over", "true");
  await page.mouse.up();
  await expect(bottom.getByRole("tab")).toHaveText("Changes");
  await page.keyboard.press("Control+Shift+b");
  await expect(tab("New page")).toHaveAttribute("aria-selected", "true");
  await tab("Files").click();
  await expect(tab("New page")).toHaveAttribute("aria-selected", "false");
  // Start and finish over the leading icons. A drag must not close either tab.
  const pageSource = (await tab("New page").boundingBox())!;
  const dropTarget = (await tab("Changes").boundingBox())!;
  await page.mouse.move(pageSource.x + 15, pageSource.y + 14);
  await page.mouse.down();
  await page.mouse.move(pageSource.x + 45, pageSource.y + 14, { steps: 4 });
  await page.mouse.move(dropTarget.x + 15, dropTarget.y + 14, { steps: 6 });
  await page.mouse.up();
  await expect(bottom.getByRole("tab")).toHaveText(["New page", "Changes"]);
  await expect(right.getByRole("tab")).toHaveText("Files");
  await tab("Changes").click();
  await bottom.getByRole("button", { name: "Maximize tab" }).click();
  await expect(right).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toHaveCount(0);
  await expect.poll(() => bottom.evaluate((el) => el.clientWidth)).toBeGreaterThan(1400);
  await bottom.getByRole("button", { name: "Restore layout" }).click();
  await expect(right).toBeVisible();
  await page.reload();
  await expect(bottom.getByRole("tab")).toHaveText(["New page", "Changes"]);
  await expect(right.getByRole("tab")).toHaveText("Files");
  await expect(tab("Changes")).toHaveAttribute("aria-selected", "true");
  await bottom.getByRole("button", { name: "Tab actions" }).click();
  await page.getByRole("menuitem", { name: "Move to right" }).click();
  await expect(right.getByRole("tab")).toHaveText(["Files", "Changes"]);
  await expect(bottom.getByRole("tab")).toHaveText("New page");
});

test("a long active title fits between neighboring tabs and desktop window controls", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await page.keyboard.press("Control+Shift+e");
  await page.keyboard.press("Control+Shift+n");
  const input = page.getByRole("textbox", { name: "Side message" });
  await input.fill("Compare the garden route with the path through the orchard");
  await input.press("Enter");
  const tab = page.getByRole("tab", { name: /Compare the garden/, selected: true });
  await expect(tab).toBeVisible();
  for (const width of [1100, 1010, 760]) {
    await resizeWorkspaceWindow(workspace.application, page, width, 710);
    await expect
      .poll(() =>
        tab.evaluate((el) => {
          const strip = el.closest(".panel-tabs")!.getBoundingClientRect();
          const rect = el.getBoundingClientRect();
          return (
            el.querySelector("span")!.clientWidth > 0 &&
            rect.left >= strip.left - 1 &&
            rect.right <= strip.right + 1
          );
        }),
      )
      .toBe(true);
  }
});

test("two side chats keep independent live replies, drafts and focus on reconnect", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 900 });
  const right = page.locator('[data-dock="right"]');
  const bottom = page.locator('[data-dock="bottom"]');
  const main = page.getByRole("textbox", { name: "Message", exact: true });
  const first = bottom.getByRole("textbox", { name: "Side message" });
  const second = right.getByRole("textbox", { name: "Side message" });
  await main.fill("Hold my place");
  await expect(desktop.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Hold my place",
  );
  await page.keyboard.press("Control+Shift+n");
  await second.fill("Study the coast");
  await right.getByRole("button", { name: "Tab actions" }).click();
  await page.getByRole("menuitem", { name: "Move to bottom" }).click();
  await expect(first).toHaveValue("Study the coast");
  await page.keyboard.press("Control+Shift+n");
  await second.fill("Study the hills");
  await second.press("Enter");
  await first.press("Enter");
  await expect(bottom.locator(".message.agent")).toContainText("Study the coast");
  await expect(right.locator(".message.agent")).toContainText("Study the hills");
  await expect(first).toHaveValue("");
  await expect(second).toHaveValue("");
  await first.fill("Coast notes");
  await second.fill("Hill notes");
  await bottom.locator(".message.user").click();
  await page.keyboard.press("Control+j");
  await expect(first).toBeFocused();
  await page.evaluate(() =>
    localStorage.setItem("tuki.shortcuts", JSON.stringify({ focus: "Ctrl+Shift+X" })),
  );
  await expect
    .poll(() =>
      page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
    )
    .toBe(true);
  await page.reload();
  await expect(first).toHaveValue("Coast notes");
  await expect(second).toHaveValue("Hill notes");
  await expect(main).toHaveValue("Hold my place");
  await expect(desktop.locator(".side-view")).toHaveCount(0);
  await main.focus();
  await page.setViewportSize({ width: 390, height: 740 });
  const visibleSide = page.getByRole("textbox", { name: "Side message" });
  await expect(visibleSide).toHaveCount(1);
  await expect(main).toBeHidden();
  await page.keyboard.press("Control+Shift+y");
  await expect(page.locator(".side-view:visible [data-model-trigger]")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(visibleSide).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(first).toHaveValue("Coast notes");
  await expect(second).toHaveValue("Hill notes");
  await right.locator(".message.user").click();
  await page.keyboard.press("Control+Shift+x");
  await expect(second).toBeFocused();
  await bottom.getByRole("button", { name: "Close panel" }).click();
  await expect(second).toHaveValue("Hill notes");
  await second.press("Enter");
  await expect(right.locator(".message.agent").last()).toContainText("Hill notes");
  await expect(main).toHaveValue("Hold my place");
});
