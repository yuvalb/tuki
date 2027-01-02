import { expect, type Locator, type Page } from "@playwright/test";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { peer } from "@tuki/testing/paths";
import { resizeWorkspaceWindow } from "../fixtures/desktop-window.ts";
import { test as base } from "../fixtures/scripted-workspace.ts";

const test = base.extend<{ site: { url: string; events: string[] } }>({
  site: async ({ page }, use) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const events: string[] = [];
    const server = createServer((req, res) => {
      if (req.url === "/download") {
        res.writeHead(200, { "Content-Disposition": "attachment; filename=example.txt" });
        res.end("sample");
        return;
      }
      if (req.url === "/child") events.push("child");
      if (req.url === "/") events.push("garden loaded");
      if (req.url === "/pending") return;
      if (req.url?.startsWith("/event/")) {
        events.push(decodeURIComponent(req.url.slice(7)));
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<title>${req.url === "/child" ? "Child" : "Garden"}</title><meta name="viewport" content="width=device-width">
 <style>body{margin:0}body>*:not(script){display:block;box-sizing:border-box;margin:0;height:32px;width:200px}</style>
 <input value="Dahlia"><input type="range" value="10"><select><option>Spring</option><option>Summer</option></select>
 <input type="date"><input type="color"><input type="file">
 <a target="_blank" href="/child">More</a><a download href="/download">Download</a><p>Garden catalogue</p>
 <button onclick="document.getElementById('hidden').click()">Browse</button>
 <input type="file" id="hidden" style="display:none">
 ${req.url === "/slow" ? '<img src="/pending">' : ""}
 <script>
 const send=value=>fetch('/event/'+encodeURIComponent(value));
 addEventListener('copy',e=>e.preventDefault());addEventListener('change',e=>send(e.target.type+'='+e.target.value));
 document.querySelector("select").addEventListener("focus",()=>{
 if(location.hash==="#replace")queueMicrotask(()=>document.querySelector("select").options[1].label="Winter");
 if(location.hash==="#value")queueMicrotask(()=>document.querySelector("select").options[1].value="winter")
 });
 addEventListener('dblclick',()=>send('double'));
 addEventListener('mouseup',()=>{if(String(getSelection()).length) send('selected')});
 addEventListener('resize',()=>send('width='+innerWidth));send('width='+innerWidth)
 </script>`);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await use({
        url: "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/",
        events,
      });
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
});
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function visit(page: Page, url: string) {
  await page.keyboard.press("Control+t");
  const address = page.getByLabel("Browser address");
  await address.fill(url);
  await address.press("Enter");
  await expect(page.getByRole("tab", { name: "Garden", exact: true })).toBeVisible();
  await expect(button(page, "Save before")).toBeEnabled();
}
test("menus and settings hide only the native view", async ({ workspace, site }) => {
  const d = await workspace.open(peer);
  const composer = d.getByRole("textbox", { name: "Message", exact: true });
  await composer.fill("Visit the garden");
  await composer.press("Enter");
  await expect(d.locator(".message.agent").last()).toContainText("Received: Visit the garden");
  await d.getByRole("button", { name: "New thread in No Project" }).click();
  await expect(d.locator(".crumb strong")).toHaveText("New thread");
  await visit(d, site.url);
  const visible = () =>
    workspace.application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.contentView.children.some((c) => c.getVisible()),
    );
  await expect.poll(visible).toBe(true);
  await composer.focus();
  await d.keyboard.down("Control");
  await d.keyboard.press("Tab");
  await expect(d.getByRole("status", { name: "Recent threads" })).toContainText("Visit the garden");
  await expect.poll(visible).toBe(false);
  await d.keyboard.press("Escape");
  await d.keyboard.up("Control");
  await expect.poll(visible).toBe(true);
  await button(d, "Add tab").click();
  await expect(d.getByRole("menuitem", { name: "Files" })).toBeVisible();
  await expect.poll(visible).toBe(false);
  await d.keyboard.press("Escape");
  await expect.poll(visible).toBe(true);
  // Assigning the prepared session invalidates an account dialog opened for the old session.
  await expect(button(d, "Select model, Claude Code, Demo")).toBeVisible();
  for (const [name, title] of [
    ["Session setup", "Session setup"],
    ["Agent account", "Claude Code account"],
  ] as const) {
    await button(d, "Thread menu").click();
    await d.getByRole("menuitem", { name, exact: true }).click();
    const dialog = d.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await expect.poll(visible).toBe(false);
    await d.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect.poll(visible).toBe(true);
  }
  await button(d, "Use phone width").click();
  await button(d, "Save before").click();
  await expect(button(d, "Compare with current")).toBeEnabled();
  await d.keyboard.press("Control+Comma");
  await expect.poll(visible).toBe(false);
  await d.keyboard.press("Escape");
  await expect(button(d, "Compare with current")).toBeEnabled();
  await expect(button(d, "Use full width")).toBeVisible();
});
test("a tab in another window leaves the first address draft alone", async ({
  workspace,
  page,
  site,
}) => {
  const desktop = await workspace.open(peer);
  await desktop.keyboard.press("Control+Shift+b");
  const address = desktop.getByLabel("Browser address");
  // The strip can mount before the lazy browser has installed its shortcuts.
  await expect(address).toBeVisible();
  const blank = desktop.getByRole("tab", { name: "New page", exact: true });
  await blank.click();
  await expect(blank).toBeFocused();
  await desktop.keyboard.press("Control+l");
  await expect(address).toBeFocused();
  await address.fill("localhost:3001/notes");
  await visit(page, site.url);
  await expect(desktop.getByRole("tab", { name: "Garden", exact: true })).toBeVisible();
  await expect(address).toHaveValue("localhost:3001/notes");
  await desktop.getByRole("tab", { name: "Garden", exact: true }).click();
  await expect(address).toHaveValue(site.url);
  await blank.click();
  await expect(address).toHaveValue("localhost:3001/notes");
  await address.fill(site.url);
  await address.press("Enter");
  await expect(desktop.getByRole("tab", { name: "Garden", exact: true })).toHaveCount(2);
  await expect(desktop.getByRole("tab", { name: "New page", exact: true })).toHaveCount(0);
});

test("two windows choose tabs independently and share actual page size", async ({
  workspace,
  page,
  site,
}) => {
  const d = await workspace.open(peer);
  await visit(d, site.url);
  await page.keyboard.press("Control+Shift+b");
  await expect(page.getByLabel("Browser address")).toHaveValue(site.url);
  await expect(button(page, "Use phone width")).toBeDisabled();
  await d.keyboard.press("Control+Shift+b");
  await button(page, "Use phone width").click();
  await expect.poll(() => site.events).toContain("width=390");
  await d.keyboard.press("Control+Shift+b");
  await expect(d.getByRole("tab", { name: "Garden", exact: true })).toBeVisible();
  await page.keyboard.press("Control+t");
  await expect(page.getByLabel("Browser address")).toHaveValue("");
  await expect(d.getByLabel("Browser address")).toHaveValue(site.url);
});
for (const mode of ["desktop", "headless"]) {
  test(mode + " keeps page shortcuts after navigating", async ({ workspace, site }) => {
    const d = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
    await visit(d, site.url);
    await d.keyboard.press("Control+f");
    await expect(d.getByRole("searchbox", { name: "Find in page" })).toBeFocused();
    await d.keyboard.press("Escape");
    await d.keyboard.press("Control+l");
    await expect(d.getByLabel("Browser address")).toBeFocused();
    if (mode === "desktop")
      await workspace.application.evaluate(({ BrowserWindow, WebContentsView }) => {
        const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
          c.getVisible(),
        );
        if (!(child instanceof WebContentsView)) throw Error("Missing guest");
        child.webContents.focus();
        for (const type of ["keyDown", "keyUp"] as const)
          child.webContents.sendInputEvent({ type, keyCode: "B", modifiers: ["control", "shift"] });
      });
    else {
      await click(d, 16);
      await d.keyboard.press("Control+Shift+b");
    }
    await expect(d.getByLabel("Browser address")).toHaveCount(0);
  });
  test(mode + " explains a blocked download", async ({ workspace, site }) => {
    const d = await workspace.open(peer, { TUKI_BROWSER_HOST: mode });
    await visit(d, site.url);
    if (mode === "desktop")
      await workspace.application.evaluate(({ BrowserWindow, WebContentsView }) => {
        const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
          c.getVisible(),
        );
        if (child instanceof WebContentsView)
          return child.webContents.executeJavaScript(
            "document.querySelector('a[download]').click()",
          );
        throw Error("Missing view");
      });
    else await click(d, 240);
    await expect(d.getByText(/Downloads are blocked/)).toBeVisible();
    await expect(button(d, "Open in external browser")).toBeVisible();
  });
}
async function readyCanvas(d: Page) {
  const canvas = d.locator(".bp-stream canvas");
  await expect(canvas).toBeVisible();
  await expect(d.locator(".bp-stream-wait")).toHaveCount(0);
  // A popup can paint its initial frame before the panel resize. Fixed page
  // coordinates only match the canvas once the stream fills it.
  const size = await canvas.evaluate((node) => ({
    width: Math.round(node.clientWidth * devicePixelRatio),
    height: Math.round(node.clientHeight * devicePixelRatio),
  }));
  await expect(canvas).toHaveJSProperty("width", size.width);
  await expect(canvas).toHaveJSProperty("height", size.height);
  return canvas;
}
async function click(d: Page, y: number, x = 20) {
  const canvas = await readyCanvas(d);
  await canvas.click({ position: { x, y }, delay: 80 });
}
for (const change of ["replace", "value"])
  test("streamed page rejects a stale option " + change, async ({ workspace, site }) => {
    const d = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
    await visit(d, site.url + "#" + change);
    await click(d, 80);
    await d.getByLabel("Page value").selectOption({ label: "Summer" });
    await button(d, "Apply").click();
    await expect(d.getByRole("alert")).toContainText(/control changed/);
    expect(site.events.some((e) => e.startsWith("select-one="))).toBe(false);
  });
test("the local page explains why uploads are paused while watched remotely", async ({
  workspace,
  page,
  site,
}) => {
  const desktop = await workspace.open(peer);
  await visit(desktop, site.url);
  await page.keyboard.press("Control+Shift+b");
  await expect(page.locator(".bp-stream canvas")).toBeVisible();
  await expect(page.locator(".bp-stream-wait")).toHaveCount(0);
  const canvas = page.locator(".bp-stream canvas");
  const position = await canvas.evaluate((frame: HTMLCanvasElement) => {
    const scale = Math.min(frame.clientWidth / frame.width, frame.clientHeight / frame.height);
    return {
      x: (frame.clientWidth - frame.width * scale) / 2 + scale * 60,
      y: (frame.clientHeight - frame.height * scale) / 2 + scale * 304,
    };
  });
  await canvas.click({ position });
  await expect(page.getByText(/File uploads/)).toBeVisible();
  await expect(desktop.getByText(/Stop streaming this tab/)).toBeVisible();
});

test("streamed select works while an image is still loading", async ({ workspace, site }) => {
  const d = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
  await d.keyboard.press("Control+t");
  await d.getByLabel("Browser address").fill(site.url + "slow");
  await d.getByLabel("Browser address").press("Enter");
  await expect.poll(() => site.events.length).toBeGreaterThan(0);
  await click(d, 80);
  await d.getByLabel("Page value").selectOption({ label: "Summer" });
  await button(d, "Apply").click();
  await expect.poll(() => site.events).toContain("select-one=Summer");
});

for (const kind of [
  "link",
  "hidden file",
  "select",
  "date",
  "color",
  "file",
  "copy",
  "drag",
  "double",
]) {
  test("streamed page handles " + kind, async ({ workspace, site }) => {
    const d = await workspace.open(peer, { TUKI_BROWSER_HOST: "headless" });
    await visit(d, site.url);
    if (kind === "link") {
      await click(d, 208);
      await expect(d.getByRole("tab", { name: "Child", exact: true })).toHaveCount(1);
      expect(site.events.filter((e) => e === "child")).toHaveLength(1);
      await expect(d.getByRole("tab", { name: "Garden", exact: true })).toBeVisible();
      await d.getByRole("tab", { name: "Child", exact: true }).click();
      await expect(d.getByLabel("Browser address")).toHaveValue(site.url + "child");
      await click(d, 240);
      await expect(d.getByText(/Downloads are blocked/)).toBeVisible();
    } else if (kind === "file" || kind === "hidden file") {
      await click(d, kind === "file" ? 176 : 304);
      await expect(d.getByText(/File uploads/)).toBeVisible();
      await expect(button(d, "Open in external browser")).toBeVisible();
    } else if (kind === "copy") {
      const writes = await d.evaluateHandle(() => {
        const values: string[] = [];
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (t: string) => {
              values.push(t);
            },
          },
        });
        return values;
      });
      await click(d, 16);
      await d.keyboard.press("ControlOrMeta+a");
      await d.keyboard.press("Control+c");
      await expect.poll(() => writes.jsonValue()).toEqual(["Dahlia"]);
    } else if (kind === "drag") {
      const canvas = await readyCanvas(d);
      const r = (await canvas.boundingBox())!;
      for (const [x, y] of [
        [26, 48],
        [23, 268],
      ] as const) {
        await d.mouse.move(r.x + x, r.y + y);
        await d.mouse.down();
        await d.mouse.move(r.x + 165, r.y + y, { steps: 12 });
        await d.mouse.up();
      }
      await expect.poll(() => site.events.some((e) => /^range=[78]\d$/.test(e))).toBe(true);
      await expect.poll(() => site.events).toContain("selected");
    } else if (kind === "double") {
      const canvas = await readyCanvas(d);
      await canvas.dblclick({ position: { x: 20, y: 268 } });
      await expect.poll(() => site.events).toContain("double");
    } else {
      await click(d, kind === "select" ? 80 : kind === "date" ? 112 : 144, 175);
      const field = d.getByLabel("Page value");
      const value = kind === "select" ? "Summer" : kind === "date" ? "2030-06-21" : "#116688";
      if (kind === "select") await field.selectOption({ label: value });
      else await field.fill(value);
      await button(d, "Apply").click();
      await expect
        .poll(() => site.events)
        .toContain((kind === "select" ? "select-one" : kind) + "=" + value);
    }
  });
}

// Deliver the real open reply but hold browser snapshots until the test releases them.
async function openBeforeList(page: Page) {
  const pending = await page.evaluateHandle(() => {
    const { send } = WebSocket.prototype;
    const reply = Promise.withResolvers<void>();
    const states: MessageEvent[] = [];
    let release: () => void;
    WebSocket.prototype.send = function (data) {
      const request =
        this.url.includes("/browser?") && typeof data === "string" && JSON.parse(data);
      if (request.command?.type === "open") {
        WebSocket.prototype.send = send;
        const receive = this.onmessage!;
        this.onmessage = (event) => {
          const message = typeof event.data === "string" && JSON.parse(event.data);
          if (message.type === "state") {
            states.push(event);
            return;
          }
          receive.call(this, event);
          if (message.type === "reply" && message.id === request.id) reply.resolve();
        };
        release = () => {
          this.onmessage = receive;
          for (const event of states) receive.call(this, event);
        };
      }
      send.call(this, data);
    };
    return { ready: reply.promise, release: () => release() };
  });
  await page.keyboard.press("Control+t");
  await pending.evaluate((p) => p.ready);
  return () => pending.evaluate((p) => p.release());
}

for (const viewer of ["desktop", "web"]) {
  test(
    viewer + " keeps zoom controls and respects a chat switch while a page is pending",
    async ({ workspace, page, site }) => {
      const desktop = await workspace.open(peer);
      const p = viewer === "desktop" ? desktop : page;
      await button(p, "Side chats").click();
      await p.getByRole("menuitem", { name: "New side chat" }).click();
      const chat = p.getByRole("tab", { name: /Side chat/ });
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await visit(p, site.url);
      await button(p, "Page zoom").click();
      const garden = p.getByRole("tab", { name: "Garden", exact: true });
      const reset = p.getByTitle("Reset zoom");
      await expect(reset).toBeVisible();
      const show = await openBeforeList(p);
      await expect(garden).toHaveAttribute("aria-selected", "true");
      await expect(reset).toBeVisible();
      await show();
      await expect(p.getByLabel("Browser address")).toBeFocused();
      await expect(p.getByRole("tab", { name: "New page" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await garden.click();
      await expect(reset).toBeVisible();
      const finish = await openBeforeList(p);
      await chat.click();
      await finish();
      await expect(p.getByRole("tab", { name: "New page" })).toHaveCount(2);
      await expect(chat).toHaveAttribute("aria-selected", "true");
    },
  );
  test(
    viewer +
      " mixes pages with side chats, moves a live page and closes a background page without taking focus",
    async ({ workspace, page, site }) => {
      const desktop = await workspace.open(peer);
      const p = viewer === "desktop" ? desktop : page;
      if (viewer === "desktop") await resizeWorkspaceWindow(workspace.application, p, 1024, 768);
      await button(p, "Side chats").click();
      await p.getByRole("menuitem", { name: "New side chat" }).click();
      const chat = p.getByRole("tab", { name: /Side chat/ });
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await visit(p, site.url);
      const garden = p.getByRole("tab", { name: "Garden", exact: true });
      const address = p.getByLabel("Browser address");
      await address.fill("localhost:3000/unfinished");
      await button(p, "Add tab").click();
      await p.getByRole("menuitem", { name: /New browser page/ }).click();
      await expect(address).toHaveValue("");
      await address.fill(new URL("/child", site.url).href);
      await address.press("Enter");
      const child = p.getByRole("tab", { name: "Child", exact: true });
      await expect(child).toHaveAttribute("aria-selected", "true");
      await expect(p.getByRole("tablist", { name: "Right panel" }).getByRole("tab")).toHaveCount(3);
      await expect(p.getByRole("tab", { name: "Browser", exact: true })).toHaveCount(0);
      await expect(p.locator(".tuki-browser [role=tablist],.tuki-browser nav")).toHaveCount(0);
      await garden.click();
      await expect(address).toHaveValue("localhost:3000/unfinished");
      const close = button(p, "Close Child tab");
      const transparent = "rgba(0, 0, 0, 0)";
      await address.hover();
      // Compare the settled selection color, not an intermediate transition frame.
      await garden.evaluate(async (tab) => {
        await Promise.all(tab.getAnimations().map((animation) => animation.finished));
      });
      await expect(garden).not.toHaveCSS("background-color", transparent);
      const selected = await garden.evaluate((tab) => getComputedStyle(tab).backgroundColor);
      const label = child.getByText("Child", { exact: true });
      const icon = child.locator("svg").first();
      const hint = child.locator(".tab-close-hint");
      // Hover can scroll either tab into view. Compare positions in the strip's content.
      const bounds = (part: Locator) =>
        part.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x: x + node.closest(".panel-tabs")!.scrollLeft, y, width, height };
        });
      const before = await bounds(label);
      const mark = await bounds(icon);
      await expect(hint).toBeHidden();
      await expect(close).toHaveCSS("opacity", "0");
      await child.hover();
      await expect(child).toHaveCSS("background-color", transparent);
      await expect(icon).toHaveCSS("opacity", "0");
      await expect(hint).toBeVisible();
      expect(await bounds(hint)).toEqual(mark);
      await expect(garden.locator(".tab-close-hint")).toBeHidden();
      await expect(button(p, "Close Garden tab")).toHaveCSS("opacity", "0");
      await expect(garden).toHaveCSS("background-color", selected);
      expect(await bounds(label)).toEqual(before);
      await close.hover();
      const hit = await bounds(close);
      expect(hit.x + hit.width / 2).toBeCloseTo(mark.x + mark.width / 2, 0);
      await expect(close).toHaveCSS("opacity", "1");
      await expect(close).not.toHaveCSS("background-color", transparent);
      await expect(child).toHaveCSS("background-color", transparent);
      await garden.hover();
      await expect(garden).toHaveCSS("background-color", selected);
      await expect(icon).toHaveCSS("opacity", "1");
      expect(await bounds(label)).toEqual(before);
      await button(p, "Tab actions").click();
      await p.getByRole("menuitem", { name: "Move to bottom" }).click();
      await expect(
        p.getByRole("tablist", { name: "Bottom panel" }).getByRole("tab", { name: "Garden" }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(address).toHaveValue("localhost:3000/unfinished");
      await chat.click();
      await garden.click();
      await p.keyboard.press("Control+Tab");
      await expect(child).toBeFocused();
      await p.keyboard.press("Control+l");
      await expect(address).toBeFocused();
      await expect(address).toHaveValue(site.url + "child");
      await p.keyboard.press("Control+Shift+Tab");
      await expect(garden).toBeFocused();
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await p.keyboard.press("Control+l");
      await expect(address).toBeFocused();
      await expect(address).toHaveValue("localhost:3000/unfinished");
      const editor = p
        .locator('[data-dock="right"]')
        .getByRole("textbox", { name: "Side message", exact: true });
      await editor.fill("Keep writing");
      await close.click();
      await expect(child).toHaveCount(0);
      await expect(chat).toHaveAttribute("aria-selected", "true");
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue("Keep writing");
      expect(site.events.filter((event) => event === "garden loaded")).toHaveLength(1);
      await expect(address).toHaveValue("localhost:3000/unfinished");
      await garden.click({ button: "middle" });
      await expect(garden).toHaveCount(0);
      await expect(editor).toHaveValue("Keep writing");
    },
  );
}

test("Delete keeps keyboard navigation in the strip and restores the panel trigger on last close", async ({
  workspace,
}) => {
  const page = await workspace.open(peer);
  await page.keyboard.press("Control+t");
  await expect(page.getByLabel("Browser address")).toBeFocused();
  const pages = page.locator(".panel-tab[data-page]");
  await page.keyboard.press("Control+t");
  await expect(pages).toHaveCount(2);
  await expect(pages.last()).toHaveAttribute("aria-selected", "true");
  await pages.last().press("Delete");
  await expect(pages).toHaveCount(1);
  await expect(pages).toBeFocused();
  await page.keyboard.press("Control+l");
  await expect(page.getByLabel("Browser address")).toBeFocused();
  await pages.press("Control+w");
  await expect(pages).toHaveCount(0);
  await expect(button(page, "Open thread sidebar")).toBeFocused();
});
