import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

const project = (page: Page) => page.locator(".center .crumb span");
const heading = (page: Page) => page.locator(".welcome h1").getByRole("button");

test("project menu opens the requested project and settings follow the available width", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Orchard");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("button", { name: "Project actions for Orchard" })).toBeVisible();
  await page
    .getByRole("button", { name: "Project actions for " + basename(workspace.dir) })
    .click();
  await page.getByRole("menuitem", { name: "Project settings", exact: true }).click();
  const shell = page.locator(".settings-shell");
  const rename = page.locator(".project-display[data-current] .project-rename");
  await expect(rename).toHaveAttribute("title", workspace.dir);
  await rename.click();
  const name = page.getByRole("textbox", { name: "Display name" });
  await name.fill("Unsaved name");
  await name.press("Escape");
  await expect(rename).toBeFocused();
  await expect(rename).toHaveText(basename(workspace.dir));
  await shell.evaluate((el) => (el.style.width = "355px"));
  await expect(page.getByRole("navigation", { name: "Preferences" })).toBeHidden();
  await page.getByRole("button", { name: "All settings" }).click();
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  await expect(page.getByLabel("Browser control for new threads")).toBeVisible();
  expect(await shell.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shell.evaluate((el) => (el.style.width = ""));
  await expect(page.getByRole("navigation", { name: "Preferences" })).toBeVisible();
});
test("removing and reopening a project updates Settings in both windows", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const settings = (viewer: Page) => viewer.getByRole("region", { name: "Projects" });
  const name = (viewer: Page) => settings(viewer).getByRole("textbox", { name: "Display name" });
  for (const viewer of [desktop, page]) {
    await viewer.keyboard.press("Control+Comma");
    await viewer.getByRole("button", { name: "Projects", exact: true }).click();
  }
  await settings(desktop).locator(".project-rename").click();
  await name(desktop).fill("Lake trails");
  await settings(desktop).getByRole("button", { name: "Save changes" }).click();
  await expect(settings(page).locator(".project-rename")).toHaveText("Lake trails");

  await expect(settings(page).getByRole("button", { name: "Remove project" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const remove = async () => {
    await page.getByRole("button", { name: "Project actions for Lake trails" }).click();
    await page.getByRole("menuitem", { name: "Remove project" }).click();
  };
  const dialog = page.getByRole("dialog", { name: "Remove project?" });
  await remove();
  await expect(dialog).toContainText(workspace.dir);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: "Project actions for Lake trails" })).toBeVisible();
  const threadId = await desktop.evaluate(
    (root) =>
      window.tuki.remote.request({
        type: "newThread",
        root,
        provider: null,
        draft: "",
        parentId: null,
      }),
    workspace.dir,
  );
  await remove();
  await dialog.getByRole("button", { name: "Remove project" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Another window has a new thread");
  await desktop.evaluate(
    (threadId) =>
      window.tuki.remote.request({
        type: "thread",
        threadId,
        action: { type: "setDraft", draft: "First words", draftRevision: 0 },
      }),
    threadId,
  );
  await dialog.getByRole("button", { name: "Remove project" }).click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  for (const viewer of [desktop, page]) {
    await expect(name(viewer)).toHaveCount(0);
    await settings(viewer).getByText("Removed projects").click();
    await expect(settings(viewer).getByText(workspace.dir, { exact: true })).toBeVisible();
  }
  await settings(desktop).getByRole("button", { name: "Reopen" }).click();
  for (const viewer of [desktop, page]) {
    await expect(settings(viewer).locator(".project-rename")).toHaveText("Lake trails");
    await expect(settings(viewer).getByText("Removed projects")).toHaveCount(0);
  }
});

test("reverted display edits follow the other viewer's next save", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  const form = (viewer: Page) => viewer.getByRole("region", { name: "Projects" });
  const name = (viewer: Page) => form(viewer).getByRole("textbox", { name: "Display name" });

  for (const viewer of [desktop, page]) {
    await viewer.keyboard.press("Control+Comma");
    await viewer.getByRole("button", { name: "Projects", exact: true }).click();
    await form(viewer).locator(".project-rename").click();
  }
  await name(page).fill("Notes");
  await name(page).clear();
  await pickIcon(page, "Rocket");
  await resetIcon(page);
  await name(desktop).fill("Field notes");
  await pickIcon(desktop, "Book open");
  await form(desktop).getByRole("button", { name: "Save changes" }).click();
  await expect(name(page)).toHaveValue("Field notes");
  await expect(form(page).locator(".lucide-book-open")).toBeVisible();
  await name(page).fill("Notebook");
  await name(page).press("Enter");
  await expect(form(desktop).locator(".project-rename")).toHaveText("Notebook");
  await expect(form(desktop).locator(".lucide-book-open")).toBeVisible();
});
async function pickIcon(page: Page, name: string, project?: string) {
  const ui = page.getByRole("region", { name: "Projects" });
  await (
    project
      ? ui.getByRole("button", { name: "Icon and color for " + project, exact: true })
      : ui.locator(".icon-trigger")
  ).click();
  await page.getByRole("combobox", { name: "Search icons" }).fill(name);
  await page.getByRole("gridcell", { name, exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
}
async function resetIcon(page: Page, project?: string) {
  const ui = page.getByRole("region", { name: "Projects" });
  await (
    project
      ? ui.getByRole("button", { name: "Icon and color for " + project, exact: true })
      : ui.locator(".icon-trigger")
  ).click();
  await page.getByRole("button", { name: "Use automatic icon", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
}
for (const client of ["Electron", "web"]) {
  test(`${client} saves and clears a project's display name and icon across viewers`, async ({
    workspace,
    page: web,
  }) => {
    const desktop = await workspace.open(peer);
    const [editor, observer] = client === "Electron" ? [desktop, web] : [web, desktop];
    const original = "Field notes";
    const alias = "יומן טיסה 42!";
    const neighbor = "Base camp";
    const settings = editor.getByRole("region", { name: "Projects" });
    const rename = (name: string) => settings.getByRole("button", { name, exact: true });
    const name = settings.getByRole("textbox", { name: "Display name" });

    const save = settings.getByRole("button", { name: "Save changes" });
    const sidebar = observer.getByRole("navigation", { name: "Projects" });
    const row = (name: string) => sidebar.getByRole("button", { name, exact: true });
    const menu = observer.getByRole("menu", { name: "New thread in project" });
    const item = (name: string) => menu.getByRole("menuitemradio", { name, exact: true });

    // Give the neighboring project its own overrides so replacing the entire map fails.
    await editor.keyboard.press("Control+Comma");
    await editor.getByRole("button", { name: "Projects", exact: true }).click();
    await rename(basename(workspace.dir)).click();
    await name.fill(neighbor);
    await pickIcon(editor, "Rocket");
    await save.click();
    await expect(heading(observer)).toHaveAccessibleName(neighbor);
    await expect(row(neighbor).locator(".lucide-rocket")).toBeVisible();

    await observer.getByRole("button", { name: "New project", exact: true }).click();
    await observer.getByRole("textbox", { name: "Project name" }).fill(original);
    await observer.getByRole("button", { name: "Create project" }).click();
    await expect(project(observer)).toHaveText(original);
    const root = await project(observer).getAttribute("title");
    if (!root) throw new Error("Missing working folder");

    await rename(original).click();
    await expect(name).toHaveAttribute("placeholder", original);
    await name.fill(alias);
    await expect(name).toHaveCSS("direction", "rtl");
    await pickIcon(editor, "Rocket", original);
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(rename(original)).toBeVisible();
    await expect(heading(observer)).toHaveAccessibleName(original);
    await expect(row(original).locator(".lucide-rocket")).toHaveCount(0);
    await rename(original).click();
    await name.fill(alias);
    await pickIcon(editor, "Rocket", original);
    await save.click();
    const checkDisplay = async (title: string) => {
      const direction = title === alias ? "rtl" : "ltr";
      await expect(heading(observer)).toHaveAccessibleName(title);
      await expect(heading(observer)).toHaveCSS("direction", direction);
      await expect(project(observer)).toHaveText(title);
      await expect(project(observer)).toHaveAttribute("title", root);
      await expect(row(title)).toHaveAttribute("title", root);
      await expect(row(neighbor)).toHaveAttribute("title", workspace.dir);
      await expect(row(neighbor).locator(".lucide-rocket")).toBeVisible();
      await heading(observer).click();
      await expect(item(title)).toHaveAttribute("aria-checked", "true");
      await expect(item(title).locator(".project-choice-name")).toHaveCSS("direction", direction);
      await expect(item(title)).toHaveAttribute("title", root);
      await expect(item(neighbor)).toHaveAttribute("aria-checked", "false");
      await expect(item(neighbor).locator(".lucide-rocket")).toBeVisible();
      for (const label of [row(title), item(title)]) {
        if (title === alias) await expect(label.locator(".lucide-rocket")).toBeVisible();
        else await expect(label.locator(".lucide-rocket")).toHaveCount(0);
      }
      await observer.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await observer.getByRole("button", { name: "Open thread sidebar" }).click();
      const details = observer.getByRole("region", { name: "Thread details" });
      await expect(details.getByText(title, { exact: true })).toHaveCSS("direction", direction);
      await observer.getByRole("button", { name: "Close thread sidebar" }).click();
    };

    await checkDisplay(alias);
    await observer.reload();
    await checkDisplay(alias);
    await editor.reload();
    await expect(heading(editor)).toHaveAccessibleName(neighbor);
    await expect(project(editor)).toHaveAttribute("title", workspace.dir);
    await editor.keyboard.press("Control+Comma");
    await editor.getByRole("button", { name: "Projects", exact: true }).click();
    await rename(alias).click();
    await expect(name).toHaveValue(alias);
    await expect(settings.locator(".lucide-rocket")).toHaveCount(2);
    await name.clear();
    await resetIcon(editor, alias);
    await save.click();
    await checkDisplay(original);
    await expect(rename(original)).toBeVisible();
    await observer.reload();
    await checkDisplay(original);
  });
}

test("a late display save preserves typing after reopening Settings", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const held = await page.evaluateHandle(() => {
    const remote = window.tuki.remote,
      original = remote.request;
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>(),
      done = Promise.withResolvers<void>();
    remote.request = async (command) => {
      if (command.type === "setProjectDisplay") {
        ready.resolve();
        await release.promise;
        try {
          return await original(command);
        } finally {
          done.resolve();
        }
      }
      return original(command);
    };
    return {
      ready: ready.promise,
      resume() {
        remote.request = original;
        release.resolve();
        return done.promise;
      },
    };
  });
  const name = page.getByRole("textbox", { name: "Display name" });
  const settings = async () => {
    await page.keyboard.press("Control+Comma");
    await page.getByRole("button", { name: "Projects", exact: true }).click();
  };
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Projects", exact: true }).click();
  await settings();
  await page.locator(".project-rename").click();
  await name.fill("Map");
  await page
    .getByRole("region", { name: "Projects" })
    .getByRole("button", { name: "Save changes" })
    .click();
  await held.evaluate((g) => g.ready);
  await page.keyboard.press("Escape");
  await settings();
  await name.fill("Map details");
  await pickIcon(page, "Rocket");
  await held.evaluate((g) => g.resume());
  await held.dispose();
  await expect(desktop.locator(".project-rename")).toHaveText("Map");
  await expect(name).toHaveValue("Map details");
  await expect(page.locator(".project-display .lucide-rocket")).toBeVisible();
});

test("creation previews the name and can pin even the suggested color", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const name = page.getByRole("textbox", { name: "Project name" });
  await expect(name).toBeFocused();
  await name.fill("Weather");
  const trigger = page.locator(".project-entry .icon-trigger");
  await expect(trigger.locator(".lucide-cloud-rain")).toHaveAttribute("data-color", "blue");
  await trigger.click();
  await page.getByRole("radio", { name: "Blue", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Use automatic color", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await name.fill("Podcast");
  await expect(trigger.locator(".lucide-headphones")).toHaveAttribute("data-color", "blue");
  await name.press("Enter");
  const row = page
    .getByRole("button", { name: "Podcast", exact: true })
    .locator(".lucide-headphones");
  await expect(row).toHaveAttribute("data-color", "blue");
  await page.reload();
  await expect(row).toHaveAttribute("data-color", "blue");
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "More settings for Podcast" }).click();
  await page.getByRole("button", { name: "New thread defaults" }).click();
  await expect(page.locator("#model-scope option:checked")).toContainText("Podcast");
});
