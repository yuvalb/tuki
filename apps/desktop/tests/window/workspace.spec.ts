import { runShellCommand, test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";

test("tabs, file viewer, git, shell, settings, palette and resizing", async ({
  desktop: { page, app, button, prompt },
}) => {
  const info = test.info();
  const failedFonts = await page.evaluate(async () => {
    await Promise.allSettled([...document.fonts].map((font) => font.load()));
    return [...document.fonts].filter((font) => font.status === "error").map((font) => font.family);
  });
  expect(failedFonts).toEqual([]);
  await page.screenshot({ path: info.outputPath("welcome.png") });
  await button("Files").click();
  await page.getByTitle("index.html", { exact: true }).click();
  await expect(button("Attach file")).toBeVisible();
  await button("Attach file").click();
  await expect(prompt()).toHaveValue(/index.html/);
  await button("Open HTML").click();
  await page.getByRole("button", { name: /^Offline preview/ }).click();
  await expect(page.getByText("Offline preview")).toBeVisible();
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow, WebContentsView }) => {
        const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((child) =>
          child.getVisible(),
        );
        if (view instanceof WebContentsView)
          return view.webContents.executeJavaScript('document.querySelector("h1")?.textContent');
      }),
    )
    .toBe("Tuki preview");
  await page.keyboard.press("Control+t");
  await expect(page.getByLabel("Browser address")).toBeVisible();
  await button("Paste HTML").click();
  await page.getByRole("textbox", { name: "HTML source" }).fill("<h1>Browser smoke test</h1>");
  await button("Render in new tab").click();
  await expect(page.locator(".panel-tab[data-page]")).toHaveCount(3);
  await button("Close panel").click();
  await button("Changes").click();
  await expect(
    page.getByLabel("Git changes").getByText("index.html", { exact: true }),
  ).toBeVisible();
  await button("Close panel").click();
  await button("Terminal").click();
  await runShellCommand(page, "echo TUKI_SHELL");
  await expect(page.locator(".xterm-rows").first()).toContainText("TUKI_SHELL");
  await button("New terminal").click();
  const second = button(/^Terminal 2(?:, .+)?$/);
  await expect(second).toBeVisible();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await button("Close terminal panel").click();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands and threads" }).fill("Settings");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("option", { name: /Settings/ }).click();
  await expect(page.getByRole("heading", { name: /^Appearance\b/, level: 2 })).toBeVisible();
  const light = page.getByRole("radio", { name: "Light", exact: true });
  await light.click();
  await expect(light).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(790, 580));
  await page.keyboard.press("Control+Shift+b");
  await expect(page.locator(".tuki-browser")).toBeVisible();
  await expect(prompt()).toBeVisible();
});

test("a remapped New thread keeps the active project across the keyboard, sidebar and palette", async ({
  desktop: { page, workspace, prompt, button },
}) => {
  await page.keyboard.press("Control+Slash");
  await button(/Change New thread$/).click();
  await page.getByLabel("Record shortcut").press("Control+Shift+KeyY");
  await expect(page.getByRole("status").filter({ hasText: "Choose approval mode" })).toBeVisible();
  await button("Swap").click();
  await expect(button(/Change Choose approval mode$/)).toHaveText(
    process.platform === "darwin" ? "⌘N" : "Ctrl+N",
  );
  await page.keyboard.press("Escape");
  await page.reload();
  const keys = process.platform === "darwin" ? "⇧⌘Y" : "Ctrl Shift Y";
  const sidebar = page.locator(".shortcuts").getByRole("button", { name: /^New thread/ });
  await expect(sidebar).toHaveAttribute("data-tooltip", "New thread · " + keys);
  const folder = page.locator(".center .crumb span");
  const current = page.locator('.thread-name[aria-current="page"]');
  async function startDraft(open: () => Promise<void>, text: string) {
    await prompt().fill(text);
    await expect(current).toHaveCount(1);
    await open();
    await expect(prompt()).toHaveValue("");
    await expect(current).toHaveCount(0);
    await expect(folder).toHaveAttribute("title", workspace);
  }
  await startDraft(() => page.keyboard.press("Control+Shift+y"), "Keyboard draft");
  await startDraft(() => sidebar.click(), "Sidebar draft");
  await startDraft(async () => {
    await page.keyboard.press("Control+k");
    await page.getByRole("combobox", { name: "Commands and threads" }).fill("New thread");
    const command = page
      .getByRole("option", { name: /^New thread/ })
      .filter({ has: page.locator("kbd") });
    await expect(command.locator("kbd")).toHaveText(keys);
    await command.click();
  }, "Palette draft");
  await page.keyboard.press("Control+k");
  await page
    .getByRole("combobox", { name: "Commands and threads" })
    .fill("New thread in No Project");
  await page.getByRole("option", { name: "New thread in No Project", exact: true }).click();
  await expect(folder).toHaveText("No Project");
});

test("a blank composer stays out of the sidebar and the panel offers keyboard shortcuts", async ({
  desktop: { page, app, button, prompt },
}) => {
  await expect(button("New Codex thread")).toHaveCount(0);
  const rows = page.locator(".thread-name");
  await expect(rows).toHaveCount(1);
  await page.keyboard.press("Control+n");
  await expect(page.locator(".thread-name[aria-current]")).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  const picker = button(/^Select model,/);
  await expect(picker).toHaveText("Demo");
  await expect(picker).toHaveAccessibleName("Select model, Claude Code, Demo");
  await expect(picker.locator(".agent-icon")).toBeVisible();
  await prompt().fill("Draft example");
  await expect(rows).toHaveCount(2);
  await button("New thread in workspace").click();
  await expect(prompt()).toHaveValue("");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1240, 760));
  await button("Files").click();
  const borders = page.locator(".split");
  await expect(borders).toHaveCount(2);
  for (const border of await borders.all()) {
    await expect(border).toBeVisible();
    await expect(border).toHaveCSS("width", "1px");
  }
  await button("Add tab").click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("Contexts")).toHaveCount(0);
  await expect(menu.locator("kbd")).toHaveText(
    process.platform === "darwin"
      ? ["⇧⌘N", "⇧⌘E", "⇧⌘G", "⌘T", "⌃`"]
      : ["Ctrl Shift N", "Ctrl Shift E", "Ctrl Shift G", "Ctrl T", "Ctrl `"],
  );
  await expect(menu.getByRole("menuitem", { name: /New browser page/ })).toHaveAttribute(
    "aria-keyshortcuts",
    process.platform === "darwin" ? "Meta+T" : "Control+T",
  );
  await menu.getByRole("menuitem", { name: /Terminal/ }).click();
  await expect(page.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator(".side-view .xterm-helper-textarea")).toBeAttached();
  await page.keyboard.press("Control+Backquote");
  await expect(page.locator(".side-view")).toHaveCount(0);
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  const contexts = page.getByRole("switch", { name: "Contexts" });
  await contexts.click();
  await expect(contexts).toBeChecked();
  await page.keyboard.press("Escape");
  await button("Contexts").click();
  await expect(page.locator("#center").getByRole("region", { name: "Contexts" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await expect(prompt()).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(prompt()).toBeVisible();
});

test("terminal stays alive while switching to a saved conversation", async ({
  desktop: { page, app, button, prompt, send },
}) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(940, 740));
  await send("old message");
  await expect(page.getByText("Received: old message")).toBeVisible();
  await button("New thread in workspace").click();
  await expect(page.locator(".thread-name[aria-current]")).toHaveCount(0);
  await prompt().fill("New draft");
  await expect(page.locator(".thread-name")).toHaveCount(2);
  await page.reload();
  await expect(prompt()).toHaveValue("New draft");
  await button("Terminal").click();
  await runShellCommand(page, "echo first-check");
  await expect(page.locator(".xterm-rows").first()).toContainText("first-check");
  const projects = page.getByRole("navigation", { name: "Projects" });
  await expect(projects).toBeHidden();
  await button("Toggle sidebar").click();
  await projects.getByText("old message", { exact: true }).click();
  await expect(page.getByText("Received: old message")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Terminal" })).toHaveCount(0);
  await button("Terminal").click();
  await expect(page.locator(".xterm-rows").first()).toContainText("first-check");
});
