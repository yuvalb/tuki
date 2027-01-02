import { expect, type ElectronApplication } from "@playwright/test";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "../../../../e2e/fixtures/desktop.ts";

// Select from the real native menu without putting an OS popup over the test window.
async function choose(app: ElectronApplication, label: string) {
  await app.evaluate(({ Menu, BrowserWindow }, label) => {
    const original = Menu.prototype.popup;
    Menu.prototype.popup = function () {
      Menu.prototype.popup = original;
      const item = this.items.find((item) => item.label === label);
      if (!item?.enabled) throw new Error("Missing or disabled action: " + label);
      item.click(undefined, BrowserWindow.getAllWindows()[0], {} as Electron.KeyboardEvent);
    };
  }, label);
}

async function listen(site: Server) {
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  return "http://127.0.0.1:" + (site.address() as AddressInfo).port;
}

test("desktop bookmarks retain a private page, cached icon and session without sharing Browser tabs", async ({
  desktop: d,
}) => {
  let loads = 0;
  await using site = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.setHeader("Set-Cookie", "visits=yes; Max-Age=86400; Path=/");
    loads++;
    res.end(`<title>Bulletin</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='8' cy='8' r='8' fill='orange'/%3E%3C/svg%3E">
     <a href="/next">Next</a><input><script>document.title=localStorage.getItem('visit') || 'Bulletin'; localStorage.setItem('visit','Returning');</script>`);
  });
  const url = await listen(site);
  await using redirect = createServer((_req, res) => {
    res.writeHead(302, { Location: url + "/" });
    res.end();
  });
  const saved = await listen(redirect);
  const { button } = d;
  const inspect = () =>
    d.app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((view) =>
        view.getVisible(),
      );
      if (!(child instanceof WebContentsView)) return null;
      const page = child.webContents;
      return {
        url: page.getURL(),
        title: page.getTitle(),
        debugger: page.debugger.isAttached(),
        id: page.id,
      };
    });
  const open = async (name: string) => {
    await button("Bookmarks").click();
    await button("Add bookmark").click();
    await d.page.getByLabel("Website address").fill(saved);
    await d.page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await d.page.getByLabel("Pin to sidebar").check();
    await button("Save and open").click();
    await expect
      .poll(inspect)
      .toMatchObject({ url: url + "/", title: "Bulletin", debugger: false });
  };
  await d.prompt().fill("Keep my draft");
  await open("News");
  await expect(button("News").locator("img")).toBeVisible();
  const first = await inspect();
  await d.app.evaluate(({ webContents }, id) => {
    const page = webContents.fromId(id)!;
    return page.executeJavaScript("document.querySelector('a').click()", true);
  }, first!.id);
  await expect.poll(inspect).toMatchObject({ url: url + "/next" });
  await choose(d.app, "Back");
  await button("Site actions").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/" });
  await choose(d.app, "Forward");
  await button("Site actions").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/next" });
  await button("Back to chat").click();
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await expect.poll(inspect).toBeNull();
  await d.page.keyboard.press("Control+Shift+o");
  await expect.poll(inspect).toMatchObject({ id: first!.id, url: url + "/next" });
  await d.app.evaluate(({ webContents }, id) => {
    const page = webContents.fromId(id)!;
    page.focus();
    page.sendInputEvent({ type: "keyDown", keyCode: "O", modifiers: ["control", "shift"] });
  }, first!.id);
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await button("News").click();
  await expect.poll(inspect).toMatchObject({ id: first!.id });
  await button("Bookmarks").click();
  await expect.poll(inspect).toBeNull();
  await button("Close bookmarks").click();
  await expect.poll(inspect).toMatchObject({ id: first!.id });
  await d.app.evaluate(
    ({ webContents }, id) =>
      webContents
        .fromId(id)!
        .executeJavaScript("history.replaceState({}, '', '/' + 'x'.repeat(17000))"),
    first!.id,
  );
  await expect.poll(async () => (await inspect())?.url.length ?? 0).toBeGreaterThan(16384);
  await button("Back to chat").click();
  await button("News").click();
  await expect(d.page.getByRole("heading", { name: url })).toBeVisible();
  await choose(d.app, "Go to saved address");
  await button("Site actions").click();
  await expect.poll(inspect).toMatchObject({ url: url + "/" });
  await d.page.setViewportSize({ width: 790, height: 565 });
  await expect(button("Back to chat")).toBeInViewport();
  await expect(button("Site actions")).toBeInViewport();
  await d.page.setViewportSize({ width: 1200, height: 760 });
  await open("Second");
  await button("Bookmarks").click();
  await button("Unpin Second").click();
  await button("Pin Second").click();
  await button("Move Second up").click();
  await button("Edit Second").click();
  const address = d.page.getByLabel("Website address");
  await address.fill(saved + "/" + "é".repeat(3000));
  await button("Save changes").click();
  await expect(d.page.getByRole("alert")).toContainText("Enter a web address");
  await button("Cancel").click();
  await button("Edit Second").click();
  await expect(address).toHaveValue(saved + "/");
  await d.page.getByRole("textbox", { name: "Name", exact: true }).fill("Morning");
  await button("Save changes").click();
  await button("Close bookmarks").click();
  await open("Third");
  await open("Fourth");
  await expect
    .poll(() =>
      d.app.evaluate(
        ({ BrowserWindow, webContents }, id) => ({
          count: BrowserWindow.getAllWindows()[0]!.contentView.children.length,
          evicted: !webContents.fromId(id),
        }),
        first!.id,
      ),
    )
    .toEqual({ count: 3, evicted: true });
  const count = loads;
  await d.relaunch();
  await expect(button("News").locator("img")).toBeVisible();
  await expect(
    d.page.getByRole("group", { name: "Pinned bookmarks" }).getByRole("button").first(),
  ).toHaveAccessibleName("Morning");
  expect(loads).toBe(count);
  await button("News").click();
  await expect.poll(inspect).toMatchObject({ title: "Returning", debugger: false });
  await button("Bookmarks").click();
  const removed = await d.page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("tuki.bookmarks")!).find(
        (item: { name: string }) => item.name === "News",
      ).id as string,
  );
  await button("Remove News").click();
  await button("Cancel").click();
  const visits = () =>
    d.app.evaluate(
      async ({ session }, id) =>
        (await session.fromPartition("persist:bookmark-" + id).cookies.get({ name: "visits" }))
          .length,
      removed,
    );
  expect(await visits()).toBe(1);
  await button("Remove News").click();
  await button("Remove bookmark").click();
  await expect(button("Open Morning")).toBeVisible();
  await expect(button("Open News")).toHaveCount(0);
  await button("Close bookmarks").click();
  await expect(d.prompt()).toHaveValue("Keep my draft");
  await expect(button("Morning")).toBeVisible();
  await button("Morning").click();
  await expect.poll(inspect).toMatchObject({ title: "Returning" });
  await expect(button("News")).toHaveCount(0);
  expect(await visits()).toBe(0);
});

test("bookmark guests cannot open unsolicited popups or reach the desktop bridge", async ({
  desktop: d,
}) => {
  await using site = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<title>Calendar</title><script>window.open('/popup')</script>");
  });
  const url = await listen(site);
  await d.button("Bookmarks").click();
  await d.button("Add bookmark").click();
  const input = d.page.getByLabel("Website address");
  for (const bad of ["javascript:void(0)", "file:///notes", "https://reader@example.org/"]) {
    await input.fill(bad);
    await d.button("Save and open").click();
    await expect(d.page.getByRole("alert")).toContainText("Enter a web address");
  }
  await input.fill(url);
  await d.button("Save and open").click();
  await expect(d.page.getByRole("alert")).toContainText("blocked in Bookmarks");
  expect(
    await d.app.evaluate(async ({ BrowserWindow, WebContentsView }) => {
      const [view] = BrowserWindow.getAllWindows()[0]!.contentView.children;
      if (!(view instanceof WebContentsView)) throw Error("No guest");
      return {
        windows: BrowserWindow.getAllWindows().length,
        bridge: await view.webContents.executeJavaScript(
          "typeof window.desktop + '/' + typeof window.require",
        ),
        url: view.webContents.getURL(),
      };
    }),
  ).toEqual({ windows: 1, bridge: "undefined/undefined", url: url + "/" });
  await choose(d.app, "Open in external browser");
  await d.button("Site actions").click();
  await expect(d.page.getByRole("alert")).toContainText("Couldn’t open this site in your browser.");
  await d.page.locator(".thread-name").first().click();
  await expect(d.prompt()).toBeVisible();
  await d.page.keyboard.press("Control+t");
  await expect(d.page.getByLabel("Browser address")).toBeVisible();
  await expect(d.page.getByRole("tab", { name: "Calendar" })).toHaveCount(0);
});

test("bookmark tabs appear only for user-opened links and share the site's session", async ({
  desktop: d,
}) => {
  await using site = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(
      req.url === "/"
        ? `<title>Garden</title>
      <a href="/spring" style="position:fixed;inset:0 50% 0 0">Spring</a>
      <a href="/summer" target="_blank" style="position:fixed;inset:0 0 0 50%">Summer</a>
      <script>localStorage.setItem("season","Spring")</script>`
        : req.url === "/spring"
          ? "<script>document.title=localStorage.getItem('season')</script>"
          : "<title>Summer</title>",
    );
  });
  const url = await listen(site);
  await d.button("Bookmarks").click();
  await d.button("Add bookmark").click();
  await d.page.getByLabel("Website address").fill(url);
  await d.page.getByLabel("Pin to sidebar").check();
  await d.button("Save and open").click();
  const state = () =>
    d.app.evaluate(({ BrowserWindow, WebContentsView }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      return win.contentView.children.flatMap((view) =>
        view instanceof WebContentsView
          ? [
              {
                title: view.webContents.getTitle(),
                visible: view.getVisible(),
                muted: view.webContents.isAudioMuted(),
                attached: view.webContents.debugger.isAttached(),
                y: view.getBounds().y,
              },
            ]
          : [],
      );
    });
  const click = async (button: "middle" | "left") => {
    const point = await d.app.evaluate(({ BrowserWindow, WebContentsView }, button) => {
      const view = BrowserWindow.getAllWindows()[0]!.contentView.children.find((v) =>
        v.getVisible(),
      );
      if (!(view instanceof WebContentsView)) throw new Error("No page");
      const x = Math.floor(view.getBounds().width * (button === "middle" ? 0.25 : 0.75));
      return { id: view.webContents.id, x, y: 80, button };
    }, button);
    await expect
      .poll(() =>
        d.app.evaluate(
          ({ webContents }, { id, x, y }) =>
            webContents
              .fromId(id)!
              .executeJavaScript(`document.elementFromPoint(${x}, ${y})?.pathname`),
          point,
        ),
      )
      .toBe(button === "middle" ? "/spring" : "/summer");
    await d.app.evaluate(({ webContents }, { id, x, y, button }) => {
      const page = webContents.fromId(id)!;
      page.focus();
      for (const type of ["mouseDown", "mouseUp"] as const)
        page.sendInputEvent({ type, x, y, button, clickCount: 1 });
    }, point);
  };
  const tabs = d.page.getByRole("tablist", { name: "Bookmark tabs" });
  const tab = (name: string) => tabs.getByRole("tab", { name });
  const parent = { title: "Garden", visible: true, muted: false, attached: false, y: 40 };
  await expect.poll(state).toEqual([parent]);
  await expect(tabs).toHaveCount(0);
  await click("middle");
  await expect(tab("Garden")).toHaveAttribute("aria-selected", "true");
  await expect(tab("Spring")).toBeVisible();
  await expect
    .poll(state)
    .toMatchObject([parent, { title: "Spring", visible: false, muted: true, attached: false }]);
  await click("left");
  await expect(tab("Summer")).toHaveAttribute("aria-selected", "true");
  await expect.poll(state).toMatchObject([
    { visible: false, muted: true },
    { visible: false, muted: true },
    { title: "Summer", visible: true, muted: false, attached: false, y: 40 },
  ]);
  // Narrowing the conversation must not add a second row over the site.
  await d.page.setViewportSize({ width: 390, height: 730 });
  await expect(tab("Summer")).toBeInViewport();
  await expect(d.button("Site actions")).toBeInViewport();
  await expect(d.button("Back to chat")).toBeInViewport();
  await expect.poll(state).toMatchObject([{}, {}, { visible: true, y: 40 }]);
  await d.page.setViewportSize({ width: 1200, height: 760 });
  await tab("Summer").press("ArrowLeft");
  await expect(tab("Spring")).toHaveAttribute("aria-selected", "true");
  await d.button("Back to chat").click();
  await expect.poll(state).toMatchObject(Array(3).fill({ visible: false, muted: true }));
  await d.button("127.0.0.1").click();
  await expect(tab("Spring")).toHaveAttribute("aria-selected", "true");
  await tab("Summer").click({ button: "middle" });
  await expect(tab("Summer")).toHaveCount(0);
  await d.button("Close Spring tab").click();
  await expect(tabs).toHaveCount(0);
  await expect.poll(state).toEqual([parent]);
  await click("left");
  await expect(tab("Summer")).toHaveAttribute("aria-selected", "true");
  await d.app.evaluate(({ BrowserWindow, WebContentsView }) => {
    const current = BrowserWindow.getAllWindows()[0]!.contentView.children.find((view) =>
      view.getVisible(),
    );
    if (!(current instanceof WebContentsView)) throw new Error("No active tab");
    current.webContents.focus();
    current.webContents.sendInputEvent({ type: "keyDown", keyCode: "W", modifiers: ["control"] });
  });
  await expect(tabs).toHaveCount(0);
  await expect.poll(state).toEqual([parent]);
});
