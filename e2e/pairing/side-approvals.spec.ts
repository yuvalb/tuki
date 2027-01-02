import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 1440, height: 920 } });

test("the same side chat code identifies each approval and each answer", async ({
  workspace,
  context,
  page: web,
}) => {
  const trace = join(workspace.dir, "peer.jsonl");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  const { desktop, close } = await openPhone(
    {
      open: (script, options) =>
        workspace.open(script, { ...options, TUKI_TEST_SIDE_TRACE: trace }),
    },
    phone,
  );
  const main = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
  const rows = (page: Page) => page.locator(".sidebar .thread-name, .phone-threads button");
  const parent = "Revise the garden twice";
  try {
    // The Windows caption buttons follow the native window, even in a wider emulated viewport.
    const win = await workspace.application.browserWindow(desktop);
    await win.evaluate((window) => window.setContentSize(1024, 720));
    await button(desktop, "Settings").click();
    await desktop.getByRole("button", { name: "Projects", exact: true }).click();
    const projects = desktop.getByRole("region", { name: "Projects" });
    await projects.locator(".project-rename").first().click();
    await projects.getByRole("textbox", { name: "Display name" }).fill("Atlas");
    await projects.getByRole("button", { name: "Save changes" }).click();
    await expect(projects.locator(".project-rename").first()).toContainText("Atlas");
    await desktop.keyboard.press("Escape");
    await main(desktop).fill(parent);
    await main(desktop).press("Enter");
    await expect(web.locator(".message.agent")).toContainText("Updated the garden notes.");
    const tabs = desktop.getByRole("tablist", { name: "Right panel" }).getByRole("tab");
    for (const count of [1, 2]) {
      await main(desktop).fill("/side approval");
      await main(desktop).press("Enter");
      await expect(tabs).toHaveCount(count);
      await expect(button(desktop, "Allow once")).toBeVisible();
      await expect(main(desktop)).toHaveValue("");
    }
    const labels = await tabs.allTextContents();
    expect(new Set(labels).size).toBe(2);
    for (const label of labels) expect(label).toMatch(/^#[a-f0-9-]+ approval$/);
    await button(phone, "Threads").tap();
    await expect(
      phone.locator(".phone-threads strong").filter({ hasText: "approval" }),
    ).toHaveCount(2);

    for (const label of labels)
      await expect(phone.getByRole("button", { name: label })).toBeVisible();
    await button(desktop, "Close panel").click();
    for (const page of [desktop, web, phone]) {
      for (const label of labels) {
        const row = rows(page).filter({ hasText: label });
        await expect(row).toHaveCount(1);
        await expect(row).toBeVisible();
        await expect(row).toHaveAccessibleName(/Needs attention/);
      }
    }
    const fold = button(web, "Side chats for " + parent + " (2)");
    const marker = rows(web).filter({ hasText: labels[0]! }).getByLabel("Needs attention");
    const color = await marker.evaluate((icon) => getComputedStyle(icon).color);
    await fold.click();
    await expect(fold).toHaveAccessibleDescription("Needs attention");
    await expect(fold.locator("small")).toHaveCSS("color", color);
    await expect(rows(web).filter({ hasText: labels[0]! })).toBeHidden();
    await fold.click();
    const project = button(web, "Atlas");
    await project.click();
    await expect(project).toHaveAccessibleDescription("2 need attention");
    await expect(fold).toBeHidden();
    await project.click();
    await expect(rows(web).filter({ hasText: labels[0]! })).toBeVisible();
    const actions = button(web, "Actions for " + labels[0]!);
    await actions.click();
    await expect(web.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(actions).toBeVisible();
    await expect(rows(web).filter({ hasText: labels[0]! })).toBeVisible();
    await web.keyboard.press("Escape");
    const pending = "Needs attention " + labels[1]!;
    await button(desktop, "Side chats").click();
    await desktop.getByRole("menuitem", { name: pending, exact: true }).click();
    const selected = desktop.getByRole("tab", { selected: true, name: pending, exact: true });
    await expect(selected).toBeInViewport();
    await rows(web).filter({ hasText: labels[0]! }).click();
    await expect(web.locator(".center .crumb strong")).toHaveText(parent);
    await expect(
      web.getByRole("tab", { selected: true, name: "Needs attention " + labels[0]! }),
    ).toBeVisible();
    await expect(button(web, "Allow once")).toBeVisible();
    await button(web, "Close panel").click();
    await expect(web.locator(".center .crumb strong")).toHaveText(parent);
    for (const i of [1, 0]) {
      await rows(phone).filter({ hasText: labels[i]! }).tap();
      await expect(button(phone, "Allow once")).toBeVisible();
      await expect(phone.getByText("Read index.html", { exact: true })).toBeVisible();

      await expect(phone.locator(".phone-title strong")).toHaveText(labels[i]!);
      if (i) {
        await phone.setViewportSize({ width: 320, height: 640 });
        const heading = phone.locator(".phone-title strong");
        await expect(heading).toBeInViewport();
        expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await button(phone, "Threads").tap();

        await expect(rows(phone).filter({ hasText: labels[0]! })).toBeInViewport();
        await phone.setViewportSize({ width: 390, height: 844 });
      }
    }
    await button(phone, "Deny").tap();
    await expect(phone.locator(".message.agent")).toContainText("Permission: deny");
    const answered = rows(web).filter({ hasText: labels[0]! });
    await expect(answered).toBeVisible();
    await expect(answered).not.toHaveAccessibleName(/Needs attention/);
    await expect(rows(web).filter({ hasText: labels[1]! })).toHaveAccessibleName(/Needs attention/);
    await expect(selected).toBeInViewport();
    await selected.click();
    await button(desktop, "Allow once").click();
    await expect(desktop.locator(".side-view .message.agent")).toContainText("Permission: once");
    await button(phone, "Threads").tap();
    await phone.locator(".phone-threads").getByText(parent, { exact: true }).tap();
    for (const [index, page] of [web, desktop].entries()) {
      await main(page).fill("@appro");
      const options = page.getByRole("option", { name: /Append last answer/ });
      await expect(options).toHaveCount(2);

      for (const label of labels)
        await expect(
          page.getByRole("option", { name: label + " Append last answer", exact: true }),
        ).toContainText(label);
      await page.getByRole("option", { name: labels[index]! }).click();
      const expected = "From approval\nPermission: " + (index ? "once" : "deny");
      for (const viewer of [web, desktop, phone]) await expect(main(viewer)).toHaveValue(expected);
    }
    await button(web, "Attach").click();
    await web.getByRole("menuitem", { name: "Reference a project file" }).click();
    const picker = web.getByRole("dialog").getByRole("option", { name: /approval/ });
    await expect(picker).toHaveCount(2);

    for (const label of labels)
      await expect(web.getByRole("option", { name: label, exact: true })).toContainText(label);
    await web.getByRole("combobox").fill(labels[0]!.split(" ")[0]!);
    await expect(picker).toHaveCount(1);
    await web.getByRole("option", { name: labels[0]! }).click();
    await expect(main(phone)).toHaveValue(
      "From approval\nPermission: once\n\nFrom approval\nPermission: deny",
    );
    const events = (await readFile(trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toHaveLength(5);
    expect(events[0].text).toBe(parent);
    for (const event of events.slice(1, 3)) {
      expect(event.text).toContain(parent);
      expect(event.text).toContain("Updated the garden notes.");
      expect(event.text).toMatch(/Side question:\napproval$/);
    }
    expect(events[1].peer).not.toBe(events[2].peer);
    expect(events.slice(3)).toEqual([
      { peer: events[1].peer, decision: "deny" },
      { peer: events[2].peer, decision: "once" },
    ]);
  } finally {
    await phone.close();
    await close();
  }
});
