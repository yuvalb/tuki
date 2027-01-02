import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect, type Page } from "@playwright/test";

test("settings persist and project defaults apply to new threads", async ({
  desktop: { page, workspace, button, prompt, send },
}) => {
  await send("Original model");
  await expect(page.getByText("Received: Original model")).toBeVisible();
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  const recovery = page.getByRole("checkbox", { name: /Automatically resume interrupted threads/ });
  await expect(recovery).toBeChecked();
  await recovery.click();
  await expect(recovery).not.toBeChecked();
  await page.getByRole("button", { name: "General", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Tuki", exact: true })).toBeChecked();
  await page.getByText("Light", { exact: true }).click();
  await page.getByRole("button", { name: "Chat & dictation", exact: true }).click();
  await page
    .getByRole("group", { name: "Send message" })
    .getByRole("button", { name: /(\+ |⌘)Enter$/ })
    .click();
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await expect(page.locator(".project-rename").first()).toHaveAttribute("title", workspace);
  await button("Threads").click();
  const model = page.getByRole("button", { name: "Default model", exact: true });
  await model.click();
  const search = page.getByPlaceholder("Search models");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(model).toBeFocused();
  await model.click();
  await search.fill("Other");
  await page.getByRole("option", { name: /Other.*Claude Code/ }).click();
  await expect(model).toHaveText("Other · Claude Code");
  await page.locator("#model-scope").selectOption(workspace);
  await model.click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(model).toHaveText("Codex · Agent default");
  await model.click();
  await page.getByRole("option", { name: "Inherit Other · Claude Code", exact: true }).click();
  await expect(model).toHaveText("Inherit Other · Claude Code");
  await model.click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(model).toHaveText("Codex · Agent default");
  await page.keyboard.press("Escape");
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Claude Code, Demo/);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Claude Code/);
  await prompt().fill("New line");
  await prompt().press("Enter");
  await expect(prompt()).toHaveValue("New line\n");
  await button("New thread in workspace").click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex, Demo/);
  await prompt().fill("Keep the project draft");
  await page.keyboard.press("Control+n");
  await expect(prompt()).toHaveValue("");
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Codex, Demo/);
  await button("New thread in No Project").click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Claude Code, Other/);
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await expect(recovery).not.toBeChecked();
  await page.getByRole("button", { name: "Backups & reset", exact: true }).click();
  await button("Restore defaults").click();
  await button("Reset settings").click();
  await page.getByRole("button", { name: "Threads", exact: true }).click();
  await expect(recovery).toBeChecked();
  await expect(model).toHaveText("Claude Code · Agent default");
  await page.locator("#model-scope").selectOption(workspace);
  await expect(model).toHaveText("Inherit Claude Code · Agent default");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "tuki");
});

async function importTheme(page: Page, accent: string) {
  await page.evaluate((accent) => {
    const state = {
      theme: "tuki",
      customThemes: {
        tuki: { appearance: "dark", colors: { accent } },
        "tuki-custom": { appearance: "light", colors: { accent: "#884422" } },
      },
    };
    localStorage.setItem("tuki.preferences", JSON.stringify({ state }));
  }, accent);
  await page.reload();
}

test("a custom theme named tuki survives desktop import and stays selectable", async ({
  desktop: { page },
}) => {
  await importTheme(page, "#55bcff");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "tuki-custom-2");
  await expect(root).toHaveCSS("--accent", "#55bcff");
  await page.keyboard.press("Control+Comma");
  const choice = (name: string) => page.getByRole("radio", { name, exact: true });
  await expect(choice("tuki-custom-2")).toBeChecked();
  await choice("Tuki").click();
  await expect(root).toHaveAttribute("data-theme", "tuki");
  await expect(root).not.toHaveAttribute("data-appearance");
  await choice("tuki-custom").click();
  await expect(root).toHaveCSS("--accent", "#884422");
  await page.reload();
  await expect(root).toHaveAttribute("data-theme", "tuki-custom");
});

test("desktop import keeps a low-contrast palette without applying it", async ({
  desktop: { page },
}) => {
  await importTheme(page, "#1166cc");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const saved = page.getByRole("radio", { name: "tuki-custom-2", exact: true });
  await expect(saved).toBeVisible();
  const builtIn = page.getByRole("radio", { name: "Tuki", exact: true });
  await expect(builtIn).toBeChecked();
  await saved.click();
  await expect(page.getByRole("alert").filter({ hasText: "accent on background" })).toBeVisible();
  await expect(builtIn).toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "tuki");
  await page.getByRole("radio", { name: "tuki-custom", exact: true }).click();
  await expect(page.locator("html")).toHaveCSS("--accent", "#884422");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
