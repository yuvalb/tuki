import { basename } from "node:path";
import { expect } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";
import { openThreadActions } from "../fixtures/desktop.ts";

test("sidebar reopens each parent's side chat and draft after switching, closing and restarting", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 920 });
  const main = page.getByRole("textbox", { name: "Message", exact: true });
  const side = page.getByRole("textbox", { name: "Side message" });
  const projects = page.getByRole("navigation", { name: "Projects", exact: true });
  const row = (title: string) => projects.getByText(title, { exact: true });
  const parent = page.locator(".center .crumb strong");
  for (const name of ["Route plan", "Packing list"]) {
    if (name === "Packing list") await page.keyboard.press("Control+n");
    await expect(main).toHaveValue("");
    await main.fill(name);
    await main.press("Enter");
    await expect(page.getByText("Received: " + name, { exact: true })).toBeVisible();
    await main.fill("Main draft for " + name);
  }
  for (const [name, question] of [
    ["Route plan", "Tide times"],
    ["Packing list", "Rain gear"],
  ] as const) {
    await openThreadActions(page, name);
    await page.getByRole("menuitem", { name: /New side chat/ }).click();
    await expect(parent).toHaveText(name);
    await expect(side).toHaveValue("");
    await side.fill(question);
    await side.press("Enter");
    await expect(page.getByRole("tab", { name: question })).toBeVisible();
    await side.fill("Follow up on " + question);
    await expect(row(question)).toBeVisible();
  }
  const check = async (name: string, question: string) => {
    await row(question).click();
    await expect(parent).toHaveText(name);
    await expect(main).toHaveValue("Main draft for " + name);
    await expect(side).toHaveValue("Follow up on " + question);
    await expect(page.getByRole("tab", { name: question, selected: true })).toHaveCount(1);
    await expect(page.locator(".message.user").getByText(question, { exact: true })).toBeVisible();
  };
  await row("Route plan").click();
  await expect(side).toHaveValue("Follow up on Tide times");
  await check("Route plan", "Tide times");
  const fold = projects.getByRole("button", { name: "Side chats for Route plan (1)" });
  await fold.press("Enter");
  await expect(row("Tide times")).toBeHidden();
  await expect(side).toHaveValue("Follow up on Tide times");
  await fold.press("Space");
  await page.getByRole("button", { name: "Close Tide times tab" }).click();
  await expect(side).toBeHidden();
  await check("Packing list", "Rain gear");
  await check("Route plan", "Tide times");
  const project = projects.getByRole("button", { name: basename(workspace.dir), exact: true });
  await project.press("Enter");
  await expect(row("Tide times")).toBeHidden();
  await page.getByRole("button", { name: "Close Tide times tab" }).click();
  await page.getByRole("button", { name: "Side chats", exact: true }).click();
  await page.getByRole("menuitem", { name: "Tide times", exact: true }).click();
  await expect(row("Tide times")).toBeVisible();
  await workspace.close();
  await workspace.open(peer);
  await check("Packing list", "Rain gear");
  await check("Route plan", "Tide times");
});

test.describe("touch panel tabs", () => {
  test.use({ hasTouch: true, viewport: { width: 1280, height: 800 } });

  test("tapping the icon selects a tab and the menu closes only that tab", async ({
    workspace,
    page,
  }) => {
    await workspace.open(peer);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const files = page.getByRole("tab", { name: "Files" });
    const chat = page.getByRole("tab", { name: /Side chat/ });
    await button("Side chats").tap();
    await page.getByRole("menuitem", { name: "New side chat" }).tap();
    await button("Add tab").tap();
    await page.getByRole("menuitem", { name: /^Files/ }).tap();
    await chat.tap();
    await expect(button("Close Files tab")).toBeHidden();
    await files.tap({ position: { x: 15, y: 14 } });
    await expect(files).toHaveAttribute("aria-selected", "true");
    await button("Tab actions").tap();
    await page.getByRole("menuitem", { name: "Close tab", exact: true }).tap();
    await expect(files).toHaveCount(0);
    await expect(chat).toHaveAttribute("aria-selected", "true");
  });
});

test("a touch on the leading icon selects a tab even with a mouse attached", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.keyboard.press("Control+Shift+e");
  const files = page.getByRole("tab", { name: "Files" });
  await expect(files).toBeVisible();
  await page.getByRole("button", { name: "Add tab", exact: true }).click();
  await page.getByRole("menuitem", { name: /^New browser page/ }).click();
  const close = page.getByRole("button", { name: "Close Files tab" });
  await expect(close).toHaveCSS("opacity", "0");
  const box = (await close.boundingBox())!;
  const input = await page.context().newCDPSession(page);
  await input.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await input.detach();
  await expect(files).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "New page" })).toBeVisible();
});

test("middle-click closes only the targeted panel tab and keeps a blank side chat", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  for (const page of [desktop, web]) {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const chat = page.getByRole("tab", { name: /Side chat/ });
    const files = page.getByRole("tab", { name: "Files" });
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await button("Side chats").click();
    await page.getByRole("menuitem", { name: "New side chat" }).click();
    await expect(chat).toBeVisible();
    const label = (await chat.innerText()).trim();
    await button("Add tab").click();
    await page.getByRole("menuitem", { name: /^Files/ }).click();
    await expect(files).toHaveAttribute("aria-selected", "true");
    await message.focus();
    await chat.click({ button: "right" });
    await expect(chat).toBeVisible();
    await page.keyboard.press("Escape");
    await message.focus();
    await chat.hover();
    await page.mouse.down({ button: "middle" });
    await expect(message).toBeFocused();
    await expect(chat).toBeVisible();
    await page.mouse.up({ button: "middle" });
    await expect(chat).toHaveCount(0);
    await expect(files).toHaveAttribute("aria-selected", "true");
    await expect(message).toBeFocused();
    await button("Add tab").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expect(chat).toHaveAttribute("aria-selected", "true");
    await chat.click({ button: "middle" });
    await expect(files).toBeFocused();
    await files.click({ button: "middle" });
    await expect(button("Open thread sidebar")).toBeFocused();
  }
});

test("active tabs stay inside the strip when the panel narrows", async ({ workspace, page }) => {
  await workspace.open(peer);
  const terminal = Promise.withResolvers<void>();
  await page.route(/\/TerminalPanel-[^/]+\.js/, async (route) => {
    await terminal.promise;
    await route.fallback();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Plan the route");
  await message.press("Enter");
  const original = page.locator(".thread-name").filter({ hasText: "Plan the route" });
  await expect(original).toBeVisible();
  const active = page.locator(".panel-tab[aria-selected=true]");
  const insideStrip = () =>
    expect
      .poll(() =>
        active.evaluate((tab) => {
          const strip = tab.closest(".panel-tabs")!.getBoundingClientRect();
          const rect = tab.getBoundingClientRect();
          return rect.left >= strip.left - 1 && rect.right <= strip.right + 1;
        }),
      )
      .toBe(true);
  await page.keyboard.press("Control+Shift+g");
  for (const label of [
    "Files",
    "Terminal",
    "New browser page",
    "Thread details",
    "New side chat",
  ]) {
    await page.getByRole("button", { name: "Add tab", exact: true }).click();
    const item = page.getByRole("menuitem", { name: new RegExp("^" + label) });
    if (label === "New browser page") {
      await expect(page.getByText("Opening terminal…")).toBeVisible();
      await item.hover();
      await expect(item).toBeFocused();
      terminal.resolve();
      await expect(page.locator(".xterm-helper-textarea")).toBeAttached();
      await expect(item).toBeFocused();
    }
    await item.click();
    await expect(
      page.getByRole("tab", {
        selected: true,
        name:
          label === "New side chat"
            ? "Side chat"
            : label === "New browser page"
              ? "New page"
              : label,
      }),
    ).toBeVisible();
    await insideStrip();
  }
  await page.setViewportSize({ width: 1190, height: 900 });
  await insideStrip();
  await page.getByRole("tab", { name: "Terminal" }).click();
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused();
  await page.getByRole("tab", { name: "Thread details" }).click();
  await page.getByRole("button", { name: "New thread in No Project" }).click();
  await page.getByRole("button", { name: "Open thread sidebar" }).click();
  await expect(active).toHaveText("Thread details");
  await expect(page.locator(".panel-tab")).toHaveCount(1);
  await original.click();
  await expect(original).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".panel-tab")).toHaveCount(6);
  await expect(active).toHaveText("Thread details");
  await insideStrip();
});

test("closing the creator's tab keeps another viewer's pending side draft", async ({
  page: web,
  workspace,
}) => {
  const edit = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { command } = JSON.parse(String(frame));
      if (command?.action?.type === "setDraft" && command.action.draft === "Crossing")
        edit.resolve(() => server.send(frame));
      else server.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  const main = desktop.getByRole("textbox", { name: "Message", exact: true });
  await main.fill("Route plan");
  await main.press("Enter");
  await expect(web.locator(".message.agent")).toContainText("Route plan");
  await desktop.getByRole("button", { name: "Side chats", exact: true }).click();
  await desktop.getByRole("menuitem", { name: "New side chat" }).click();
  const side = web.getByRole("textbox", { name: "Side message" });
  const menu = desktop.getByRole("button", { name: "Side chats", exact: true });
  await web.getByRole("button", { name: "Side chats", exact: true }).click();
  await web.getByRole("menuitem", { name: "Side chat", exact: true }).click();
  await expect(side).toBeVisible();
  // Hold the edit until the creator's later main draft reaches this viewer.
  await side.fill("Crossing");
  const release = await edit.promise;
  await desktop.getByRole("button", { name: "Close Side chat tab" }).click();
  await main.fill("Keep the map");
  await expect(web.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
    "Keep the map",
  );
  release();
  await expect(side).toHaveValue("Crossing");
  await menu.click();
  await desktop.getByRole("menuitem", { name: "Side chat", exact: true }).click();
  await expect(desktop.getByRole("textbox", { name: "Side message" })).toHaveValue("Crossing");
  await web.reload();
  await expect(side).toHaveValue("Crossing");
});

for (const target of ["side chat", "main chat"])
  test(
    "a delayed watch update keeps focus in the " + target + " after a page switch",
    async ({ page, workspace }) => {
      let hold = false;
      const pending: (() => void)[] = [];
      await page.routeWebSocket("**/client", (viewer) => {
        const server = viewer.connectToServer();
        server.onMessage((message) => {
          const view = JSON.parse(String(message)).view;
          if (hold && (pending.length || (view && !view.side)))
            pending.push(() => viewer.send(message));
          else viewer.send(message);
        });
      });
      await workspace.open(peer);
      await page.getByRole("button", { name: "Side chats" }).click();
      await page.getByRole("menuitem", { name: "New side chat" }).click();
      const editor = page.getByRole("textbox", { name: "Side message", exact: true });
      await expect(editor).toBeFocused();
      hold = true;
      await page.keyboard.press("Control+t");
      await expect(page.getByLabel("Browser address")).toBeFocused();
      await expect.poll(() => pending.length).toBeGreaterThan(0);
      await page.getByRole("tab", { name: /Side chat/ }).click();
      await editor.fill("Keep writing");
      await expect(editor).toBeFocused();
      pending.shift()!();
      await expect(editor).toHaveCount(0);
      const main = page.getByRole("textbox", { name: "Message", exact: true });
      if (target === "main chat") await main.focus();
      hold = false;
      for (const send of pending) send();
      await expect(editor).toHaveValue("Keep writing");
      await expect(target === "main chat" ? main : editor).toBeFocused();
    },
  );

test("an edit in the main chat preserves focus on a side answer link", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  for (const [reader, editor] of [
    [desktop, web],
    [web, desktop],
  ] as const) {
    const main = reader.getByRole("textbox", { name: "Message", exact: true });
    await main.fill("/side Read [the guide](guide.md)");
    await main.press("Enter");
    const side = reader.locator(".side-view");
    await expect(side.getByRole("button", { name: "Add to chat" })).toBeEnabled();
    const link = side.locator(".message.agent").getByRole("link", { name: "the guide" });
    await link.focus();
    await expect(link).toBeFocused();
    const draft = reader === desktop ? "First edit" : "Second edit";
    await editor.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
    await expect(main).toHaveValue(draft);
    await expect(link).toBeFocused();
  }
});

test("Thread details recover from damaged tabs in Electron and narrow web", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open("capabilities.ts");
  await web.setViewportSize({ width: 320, height: 720 });
  for (const page of [desktop, web]) {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const open = button("Open thread sidebar");
    const details = page.getByRole("region", { name: "Thread details" });
    const tab = page.getByRole("tab", { name: "Thread details" });
    await page.evaluate(() => sessionStorage.setItem("panelTabs", "{"));
    await page.addInitScript(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "lastThread" || key === "tuki.selectedThread")
          throw new DOMException("Storage full", "QuotaExceededError");
        write.call(this, key, value);
      };
    });
    await page.reload();
    await expect(open).toHaveAttribute("aria-expanded", "false");
    await expect(open).toBeInViewport({ ratio: 1 });
    await open.press("Enter");
    await expect(tab).toBeFocused();
    await expect(details.getByText("Project", { exact: true })).toBeVisible();
    await expect(details.getByText("Status", { exact: true })).toBeVisible();
    await expect(details.getByText("No linked pull requests or issues.")).toBeVisible();
    expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const hint = page.getByRole("tooltip");
    await expect(hint).toHaveText("Thread details");
    await tab.press("Escape");
    await expect(hint).toHaveCount(0);
    await expect(tab).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    await open.click();
    const draft = page === desktop ? "Desktop side draft" : "Web side draft";
    const sideMessage = page.getByRole("textbox", { name: "Side message" });
    await details.getByRole("button", { name: "New side chat" }).click();
    await sideMessage.fill(draft);
    const label = await page.getByRole("tab", { selected: true, name: /Side chat/ }).innerText();
    await button("Close " + label + " tab").click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await page.evaluate(() => {
      const id = sessionStorage.getItem("lastThread")!;
      sessionStorage.setItem(
        "panelTabs",
        JSON.stringify({
          stale: { tabs: 1 },
          [id]: { tabs: ["gone", "constructor", "details", "details"], active: "details" },
        }),
      );
    });
    await page.reload();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tablist", { name: "Right panel" }).getByRole("tab")).toHaveCount(
      1,
    );
    if (page === desktop) {
      await expect(button("Close thread sidebar")).toHaveAttribute("aria-expanded", "true");
      await button("Close thread sidebar").click();
      await expect(details).toHaveCount(0);
      await open.click();
    }
    await details.getByRole("button", { name: label, exact: true }).click();
    await expect(sideMessage).toHaveValue(draft);
    await page.evaluate(() => {
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "panelTabs") throw new DOMException("Storage full", "QuotaExceededError");
        save.call(this, key, value);
      };
    });
    await tab.click();
    await expect(details).toBeVisible();
    await button("Close panel").click();
    await expect(open).toBeFocused();
    await open.press("Enter");
    await tab.press("Delete");
    await expect(page.getByRole("tab", { name: label, exact: true })).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(open).toBeFocused();
    expect(errors).toEqual([]);
  }
});

test("Right panel tabs retain keyboard focus when a chat mounts in Electron and web", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open("capabilities.ts");
  for (const page of [desktop, web]) {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const tabs = page.getByRole("tablist", { name: "Right panel" });
    const chat = tabs.getByRole("tab", { name: "Side chat" });
    const files = tabs.getByRole("tab", { name: "Files" });
    await button("Side chats").click();
    await page.getByRole("menuitem", { name: "New side chat" }).click();
    await expect(chat).toHaveAttribute("aria-selected", "true");
    const add = button("Add tab");
    await add.click();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    await add.click();
    // Let the arrow key move focus before the closing menu restores it.
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.getByRole("menuitem", { name: "Files" }).click();
    await expect(files).toHaveAttribute("aria-selected", "true");
    await expect(tabs.getByRole("button")).toHaveCount(0);
    await files.press("ArrowLeft");
    await page.clock.runFor(1);
    await page.clock.resume();
    await expect(page.getByRole("textbox", { name: "Side message" })).toBeVisible();
    await expect(chat).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(files).toBeFocused();
    await expect(files).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Tab");
    const closeChat = button("Close Side chat tab");
    await expect(closeChat).toBeFocused();
    await expect(closeChat).toHaveCSS("opacity", "1");
    await expect(closeChat).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Shift+Tab");
    await expect(files).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(files).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "Side message" })).toBeVisible();
    await expect(chat).toBeFocused();
    await button("Close Side chat tab").click();
    await expect(tabs).toHaveCount(0);
    await expect(button("Open thread sidebar")).toBeFocused();
  }
});

test("closing the last tab restores the sidebar button only for the viewer who closed it", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const main = web.getByRole("textbox", { name: "Message", exact: true });
  await main.fill("Route plan");
  await main.press("Enter");
  await expect(main).toHaveValue("");
  // While the first prompt is queued, Tab reaches its review button before Copy.
  for (const page of [web, desktop])
    await expect(page.getByText("Received: Route plan", { exact: true })).toBeVisible();
  await main.fill("/side Route options");
  await main.press("Enter");
  await expect(web.getByRole("button", { name: "Add to chat" })).toBeEnabled();
  for (const page of [web, desktop]) {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const opener = button("Open thread sidebar");
    const saved = page.getByRole("tab", { name: "Route options" });
    if (page === desktop) {
      await button("Side chats").click();
      // Delete the reopened tab before the menu can restore focus to its trigger.
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now() + 1000));
      await page.getByRole("menuitem", { name: "Route options" }).click();
    }
    await saved.press("Delete");
    if (page === desktop) {
      await page.clock.runFor(1);
      await page.clock.resume();
    }
    await expect(opener).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.locator(".center .message").first().getByRole("button", { name: "Copy", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Control+Shift+e");
    await page.getByRole("tab", { name: "Files" }).press("Delete");
    await expect(opener).toBeFocused();
  }

  await desktop.getByRole("button", { name: "Side chats", exact: true }).click();
  await desktop.getByRole("menuitem", { name: /New side chat/ }).click();
  await desktop.getByRole("textbox", { name: "Side message" }).waitFor();
  await web.getByRole("button", { name: "Side chats", exact: true }).click();
  await web.getByRole("menuitem", { name: "Side chat", exact: true }).click();
  await web.getByRole("textbox", { name: "Side message" }).waitFor();
  const sideId = await desktop.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("panelTabs")!)[sessionStorage.getItem("lastThread")!]
        .active as string,
  );
  await main.focus();
  await desktop.getByRole("button", { name: "Close Side chat tab" }).press("Enter");
  await expect(desktop.getByRole("button", { name: "Open thread sidebar" })).toBeFocused();
  await desktop.getByRole("textbox", { name: "Message", exact: true }).fill("Keep the map");
  await expect(main).toHaveValue("Keep the map");
  await expect(web.getByRole("textbox", { name: "Side message" })).toBeVisible();
  await expect(main).toBeFocused();
  // A local close keeps a shared chat. Archiving it removes the other viewer's tab.
  await desktop.evaluate(async (threadId) => {
    const { review } = await window.tuki.remote.request({
      type: "threadImpact",
      threadId,
      archive: true,
    });
    if (!review) throw new Error("Missing archive review");
    await window.tuki.remote.request({
      type: "thread",
      threadId,
      action: { type: "setArchived", archived: true, review },
    });
  }, sideId);
  await expect(web.getByRole("tablist", { name: "Right panel" })).toHaveCount(0);
  await expect(main).toBeFocused();
});

test("same-name side chats keep their labels and drafts across menus and keyboard navigation", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 920 });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const menu = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  const editor = page.getByRole("textbox", { name: "Side message" });
  const drafts = ["Unsent idea", "Backup route via river"];
  for (const [index, draft] of drafts.entries()) {
    await button(index ? "Add tab" : "Side chats").click();
    await page.getByRole("menuitem", { name: /New side chat/ }).click();
    await expect(editor).toHaveValue("");
    await editor.fill(draft);
  }
  const tabs = page.getByRole("tablist", { name: "Right panel" }).getByRole("tab");
  await expect(tabs).toHaveCount(2);
  const labels = await tabs.allTextContents();
  expect(new Set(labels).size).toBe(2);
  for (const [index, label] of labels.entries()) {
    expect(label).toMatch(/^#[0-9a-f-]+ Side chat$/);
    await expect(tab(label)).toHaveAttribute("title", label);
    await desktop
      .getByRole("button", { name: index ? "Add tab" : "Side chats", exact: true })
      .click();
    await desktop.getByRole("menuitem", { name: label, exact: true }).click();
    await expect(desktop.getByRole("textbox", { name: "Side message" })).toHaveValue(
      drafts[index]!,
    );
    await button("Close " + label + " tab").click();
    await expect(tab(label)).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1024, height: 768 });
  for (const index of [1, 0]) {
    await button(index ? "Side chats" : "Add tab").click();
    for (const label of labels) await expect(menu(label)).toHaveAttribute("title", label);
    const choices = page.getByRole("menuitem", { name: / Side chat$/ });
    await page.keyboard.press("Home");
    await expect(page.getByRole("menuitem", { name: /New side chat/ })).toBeFocused();
    await page.keyboard.press("s");
    await expect(choices.first()).toBeFocused();
    await page.keyboard.press("s");
    await expect(choices.last()).toBeFocused();
    await menu(labels[index]!).click();
    await expect(editor).toHaveValue(drafts[index]!);
  }
  await page.setViewportSize({ width: 1440, height: 920 });
  const sidebar = page.getByRole("navigation", { name: "Projects", exact: true });
  for (const index of [1, 0]) {
    await sidebar.getByText(labels[index]!, { exact: true }).click();
    await expect(editor).toHaveValue(drafts[index]!);
    await expect(tabs).toHaveCount(2);
    await expect(tab(labels[index]!)).toHaveAttribute("aria-selected", "true");
  }
  await tab(labels[0]!).press("ArrowLeft");
  await expect(tab(labels[1]!)).toBeFocused();
  await expect(editor).toHaveValue(drafts[1]!);
  await page.keyboard.press("ArrowRight");
  await expect(tab(labels[0]!)).toBeFocused();
  await expect(editor).toHaveValue(drafts[0]!);
  await page.keyboard.press("Delete");
  await expect(tab(labels[0]!)).toHaveCount(0);
  await expect(tab(labels[1]!)).toBeFocused();
  await expect(editor).toHaveValue(drafts[1]!);
});
