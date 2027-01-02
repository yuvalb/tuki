import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 844 } });
const box = (p: Page) => p.getByRole("textbox", { name: "Message", exact: true });
const discardCopy = (p: Page) =>
  p.getByRole("button", { name: /^Discard local copy · Unsynced text/ });
async function send(p: Page, text: string) {
  await box(p).fill(text);
  await button(p, "Send message").click();
}
async function network(page: Page) {
  const state = {
    drop: false,
    holdReplies: false,
    holdViews: false,
    heldDraft: "",
    offline: false,
    connections: 0,
    actions: [] as string[],
    close: (_code?: number) => {},
    resume: () => {},
  };
  const delayed: Array<() => void> = [];
  await page.routeWebSocket("**/client", (ws) => {
    if (state.offline) return void ws.close();
    state.connections++;
    const host = ws.connectToServer();
    state.close = (code) => void ws.close({ code });
    state.resume = () => {
      state.holdReplies = state.holdViews = false;
      for (const deliver of delayed.splice(0)) deliver();
    };
    ws.onMessage((m) => {
      const action = JSON.parse(String(m)).command?.action?.type;
      if (action) state.actions.push(action);
      if (!state.drop) host.send(m);
    });
    host.onMessage((m) => {
      if (state.drop) return;
      if (state.holdReplies) {
        const view = JSON.parse(String(m)).view;
        const draft = view?.threads?.[view.selected]?.draft;
        if (typeof draft === "string") state.heldDraft = draft;
      }
      if (state.holdReplies || (state.holdViews && JSON.parse(String(m)).view))
        delayed.push(() => ws.send(m));
      else ws.send(m);
    });
  });
  return state;
}

test("a silent socket times out and an interrupted attachment stays available", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await send(page, "warm");
  await expect(page.getByText("Received: warm")).toBeVisible();
  net.drop = true;
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
  await expect.poll(() => net.actions.includes("uploadChunk")).toBe(true);
  expect(net.actions).not.toContain("attachImages");
  await expect(page.getByText(/Disconnected.*Reconnecting/)).toBeVisible({ timeout: 12000 });
  net.drop = false;
  await expect(page.getByText(/Disconnected.*Reconnecting/)).toHaveCount(0, { timeout: 18000 });
  await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();
  expect(net.actions.filter((type) => type === "uploadChunk")).toHaveLength(1);
  await button(page, "Retry attachment").click();
  await expect(desktop.getByText("notes.txt", { exact: true })).toBeVisible();
  expect(net.actions.filter((type) => type === "uploadChunk")).toHaveLength(2);
  expect(net.actions.filter((type) => type === "attachImages")).toHaveLength(1);
});

test("Send shows progress and a lost reply never restores the accepted edit", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await send(page, "warm");
  await expect(page.getByText("Received: warm")).toBeVisible();
  net.holdReplies = true;
  await send(page, "exactly once");
  await expect(desktop.getByText("Received: exactly once")).toBeVisible();
  await expect.soft(page.locator("button.send")).toBeDisabled({ timeout: 500 });
  const before = net.connections;
  net.close();
  net.holdReplies = false;
  await expect.poll(() => net.connections).toBeGreaterThan(before);
  await expect(page.getByText("Received: exactly once")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(box(desktop)).toHaveValue("");
  expect(net.actions.filter((a) => a === "submit")).toHaveLength(2);
});

test("a second viewer cannot consume an already sent shared draft", async ({ page, pairPhone }) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await box(desktop).fill("same draft");
  await expect(box(page)).toHaveValue("same draft");
  net.holdViews = true;
  await button(desktop, "Send message").click();
  await expect(desktop.getByText("Received: same draft")).toBeVisible();
  await button(page, "Send message").click();
  await expect.poll(() => net.actions.includes("submit")).toBe(true);
  net.resume();
  await expect(
    page.getByRole("alert").filter({ hasText: /draft.*changed|already sent/i }),
  ).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(
    page.locator("details.queued summary").filter({ hasText: "Unsynced text" }),
  ).toHaveCount(0);
  await expect(desktop.getByText("Received: same draft")).toHaveCount(1);
});

test("a lost save and a send elsewhere keep a separate local copy until dismissed", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await send(page, "warm");
  await expect(page.getByText("Received: warm")).toBeVisible();
  net.holdReplies = true;
  await box(page).fill("shared edit");
  await expect(box(desktop)).toHaveValue("shared edit");
  await button(desktop, "Send message").click();
  await expect(desktop.getByText("Received: shared edit")).toBeVisible();
  net.close();
  net.holdReplies = false;
  const recovery = page.locator("details.queued summary").filter({ hasText: "Unsynced text" });
  await expect(recovery).toBeVisible();
  await page.reload();
  await recovery.click();
  await expect(page.locator("details.queued pre")).toHaveText("shared edit");
  await expect(box(page)).toHaveValue("");
  await expect(box(desktop)).toHaveValue("");
  await discardCopy(page).click();
  await button(page, "Discard changes").click();
  await expect(recovery).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("tuki.unsavedDrafts"))).toBeNull();
});

test("reload restores offline typing and syncing clears the saved copy", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await box(page).fill("old");
  await expect(box(desktop)).toHaveValue("old");
  net.offline = true;
  net.close();
  await expect(page.getByText(/Disconnected.*Reconnecting/)).toBeVisible();
  await box(page).fill("new offline");
  net.offline = false;
  await page.reload();
  await expect(box(page)).toHaveValue("new offline");
  await expect(box(desktop)).toHaveValue("new offline");
  await expect
    .poll(() => page.evaluate(() => JSON.stringify(sessionStorage).includes("new offline")))
    .toBe(false);
});

test("browser Back dismisses nested phone screens before leaving chat", async ({
  page,
  pairPhone,
}) => {
  await pairPhone(page);

  await button(page, "Thread options").click();
  await button(page, "Disconnect this device").click();
  await page.goBack();
  await expect(button(page, "Disconnect this device")).toBeVisible();
  await page.goBack();
  await expect(box(page)).toBeVisible();
  await button(page, "Threads").click();
  await page.goBack();
  await expect(box(page)).toBeVisible();
  await send(page, "searchable");
  await expect(page.getByText("Received: searchable")).toBeVisible();
  await button(page, "Thread options").click();
  await button(page, "Find in thread").click();
  const search = page.getByRole("searchbox", { name: "Find in thread" });
  await search.fill("searchable");
  const opened = await page.evaluate(() => performance.timeOrigin);
  await button(page, "Threads").click();
  await expect(search).toBeHidden();
  await page.goBack();
  await expect(search).toHaveValue("searchable");
  await expect(search).toBeVisible();
  await page.goBack();
  await expect(search).toHaveCount(0);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
  await expect(box(page)).toBeVisible();
  await button(page, "Attach").click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await box(page).fill("/");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(box(page)).toHaveValue("/");
  await expect(box(page)).toBeVisible();
});

test("Return adds a line, composition is safe and web links open locally", async ({
  page,
  context,
  pairPhone,
}) => {
  await pairPhone(page);

  await box(page).fill("שלום");
  await box(page).press("Enter");
  await expect.soft(box(page)).toHaveValue("שלום\n", { timeout: 700 });
  await expect.soft(box(page)).toHaveAttribute("enterkeyhint", "enter", { timeout: 500 });
  await box(page).fill("日本語");
  await box(page).dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(box(page)).toHaveValue("日本語");
  await expect(button(page, "Send message")).toBeEnabled();
  await box(page).fill("[Example](https://example.org/)");
  await box(page).press("Control+Enter");
  await expect(page.getByText(/Received: Example/)).toBeVisible();
  await context.route("https://example.org/**", (r) => r.fulfill({ body: "Example" }));
  const link = page.getByRole("link", { name: "Example" }).last();
  await expect(link).toBeVisible();
  const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await expect(tab).toHaveURL("https://example.org/");
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  await tab.close();
});

test("a URL question leaves the message box in view on a short phone", async ({
  page,
  pairPhone,
}) => {
  const { desktop } = await pairPhone(page, { script: "capabilities.ts" });

  await send(desktop, "questions");
  await expect(page.getByText("https://example.org/auth", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 330 });
  await expect(button(page, "Decline")).toBeInViewport({ ratio: 1 });
  await expect(box(page)).toBeInViewport({ ratio: 1 });
});

test("Allow works without scrolling and stays locked through the host update", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await send(desktop, "long approval");
  const allow = button(page, "Allow once");
  await expect(allow).toBeVisible();
  await expect(desktop.locator(".approval-focus-key")).toBeVisible();
  await expect(page.locator(".approval-focus-key")).toHaveCount(0);
  await expect(allow.locator("kbd")).toHaveText("A");
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 360, height: 330 },
    { width: 320, height: 320 },
    { width: 568, height: 320 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(allow).toBeEnabled();
    await expect(button(page, "Deny")).toBeEnabled();
    for (const name of ["Cancel request", "Allow once", "Deny", "Deny with a note"])
      await expect(button(page, name)).toBeInViewport({ ratio: 1 });
    const heightInView = await page
      .locator(".request-body pre")
      .evaluate(
        (el) => el.parentElement!.getBoundingClientRect().bottom - el.getBoundingClientRect().top,
      );
    expect(heightInView).toBeGreaterThan(44);
    const body = page.locator(".request-body");
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(body).toHaveJSProperty("scrollTop", 0);
    await expect(page.getByText("Scroll for more")).toBeVisible();
  }
  const command = "echo " + "sample ".repeat(112) + "; end-marker";
  await expect(page.locator(".request-body strong")).toHaveText("Run command");
  await expect(page.locator(".request-body pre")).toHaveText(command);
  const expand = button(page, "Expand review");
  await expand.tap();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("pre")).toHaveText(command);
  await expect(page.locator(".request-body pre")).toHaveCount(1);
  expect(await dialog.locator(".request-body").evaluate((el) => el.clientHeight)).toBeGreaterThan(
    140,
  );
  await expect(allow).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("a");
  await expect(allow).toBeFocused();
  await page.keyboard.press("d");
  await expect(button(page, "Deny")).toBeFocused();
  await dialog.locator(".request-body").press("End");
  await expect
    .poll(() =>
      dialog
        .locator(".request-body")
        .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
    )
    .toBeLessThan(2);
  await page.keyboard.press("Escape");
  await expect(expand).toBeFocused();
  await expand.tap();
  await expect(dialog.locator(".request-body")).toHaveJSProperty("scrollTop", 0);
  net.holdViews = true;
  await allow.tap();
  await expect(desktop.getByText("Permission: once")).toBeVisible();
  await expect(allow).toBeDisabled();
  await dialog.locator(".request-body").press("a");
  await expect(allow).not.toBeFocused();
  await expect(allow).not.toHaveAttribute("aria-keyshortcuts", "A");
  net.resume();
  await expect(allow).toHaveCount(0);
  expect(net.actions.filter((a) => a === "respond")).toHaveLength(1);
});

test("chat shows waiting threads and Threads reopens with a fresh search", async ({
  page,
  pairPhone,
}) => {
  const { desktop } = await pairPhone(page);

  await send(desktop, "approval");
  await expect(button(page, "Allow once")).toBeVisible();
  await button(page, "Threads").click();
  await button(page, "New thread").click();
  await expect(box(page)).toBeVisible();
  await expect.soft(button(page, "Threads")).toContainText("1", { timeout: 1200 });
  await button(page, "Threads").click();
  await page.getByRole("searchbox").fill("Unmatched query");
  await expect(page.locator(".phone-threads button")).toHaveCount(0);
  await button(page, "Back to chat").click();
  await button(desktop, "Deny").click();
  await button(page, "Threads").click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
});

test("a conflicting phone edit stays available for review beside the shared draft", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await box(desktop).fill("Route");
  await expect(box(page)).toHaveValue("Route");
  await conflict(page, desktop, net, "Follow the river", "Check the bridge");
  const copy = page.locator("details.queued summary").filter({ hasText: "Unsynced text" });
  await expect(copy).toBeVisible();
  await copy.tap();
  await expect(page.getByText("Check the bridge", { exact: true })).toBeVisible();
  for (const viewer of [page, desktop]) await expect(box(viewer)).toHaveValue("Follow the river");
  await discardCopy(page).tap();
  await button(page, "Discard changes").tap();
  await expect(copy).toHaveCount(0);
  await box(page).fill("Follow the river and check the bridge");
  await expect(box(desktop)).toHaveValue("Follow the river and check the bridge");
  expect(net.actions).not.toContain("submit");
});

async function conflict(
  page: Page,
  desktop: Page,
  net: Awaited<ReturnType<typeof network>>,
  shared: string,
  local: string,
) {
  const saves = () => net.actions.filter((a) => a === "setDraft").length;
  const before = saves();
  net.holdReplies = true;
  await box(desktop).fill(shared);
  await expect.poll(() => net.heldDraft).toBe(shared);
  await box(page).fill(local);
  await expect.poll(saves).toBeGreaterThan(before);
  net.resume();
  for (const viewer of [page, desktop]) await expect(box(viewer)).toHaveValue(shared);
}

test("repeated taps on one phone copy leave the next one closed and intact", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await send(desktop, "Route notes");
  await expect(page.getByText("Received: Route notes")).toBeVisible();
  await conflict(page, desktop, net, "Follow the river", "First copy");
  const latest = "Second copy\n  keep this spacing ";
  await conflict(page, desktop, net, "Follow the trail", latest);
  const copies = page.locator("details.queued");
  await expect(copies).toHaveCount(2);
  await expect(copies.locator("summary")).toHaveText([
    /1 of 2.*Route notes/,
    /2 of 2.*Route notes/,
  ]);
  await page.setViewportSize({ width: 568, height: 320 });
  await copies.first().locator("summary").tap();
  const discard = discardCopy(page);
  await discard.scrollIntoViewIfNeeded();
  const rect = (await discard.boundingBox())!;
  const tap = () => page.touchscreen.tap(rect.x + 12, rect.y + rect.height / 2);
  await tap();
  await expect(copies).toHaveCount(2);
  const dialog = page.getByRole("dialog", { name: "Discard changes?" });
  await expect(dialog).toContainText("Unsynced text 1 of 2 · Route notes");
  await button(desktop, "Thread menu").click();
  await desktop.getByRole("menuitem", { name: "Rename thread", exact: true }).click();
  const field = desktop.getByLabel("Thread title", { exact: true });
  await field.fill("Trail notes");
  await field.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(copies.first()).toHaveJSProperty("open", true);
  await expect(copies.last()).toHaveJSProperty("open", false);
  await tap();
  await expect(dialog).toContainText("Unsynced text 1 of 2 · Trail notes");
  await button(page, "Discard changes").tap();
  await expect(copies).toHaveCount(1);
  await expect(copies).toHaveJSProperty("open", false);
  await tap();
  await expect(copies).toHaveCount(1);
  await page.reload();
  await expect(box(page)).toHaveValue("Follow the trail");
  await copies.locator("summary").tap();
  expect(await copies.locator("pre").textContent()).toBe(latest);
  await discardCopy(page).tap();
  await expect(dialog).toContainText("Unsynced text · Trail notes");
  await button(page, "Discard changes").tap();
  await page.reload();
  await expect(box(page)).toHaveValue("Follow the trail");
  await expect(copies).toHaveCount(0);
  expect(net.actions).not.toContain("submit");
});

test("local web protects typing and conflict copies until saved or dismissed", async ({
  page,
  pairPhone,
}) => {
  await page.setViewportSize({ width: 1160, height: 800 });
  const net = await network(page);
  const phone = await page.context().newPage();
  const { desktop } = await pairPhone(phone);
  const canLeave = () =>
    page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  async function cancelReload() {
    const warning = page.waitForEvent("dialog", { timeout: 3500 }).then(async (d) => {
      await d.dismiss();
      return d.type();
    });
    void page.reload().catch(() => {});
    expect(await warning).toBe("beforeunload");
  }

  await send(desktop, "Route notes");
  await expect(page.getByText("Received: Route notes")).toBeVisible();
  await box(desktop).fill("Start");
  await expect(box(page)).toHaveValue("Start");
  await box(page).click();
  net.drop = true;
  await box(page).fill("First edit");
  await cancelReload();
  await box(page).fill("Last paragraph");
  await expect.poll(() => net.actions.includes("setDraft")).toBe(true);
  await expect(box(desktop)).toHaveValue("Start");
  await cancelReload();
  await expect(box(page)).toHaveValue("Last paragraph");
  expect(await page.evaluate(() => sessionStorage.getItem("tuki.unsavedDrafts"))).toBeNull();
  net.drop = false;
  net.close();
  await expect(box(desktop)).toHaveValue("Last paragraph");
  await expect.poll(canLeave).toBe(true);
  await page.reload();
  await expect(box(page)).toHaveValue("Last paragraph");
  await conflict(page, desktop, net, "New route", "Keep the map");
  const copy = page.locator("details.queued");
  await copy.locator("summary").click();
  await expect(copy.locator("pre")).toHaveText("Keep the map");
  await cancelReload();
  await expect(box(page)).toHaveValue("New route");
  await button(page, "Files").click();
  await expect(copy.locator("summary")).toBeInViewport();
  await button(page, "Close panel").click();
  await page
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(box(page)).toHaveValue("");
  await expect(copy.locator("summary")).toContainText("Route notes");
  if (!(await copy.evaluate((e) => e.hasAttribute("open")))) await copy.locator("summary").click();
  await expect(copy).toContainText("another conversation");
  await expect(copy.locator("pre")).toHaveText("Keep the map");
  await discardCopy(page).click();
  await expect(page.getByRole("dialog")).toContainText("Unsynced text · Route notes");
  await button(page, "Keep editing").click();
  expect(await canLeave()).toBe(false);
  await discardCopy(page).click();
  await button(page, "Discard changes").click();
  await expect(copy).toHaveCount(0);
  expect(await canLeave()).toBe(true);
  await expect(box(desktop)).toHaveValue("New route");
  await expect(box(phone)).toHaveValue("New route");
  await page.locator(".thread-name").filter({ hasText: "Route notes" }).click();
  await expect(box(page)).toHaveValue("New route");
  await conflict(page, desktop, net, "Updated route", "Another copy");
  net.close(4401);
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await copy.locator("summary").click();
  await expect(copy.locator("pre")).toHaveText("Another copy");
  expect(await canLeave()).toBe(false);
  await discardCopy(page).click();
  await button(page, "Discard changes").click();
  expect(await canLeave()).toBe(true);
  expect(net.actions).not.toContain("submit");
});

test("a phone with full storage warns until its draft reaches the host", async ({
  page,
  pairPhone,
}) => {
  const net = await network(page);
  const { desktop } = await pairPhone(page);

  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "tuki.unsavedDrafts") throw new DOMException("Full", "QuotaExceededError");
      set.call(this, key, value);
    };
  });
  net.holdReplies = true;
  await box(page).fill("Keep the map");
  await expect(page.getByText(/could not save unsynced text/)).toBeVisible();
  await expect(box(desktop)).toHaveValue("Keep the map");
  const canLeave = () =>
    page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await canLeave()).toBe(false);
  net.resume();
  await expect.poll(canLeave).toBe(true);
  await expect(page.getByText(/could not save unsynced text/)).toHaveCount(0);
  await page.reload();
  await expect(box(page)).toHaveValue("Keep the map");
  expect(net.actions).not.toContain("submit");
});
