import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { once } from "node:events";
import { createServer } from "node:net";
import { linkedHosts, openLinkedHost } from "@tuki/testing/linked-hosts";
import { peer } from "@tuki/testing/paths";
import { freePort } from "@tuki/testing/phone-host";
import { button, test, openPairingHost } from "../fixtures/phone-browser.ts";
import { deleteReviewedThread } from "../fixtures/desktop.ts";
import {
  openBrowserViewer,
  openLocalRenderer,
  type ScriptedWorkspace,
} from "../fixtures/scripted-workspace.ts";

test.use({ ignoreHTTPSErrors: true, trace: "off" });

const input = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const board = (page: Page) => page.getByRole("dialog", { name: "Whiteboard" });
const attachButton = (page: Page) => button(page, "Attach to message");
const picture = (page: Page) => button(page, "Preview Whiteboard.png");
const label = "Lantern route";
const ids = {
  map: "00000000-0000-4000-8000-000000000001",
  guide: "00000000-0000-4000-8000-000000000002",
};

async function openBoard(page: Page, saved = false) {
  await button(page, "Attach").click();
  await page
    .getByRole("menuitem", { name: saved ? "Whiteboard, sketch saved" : "Whiteboard", exact: true })
    .click();
  await expect(board(page).locator("canvas.interactive")).toBeVisible();
}

/** Draws a labeled box and an arrow with the mouse, as a person would. */
async function draw(page: Page, text = label) {
  const canvas = board(page).locator("canvas.interactive");
  const { x, y, width, height } = (await canvas.boundingBox())!;
  const left = x + width * 0.3;
  const top = y + height * 0.4;
  async function drag(tool: RegExp, points: [number, number][]) {
    await board(page).getByRole("button", { name: tool }).click();
    await page.mouse.move(...points[0]!);
    await page.mouse.down();
    await page.mouse.move(...points[1]!, { steps: 6 });
    await page.mouse.up();
  }
  await drag(/^Rectangle/, [
    [left, top],
    [left + 150, top + 80],
  ]);
  await page.keyboard.press("Enter");
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  await drag(/^Arrow/, [
    [left + 160, top + 40],
    [left + 260, top + 90],
  ]);
}

type Shape = { type: string; text?: string };
/** Reads the saved sketch as types and labels. */
const sketch = (page: Page, id: string) =>
  page.evaluate((id) => {
    const saved = localStorage.getItem("tuki.whiteboard." + id);
    return saved
      ? (JSON.parse(saved).elements as Shape[]).map(({ type, text }) => text ?? type)
      : null;
  }, id);
const drawn = ["rectangle", label, "arrow"];

/** Keeps copied shapes in the page. The computer's own clipboard belongs to its user. */
async function holdClipboard(page: Page) {
  const copied = await page.evaluateHandle(() => {
    const held = { text: "" };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void (held.text = text) },
    });
    return held;
  });
  return () => copied.evaluate(({ text }) => text);
}
async function paste(page: Page, data: { text?: string; file?: string }) {
  const editor = board(page).locator(".excalidraw").first();
  await editor.evaluate((editor: HTMLElement, { text, file }) => {
    const clipboardData = new DataTransfer();
    if (text) clipboardData.setData("text/plain", text);
    if (file) clipboardData.items.add(new File(["x"], file, { type: "image/png" }));
    editor.focus();
    editor.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
  }, data);
}
const save = (page: Page) => button(page, "Save changes");
/** Save changes is disabled during a save too. The status tells when it finished. */
async function saveBoard(page: Page) {
  await save(page).click();
  await expect(board(page).getByText("Shared board", { exact: true })).toBeVisible();
  await expect(save(page)).toBeDisabled();
}
/** Opens the thread's shared board from its private sketch. */
async function openShared(page: Page) {
  await openBoard(page);
  await button(page, "Open shared board").click();
  await expect(board(page).getByText("Shared board", { exact: true })).toBeVisible();
  await expect(button(page, "Rectangle")).toBeVisible();
}
/** Draws one rectangle at a position on the canvas and returns its size on screen. */
async function rectangle(page: Page, left: number, top: number) {
  const box = (await board(page).locator("canvas.interactive").boundingBox())!;
  await button(page, "Rectangle").click();
  await page.mouse.move(box.x + box.width * left, box.y + box.height * top);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * left + 60, box.y + box.height * top + 40, { steps: 4 });
  await page.mouse.up();
}

/** Holds the picture until released, so other work can happen in between. */
async function holdPicture(page: Page) {
  const gate = await page.evaluateHandle(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    const gate = Promise.withResolvers<void>();
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      HTMLCanvasElement.prototype.toBlob = original;
      void gate.promise.then(() => original.apply(this, args));
    };
    return () => gate.resolve();
  });
  return () => gate.evaluate((resume) => resume());
}

/** Every message a viewer sends or receives. */
function traffic(page: Page) {
  const frames: string[] = [];
  page.on("websocket", (socket) => {
    for (const event of ["framesent", "framereceived"] as const)
      socket.on(event as "framesent", ({ payload }) => frames.push(String(payload)));
  });
  return frames;
}

async function addThreads(workspace: ScriptedWorkspace, desktop: Page, viewers: Page[]) {
  for (const [id, title] of [
    [ids.map, "Trail map"],
    [ids.guide, "Trail guide"],
  ])
    await desktop.evaluate(
      (thread) =>
        window.tuki.remote.request({
          type: "importThread",
          data: { thread, entries: [], usage: [] },
        }),
      { id: id!, title: title!, workspace: workspace.dir, provider: "claude", updated: Date.now() },
    );
  for (const viewer of viewers) await openThread(viewer, "Trail map");
}
async function openThread(page: Page, title: string) {
  await page
    .getByRole("navigation", { name: "Projects" })
    .getByText(title, { exact: true })
    .click();
  await expect(page.locator(".center .crumb strong")).toHaveText(title);
}
const pictureData = (page: Page) => picture(page).locator("img").getAttribute("src");

test.describe("paired local browser", () => {
  test.use({ localViewer: false });
  test("the browser reopens its private drawing after a restart and a busy port", async ({
    workspace,
    page: web,
  }) => {
    const desktop = await workspace.open(peer);
    await openBrowserViewer(web, join(workspace.dir, "profile"));
    await addThreads(workspace, desktop, [web, desktop]);
    const [device] = await desktop.evaluate(
      async () => (await window.tuki.managePhones!({ action: "list" })).devices,
    );
    expect(device?.workspace).toBe(true);
    const drawing = () => sketch(web, JSON.stringify([device!.id, ""]) + ":" + ids.map);
    const original = new URL(web.url());
    await openBoard(web);
    await draw(web);
    await expect.poll(() => drawing()).toEqual(drawn);
    expect(await sketch(desktop, ids.map)).toBeNull();
    await workspace.close();

    const busy = createServer((socket) => socket.destroy());
    busy.listen(Number(original.port), "127.0.0.1");
    await once(busy, "listening");
    const warning = web.getByText(/Previous private sketches are unavailable/);
    try {
      await workspace.open(peer);
      await openBrowserViewer(web, join(workspace.dir, "profile"));
      expect(new URL(web.url()).origin).not.toBe(original.origin);
      await expect(warning).toBeVisible();
      await openThread(web, "Trail map");
      await openBoard(web);
      await expect(attachButton(web)).toBeDisabled();
      await workspace.close();
    } finally {
      busy.close();
      await once(busy, "close");
    }

    const reopened = await workspace.open(peer);
    await openBrowserViewer(web, join(workspace.dir, "profile"));
    expect(new URL(web.url()).origin).toBe(original.origin);
    await expect(warning).toHaveCount(0);
    await openThread(web, "Trail map");
    await openBoard(web, true);
    await expect(attachButton(web)).toBeEnabled();
    expect(await drawing()).toEqual(drawn);
    expect(await sketch(reopened, ids.map)).toBeNull();
    await expect(picture(web)).toHaveCount(0);
  });
});

test.describe("Linked boards", () => {
  test("request one linked board and save an edit back to the owning thread", async ({
    workspace,
  }) => {
    const studio = await openLinkedHost("studio", workspace.dir);
    try {
      const { desktop, close } = await openPairingHost({
        open: (script, env) => workspace.open(script, { ...env, TUKI_LINKED_HOSTS: "1" }),
      });
      try {
        const threadId = studio.owner.views[0].selected;
        const owner = (action: import("@tuki/protocol").BoardAction) =>
          studio.owner.request({ type: "board", threadId, action });
        const read = { type: "read" } as const;
        await studio.owner.request({
          type: "thread",
          threadId,
          action: { type: "submit", text: "Survey trail markers" },
        });
        await owner({
          type: "publish",
          elements: [{ id: "start", type: "rectangle", x: 90, y: 120, width: 100, height: 50 }],
        });
        await addThreads(workspace, desktop, [desktop]);
        const invitation = await studio.invite({ action: "inviteControl" });
        await button(desktop, "Settings").click();
        await desktop.getByRole("button", { name: "Clients", exact: true }).click();
        await desktop.getByLabel("Private host link").fill(invitation);
        await button(desktop, "Link host").click();
        await expect(button(desktop, "Unlink")).toBeVisible();
        await button(desktop, "Close settings").click();
        await openBoard(desktop);
        await button(desktop, "Share").click();
        await desktop
          .getByLabel("Request a board from another server")
          .selectOption({ label: "studio / Survey trail markers" });
        await button(desktop, "Request access").click();
        await expect(desktop.getByText(/Waiting for the board owner/)).toBeVisible();
        const pending = await owner(read);
        expect(pending.requests.map((r) => r.thread)).toEqual([ids.map]);
        const id = pending.requests[0]!.id;
        await owner({ type: "grant", id, revision: pending.revision, access: "edit" });
        await expect(desktop.getByLabel("Agent in this thread")).toHaveValue("off", {
          timeout: 30_000,
        });
        await button(desktop, "Done").click();
        await expect(attachButton(desktop)).toBeEnabled();
        await draw(desktop);
        await saveBoard(desktop);
        const latest = await owner(read);
        expect(latest.elements).toMatchObject([
          { id: "start" },
          { type: "rectangle" },
          { text: label },
          { type: "arrow" },
        ]);
        await owner({ type: "grant", id, revision: latest.revision, access: "off" });
        await expect(board(desktop).getByRole("alert")).toContainText("no longer has access", {
          timeout: 30_000,
        });
        await expect(attachButton(desktop)).toBeDisabled();
        expect(await sketch(desktop, ids.map)).toBeNull();
        await button(desktop, "Close").click();
        await expect(picture(desktop)).toHaveCount(0);
      } finally {
        await close();
      }
    } finally {
      await studio.dispose();
    }
  });

  test("answer a request from the project list, see who reads the board before deleting and stop sharing", async ({
    workspace,
    page: web,
  }) => {
    const port = await freePort();
    const studio = await openLinkedHost("studio", workspace.dir);
    try {
      const desktop = await workspace.open(peer, {
        TUKI_LINKED_HOSTS: "1",
        TUKI_REMOTE_PORT: String(port),
        TUKI_REMOTE_ORIGIN: "https://desk.example.org",
      });
      await addThreads(workspace, desktop, [desktop, web]);

      const owner = (action: import("@tuki/protocol").BoardAction) =>
        desktop.evaluate(([threadId, action]) => window.tuki.board!(threadId, action), [
          ids.map,
          action,
        ] as const);
      await owner({
        type: "publish",
        elements: [{ id: "start", type: "rectangle", x: 90, y: 120, width: 100, height: 50 }],
      });
      await openThread(desktop, "Trail guide");
      const { invitation } = await desktop.evaluate(() =>
        window.tuki.remote.request({ type: "hosts", action: "inviteControl" }),
      );
      const { links } = await studio.manage({
        action: "link",
        invitation: invitation!.replace("https://desk.example.org", "http://127.0.0.1:" + port),
      });
      const link = links[0]!;
      await expect
        .poll(() => !!linkedHosts(studio.owner.views)[link.id]?.threads[ids.map])
        .toBe(true);
      const threadId = studio.owner.views[0].selected;
      const guest = (action: import("@tuki/protocol").BoardAction) =>
        studio.owner.request({ type: "board", threadId, action });
      await guest({ type: "join", host: link.id, revision: link.revision, thread: ids.map });

      // The browser cannot manage access, so only the desktop app lists the request.
      await expect(web.getByRole("button", { name: /Whiteboard request/ })).toHaveCount(0);
      await desktop.getByRole("button", { name: /Whiteboard request/ }).click();
      await expect(desktop.locator(".center .crumb strong")).toHaveText("Trail map");
      const access = desktop.getByRole("dialog", { name: "Shared whiteboard" });
      await access.getByRole("combobox", { name: /^Access for/ }).selectOption("edit");
      await expect(access.getByRole("combobox", { name: /^Access for/ })).toHaveValue("edit");
      await button(desktop, "Done").click();
      const seen = await guest({ type: "read" });
      expect(seen.elements).toHaveLength(1);
      await guest({
        type: "save",
        revision: seen.revision,
        elements: [...seen.elements!, { ...(seen.elements![0] as object), id: "end", x: 300 }],
      });
      await expect.poll(async () => (await owner({ type: "read" })).elements?.length).toBe(2);

      await button(desktop, "Close").click();
      await button(desktop, "Thread menu").click();
      await desktop.getByRole("menuitem", { name: "Delete" }).click();
      const dialog = desktop.getByRole("dialog", { name: "Delete this thread?" });
      await expect(dialog).toContainText("1 linked thread loses access to it.");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await openBoard(desktop);
      await button(desktop, "Access").click();
      await button(desktop, "Stop sharing…").click();
      await access.getByRole("button", { name: "Stop sharing", exact: true }).click();
      await expect(access.getByRole("combobox", { name: /^Access for/ })).toHaveCount(0);
      expect(await guest({ type: "read" })).toMatchObject({ state: "unavailable", lost: "ended" });
      expect((await owner({ type: "read" })).elements).toHaveLength(2);
    } finally {
      await studio.dispose();
    }
  });

  test("a guest keeps the drawing while its owner is offline and saves after", async ({
    workspace,
  }) => {
    const studio = await openLinkedHost("studio", workspace.dir);
    try {
      const desktop = await workspace.open(peer, { TUKI_LINKED_HOSTS: "1" });
      await addThreads(workspace, desktop, [desktop]);
      const source = studio.owner.views[0].selected;
      const owner = (action: import("@tuki/protocol").BoardAction) =>
        studio.owner.request({ type: "board", threadId: source, action });
      const guest = (action: import("@tuki/protocol").BoardAction) =>
        desktop.evaluate(([threadId, action]) => window.tuki.board!(threadId, action), [
          ids.map,
          action,
        ] as const);
      await owner({
        type: "publish",
        elements: [{ id: "start", type: "rectangle", x: 90, y: 120, width: 100, height: 50 }],
      });
      const invitation = await studio.invite({ action: "inviteControl" });
      await desktop.evaluate(() => window.tuki.manageHosts!({ action: "rename", name: "Desk" }));
      const { links } = await desktop.evaluate(
        (invitation) => window.tuki.manageHosts!({ action: "link", invitation }),
        invitation,
      );
      const { id: host, revision } = links[0]!;
      await expect
        .poll(() =>
          guest({ type: "join", host, revision, thread: source }).then(
            ({ state }) => state,
            () => "waiting",
          ),
        )
        .toBe("pending");
      const pending = await owner({ type: "read" });
      const { id } = pending.requests[0]!;
      await openBoard(desktop);
      await expect(board(desktop).getByText(/Waiting for access/)).toBeVisible();
      await owner({ type: "grant", id, revision: pending.revision, access: "edit" });
      await expect(board(desktop).getByText(/Access approved/)).toBeVisible({ timeout: 15_000 });
      await button(desktop, "Open shared board").click();
      await expect(button(desktop, "Rectangle")).toBeVisible();

      await studio.stop();
      await expect(board(desktop).getByText("Owner offline · View only")).toBeVisible({
        timeout: 30_000,
      });
      await expect(attachButton(desktop)).toBeEnabled();
      await expect(button(desktop, "Rectangle")).toHaveCount(0);
      await studio.start();
      await expect(button(desktop, "Rectangle")).toBeVisible({ timeout: 30_000 });

      // Edits made before an outage are never locked or dropped.
      await rectangle(desktop, 0.6, 0.6);
      await studio.stop();
      // The window can learn about the outage before anyone chooses Save.
      await save(desktop)
        .click({ timeout: 2000 })
        .catch(() => {});
      const alert = board(desktop).getByRole("alert");
      await expect(alert).toContainText("The board owner is offline", { timeout: 30_000 });
      await rectangle(desktop, 0.6, 0.3);

      // They return after a restart too, while the owner is still away.
      await desktop.reload();
      await openThread(desktop, "Trail map");
      await openBoard(desktop);
      await expect(alert).toContainText("The board owner is offline", { timeout: 30_000 });
      await expect(button(desktop, "Keep in private sketch")).toBeEnabled();
      await studio.start();
      await expect(save(desktop)).toBeEnabled({ timeout: 30_000 });
      await saveBoard(desktop);
      expect((await owner({ type: "read" })).elements).toHaveLength(3);
    } finally {
      await studio.dispose();
    }
  });
});

test("cancel a shared picture without sending unsaved changes to the draft", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [desktop]);
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await expect(desktop.getByLabel("Agent in this thread")).toHaveValue("off");
  await button(desktop, "Done").click();
  await draw(desktop);
  const release = await holdPicture(desktop);
  await attachButton(desktop).click();
  await button(desktop, "Cancel").click();
  await button(desktop, "Discard and close").click();
  await release();
  // The thread reopens the board it showed last, without the discarded edits.
  await openBoard(desktop);
  await expect(board(desktop).getByText("Shared board", { exact: true })).toBeVisible();
  await expect(attachButton(desktop)).toBeDisabled();
  await draw(desktop);
  await saveBoard(desktop);
  const finish = await holdPicture(desktop);
  await attachButton(desktop).click();
  await expect(button(desktop, "Rectangle")).toHaveCount(0);
  await button(desktop, "Cancel").click();
  await finish();
  await expect(picture(desktop)).toHaveCount(0);
});

test("two viewers keep their zoom, undo and edits when the other one saves", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  const read = () =>
    desktop.evaluate(
      (threadId) =>
        window.tuki.remote.request({
          type: "board",
          threadId,
          action: { type: "read" },
        }),
      ids.map,
    );
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await button(desktop, "Done").click();
  await expect(save(desktop)).toBeDisabled();
  await rectangle(desktop, 0.3, 0.3);
  await saveBoard(desktop);
  await button(desktop, "Zoom in").click();
  await expect(button(desktop, "Reset zoom, 110%")).toBeVisible();

  await openShared(web);
  await rectangle(web, 0.6, 0.6);
  await saveBoard(web);
  // Copy the canvas each viewer shows, since the drawing stays out of the page.
  const copied = await holdClipboard(desktop);
  const shapesOn = (page: Page, copied: () => Promise<string>) => async () => {
    await board(page).locator(".excalidraw").first().focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    const text = await copied();
    return text ? JSON.parse(text).elements.length : 0;
  };
  const shown = shapesOn(desktop, copied);
  await expect.poll(shown, { timeout: 15_000 }).toBe(2);
  await expect(button(desktop, "Reset zoom, 110%")).toBeVisible();
  // Undo steps back through the selection first. Then it removes this viewer's rectangle
  // and leaves the other one.
  await expect
    .poll(async () => {
      await button(desktop, "Undo").click();
      return save(desktop).isEnabled();
    })
    .toBe(true);
  await expect.poll(shown).toBe(1);
  await saveBoard(desktop);
  expect((await read()).elements).toHaveLength(1);

  // Both draw. The second one learns about it before saving.
  await expect.poll(shapesOn(web, await holdClipboard(web)), { timeout: 15_000 }).toBe(1);
  await rectangle(desktop, 0.3, 0.6);
  await rectangle(web, 0.6, 0.3);
  await saveBoard(web);
  const latest = await read();
  expect(latest.elements).toHaveLength(2);
  const alert = board(desktop).getByRole("alert");
  await expect(alert).toContainText("Someone else saved a newer version", { timeout: 15_000 });
  await expect(save(desktop)).toBeDisabled();
  await button(desktop, "Copy my changes").click();
  await expect(button(desktop, "Copied")).toBeVisible();
  expect(JSON.parse(await copied()).elements).toHaveLength(1);

  // Opening another thread closes the board. Its edits wait on this device.
  await desktop
    .getByRole("navigation", { name: "Projects", includeHidden: true })
    .getByText("Trail guide", { exact: true })
    .evaluate((row: HTMLElement) => row.click());
  await expect(board(desktop)).toHaveCount(0);
  await openThread(desktop, "Trail map");
  await openBoard(desktop);
  await expect(alert).toContainText("Someone else saved a newer version");
  // A paste does not render the notice again. The private copy must still include it.
  await board(desktop).locator("canvas.interactive").hover();
  await paste(desktop, { text: label });
  await expect.poll(shown).toBe(3);
  await button(desktop, "Keep in private sketch").click();
  await expect(board(desktop).getByText("Private on this device.")).toBeVisible();
  await expect.poll(() => sketch(desktop, ids.map)).toHaveLength(3);
  expect((await read()).drawing).toBe(latest.drawing);
  await button(desktop, "Open shared board").click();
  await expect(board(desktop).getByText("Shared board", { exact: true })).toBeVisible();
  await expect(save(desktop)).toBeDisabled();

  // The picture includes the last paste too.
  await board(desktop).locator("canvas.interactive").hover();
  for (const [i, text] of [label, "Harbor"].entries()) {
    await paste(desktop, { text });
    await expect.poll(shown).toBe(3 + i);
  }
  const attached = board(desktop).getByRole("alert").filter({ hasText: "Picture attached" });
  // The open board hides the composer from assistive technology.
  const pictures = desktop.getByRole("button", {
    name: "Preview Whiteboard.png",
    includeHidden: true,
  });
  for (const count of [1, 2]) {
    await attachButton(desktop).click();
    await expect(attached).toBeVisible();
    await button(desktop, "Keep editing").click();
    await expect(pictures).toHaveCount(count);
  }
  const thumbnails = pictures.locator("img");
  await expect(thumbnails).toHaveCount(2);
  const [first, second] = await thumbnails.evaluateAll((images: HTMLImageElement[]) =>
    images.map(({ src }) => src),
  );
  expect(first).toMatch(/^data:image\/png;base64,.+/);
  expect(first === second, "Attaching again shows the same drawing").toBe(true);
});

test("copy recovery follows the latest attempt and drawing after a conflict", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await button(desktop, "Done").click();
  await expect(save(desktop)).toBeDisabled();
  await openShared(web);
  await board(web).locator("canvas.interactive").hover();
  await paste(web, { text: "West" });
  await expect(save(web)).toBeEnabled();
  await board(desktop).locator("canvas.interactive").hover();
  await paste(desktop, { text: "East" });
  await saveBoard(desktop);
  await expect(board(web).getByText(/Someone else saved a newer version/)).toBeVisible({
    timeout: 15_000,
  });
  const read = () =>
    desktop.evaluate(
      (threadId) =>
        window.tuki.remote.request({ type: "board", threadId, action: { type: "read" } }),
      ids.map,
    );
  const latest = await read();
  expect(latest.elements).toMatchObject([{ text: "East" }]);
  const errors: string[] = [];
  web.on("pageerror", (error) => errors.push(error.message));
  const copy = button(web, "Copy my changes");
  const copied = button(web, "Copied");
  const failed = board(web).getByText(/Could not copy your changes/);
  const payload = await holdClipboard(web);
  await copy.click();
  await expect(copied).toBeVisible();
  expect(JSON.parse(await payload()).elements).toMatchObject([{ text: "West" }]);
  await board(web).locator("canvas.interactive").hover();
  await paste(web, { text: "North" });
  await expect(copy).toBeVisible();
  for (const mode of ["missing", "throw", "reject"] as const) {
    await web.evaluate((mode) => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value:
          mode === "missing"
            ? undefined
            : {
                writeText() {
                  const error = new Error("clipboard blocked");
                  if (mode === "throw") throw error;
                  return Promise.reject(error);
                },
              },
      });
    }, mode);
    await (mode === "missing" ? copy : copied).click();
    await expect(failed).toContainText("Choose Copy my changes to retry or Keep in private sketch");
    await expect(copy).toBeEnabled();
    await expect(copied).toHaveCount(0);
    await expect(button(web, "Keep in private sketch")).toBeEnabled();
    const retry = await holdClipboard(web);
    await copy.click();
    await expect(copied).toBeVisible();
    await expect(failed).toHaveCount(0);
    expect(JSON.parse(await retry()).elements).toMatchObject([{ text: "West" }, { text: "North" }]);
  }

  const delay = () =>
    web.evaluateHandle(() => {
      const pending = Promise.withResolvers<void>();
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => pending.promise },
      });
      return pending;
    });
  const copying = button(web, "Copying…");
  const beforeEdit = await delay();
  await copied.click();
  await expect(copying).toBeVisible();
  await expect(copied).toHaveCount(0);
  await board(web).locator("canvas.interactive").hover();
  await paste(web, { text: "South" });
  await expect(copy).toBeEnabled();
  await beforeEdit.evaluate(({ resolve }) => resolve());
  await expect(copied).toHaveCount(0);
  const beforeRetry = await delay();
  await copy.click();
  await expect(copying).toBeEnabled();
  const retry = await holdClipboard(web);
  await copying.click();
  await expect(copied).toBeVisible();
  await beforeRetry.evaluate(({ reject }) => reject(new Error("late denial")));
  const local = ["West", "North", "South"];
  expect(JSON.parse(await retry()).elements.map((shape: Shape) => shape.text)).toEqual(local);
  await expect(copied).toBeVisible();
  await expect(failed).toHaveCount(0);
  await button(web, "Keep in private sketch").click();
  await expect(board(web).getByText("Private on this device.")).toBeVisible();
  await button(web, "Close").click();
  await openBoard(web, true);
  expect(await sketch(web, ids.map)).toEqual(local);
  const reopened = await holdClipboard(web);
  await board(web).locator(".excalidraw").first().focus();
  await web.keyboard.press("ControlOrMeta+a");
  await web.keyboard.press("ControlOrMeta+c");
  expect(JSON.parse(await reopened()).elements.map((shape: Shape) => shape.text)).toEqual(local);
  expect((await read()).drawing).toBe(latest.drawing);
  expect(errors).toEqual([]);
});

test("the canvas stays still while someone draws in a narrow window", async ({
  page: web,
  workspace,
}) => {
  const frames = traffic(web);
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await button(desktop, "Done").click();
  await expect(save(desktop)).toBeDisabled();
  await web.setViewportSize({ width: 420, height: 800 });
  await openShared(web);
  const canvas = board(web).locator("canvas.interactive");
  const before = (await canvas.boundingBox())!;
  await button(web, "Rectangle").click();
  const [x, y] = [before.x + 120, before.y + 200];
  await web.mouse.move(x, y);
  await web.mouse.down();
  await web.mouse.move(x + 40, y + 30, { steps: 3 });
  // Another save arrives in the middle of the stroke.
  await rectangle(desktop, 0.7, 0.7);
  await saveBoard(desktop);
  const revision = await desktop.evaluate(
    async (id) => (await window.tuki.board!(id, { type: "read" })).revision,
    ids.map,
  );
  // The next poll names the revision already processed while the pointer is down.
  await expect
    .poll(
      () =>
        frames.some((frame) => {
          const { command } = JSON.parse(frame);
          return (
            command?.type === "board" &&
            command.threadId === ids.map &&
            command.action.type === "read" &&
            command.action.known === revision
          );
        }),
      { timeout: 15_000 },
    )
    .toBe(true);
  await expect(board(web).getByRole("alert")).toHaveCount(0);
  expect(await canvas.boundingBox()).toEqual(before);
  await web.mouse.move(x + 70, y + 50, { steps: 3 });
  await web.mouse.up();
  // The warning waited for the end of the stroke.
  await expect(board(web).getByRole("alert")).toContainText("Someone else saved");
  await button(web, "Keep in private sketch").click();
  const kept = () =>
    web.evaluate(
      (id) => JSON.parse(localStorage.getItem("tuki.whiteboard." + id) ?? "{}").elements,
      ids.map,
    );
  await expect.poll(async () => (await kept())?.length).toBe(1);
  const [shape] = await kept();
  expect(shape.width).toBeCloseTo(70, 0);
  expect(shape.height).toBeCloseTo(50, 0);
});

test("closing a blank side tab keeps its private sketch through reload", async ({
  workspace,
  page: web,
}) => {
  const frames = traffic(web);
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await web.setViewportSize({ width: 1440, height: 900 });
  await button(web, "Side chats").click();
  await web.getByRole("menuitem", { name: "New side chat" }).click();
  const attach = web.locator(".side-view").getByRole("button", { name: "Attach", exact: true });
  await attach.click();
  await web.getByRole("menuitem", { name: "Whiteboard", exact: true }).click();
  await expect(board(web).locator("canvas.interactive")).toBeVisible();
  await draw(web);
  await button(web, "Close").click();
  const id = await web.evaluate(() =>
    Object.keys(localStorage)
      .find((name) => name.startsWith("tuki.whiteboard."))
      ?.slice("tuki.whiteboard.".length),
  );
  expect(id).toBeTruthy();
  expect(id).not.toBe(ids.map);
  await expect.poll(() => sketch(web, id!)).toEqual(drawn);
  await button(web, "Close Side chat tab").click();
  await expect(attach).toHaveCount(0);
  // Closing an untouched neighbor should leave exactly the sketched chat.
  await button(web, "Side chats").click();
  await web.getByRole("menuitem", { name: "New side chat" }).click();
  await expect(attach).toBeVisible();
  const neighbor = await web.getByRole("tab", { name: /Side chat$/, selected: true }).innerText();
  expect(neighbor).toMatch(/^#[0-9a-f-]+ Side chat$/);
  await button(web, "Close " + neighbor + " tab").click();
  await input(web).fill("Keep the map");
  await expect(input(desktop)).toHaveValue("Keep the map");
  await web.reload();
  await button(web, "Side chats").click();
  await expect(web.getByRole("menuitem", { name: "Side chat", exact: true })).toHaveCount(1);
  await web.getByRole("menuitem", { name: "Side chat", exact: true }).click();
  await attach.click();
  await web.getByRole("menuitem", { name: "Whiteboard, sketch saved" }).click();
  await expect(board(web).locator("canvas.interactive")).toBeVisible();
  expect(await sketch(web, id!)).toEqual(drawn);
  expect(await sketch(desktop, id!)).toBeNull();
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.some((frame) => frame.includes(label))).toBe(false);
  await button(web, "Close").click();
  await deleteReviewedThread(desktop, ids.map);
  await expect.poll(() => sketch(web, id!)).toBeNull();
});

test("closing a side chat on desktop preserves a paired viewer's private board", async ({
  workspace,
  context,
}) => {
  const phone = await context.newPage();
  const frames = traffic(phone);
  const { desktop, close } = await openPairingHost(workspace);
  try {
    const { origin, pair } = await desktop.evaluate(() =>
      window.tuki.managePhones!({ action: "pairWorkspace", terminal: false }),
    );
    if (!origin || !pair) throw new Error("Missing pairing invitation");
    await phone.goto(origin + "/#pair=" + pair);
    await button(phone, "Pair device").click();
    await addThreads(workspace, desktop, [desktop, phone]);
    await button(desktop, "Side chats").click();
    await desktop.getByRole("menuitem", { name: "New side chat" }).click();
    await phone.setViewportSize({ width: 390, height: 844 });
    await button(phone, "Tools").click();
    await phone.getByRole("menuitem", { name: "Side chat", exact: true }).click();
    const attach = phone.locator(".side-view").getByRole("button", { name: "Attach", exact: true });
    await attach.click();
    await phone.getByRole("menuitem", { name: "Whiteboard", exact: true }).click();
    await expect(board(phone).locator("canvas.interactive")).toBeVisible();
    await draw(phone);
    await button(phone, "Close").click();
    await button(desktop, "Close Side chat tab").click();
    await input(desktop).fill("Check the route");
    await expect.poll(() => frames.some((frame) => frame.includes("Check the route"))).toBe(true);
    await expect(attach).toBeVisible();
    await phone.reload();
    await attach.click();
    await phone.getByRole("menuitem", { name: "Whiteboard, sketch saved" }).click();
    await expect(attachButton(phone)).toBeEnabled();
    expect(frames.some((frame) => frame.includes(label))).toBe(false);
  } finally {
    await phone.close();
    await close();
  }
});

test("the side chat opens its own board without sharing the main thread sketch", async ({
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [desktop]);
  const message = input(desktop);
  await message.fill("/side Check weather");
  await message.press("Enter");
  const side = desktop.locator(".side-view");
  await expect(side.getByRole("button", { name: "Add to chat" })).toBeEnabled();
  await side.getByRole("button", { name: "Attach", exact: true }).click();
  await desktop.getByRole("menuitem", { name: "Whiteboard", exact: true }).click();
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await expect(desktop.getByLabel("Agent in this thread")).toHaveValue("off");
  await button(desktop, "Done").click();
  await button(desktop, "Close").click();
  const main = await desktop.evaluate(
    (threadId) => window.tuki.remote.request({ type: "board", threadId, action: { type: "read" } }),
    ids.map,
  );
  expect(main).toMatchObject({ state: "private" });
});

test("share a copy, edit it in the browser and reopen the untouched private sketch", async ({
  page: web,
  workspace,
}) => {
  const frames = traffic(web);
  const sawLabel = () => frames.some((frame) => frame.includes(label));
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await openBoard(desktop);
  await draw(desktop);
  await expect.poll(() => sketch(desktop, ids.map)).toEqual(drawn);
  await button(desktop, "Share").click();
  expect(frames.length).toBeGreaterThan(0);
  expect(sawLabel()).toBe(false);
  await button(desktop, "Create shared board").click();
  const agent = desktop.getByRole("combobox", { name: "Agent in this thread" });
  await expect(agent).toHaveValue("off");
  await agent.selectOption("view");
  await expect(agent).toHaveValue("view");
  await button(desktop, "Done").click();
  // Publishing a copy must not broadcast the scene to thread viewers.
  expect(sawLabel()).toBe(false);
  await openBoard(web);
  await button(web, "Share").click();
  await expect(web.getByRole("dialog", { name: "Shared whiteboard" })).toBeVisible();
  await button(web, "Done").click();
  await expect(board(web).getByText("Shared board", { exact: true })).toBeVisible();
  expect(sawLabel()).toBe(true);
  await expect(attachButton(web)).toBeEnabled();
  await button(web, "Clear").click();
  await saveBoard(web);
  await expect(attachButton(desktop)).toBeDisabled({ timeout: 30_000 });
  await button(desktop, "Private sketch").click();
  await expect(attachButton(desktop)).toBeEnabled();
  expect(await sketch(desktop, ids.map)).toEqual(drawn);
  expect(await sketch(web, ids.map)).toBeNull();
  await button(desktop, "Close").click();
  await button(web, "Close").click();
  await expect(picture(web)).toHaveCount(0);
});

async function blockSketchWrites(page: Page) {
  const restore = await page.evaluateHandle(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (name, value) {
      if (name.startsWith("tuki.whiteboard.")) throw new DOMException("Full", "QuotaExceededError");
      write.call(this, name, value);
    };
    return () => {
      Storage.prototype.setItem = write;
    };
  });
  return () => restore.evaluate((restore) => restore());
}

for (const client of ["desktop", "web"]) {
  test(`private edits survive a failed save on the shared board in ${client}`, async ({
    page: web,
    workspace,
  }) => {
    const frames = traffic(web);
    const desktop = await workspace.open(peer);
    await addThreads(workspace, desktop, [desktop, web]);
    const page = client === "desktop" ? desktop : web;
    await openBoard(desktop);
    await draw(desktop);
    await expect.poll(() => sketch(desktop, ids.map)).toEqual(drawn);
    await button(desktop, "Share").click();
    await button(desktop, "Create shared board").click();
    await button(desktop, "Done").click();
    if (page === web) {
      await openBoard(web);
      await draw(web);
      await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
    } else await button(page, "Private sketch").click();
    await expect(button(page, "Open shared board")).toBeVisible();
    const restore = await blockSketchWrites(page);
    const text = "Private detour";
    await board(page).locator("canvas.interactive").hover();
    await paste(page, { text });
    await expect(button(page, "Undo")).toBeEnabled();
    await button(page, "Open shared board").click();
    await expect(board(page).getByText("Shared board", { exact: true })).toBeVisible();
    const alert = board(page).getByRole("alert");
    await expect(alert).toContainText("private sketch is not saved");
    if (page === web) {
      await button(page, "Clear").click();
      await expect(save(page)).toBeEnabled();
      await button(page, "Close").click();
      await button(page, "Discard and close").click();
      await expect(button(page, "Discard private edits and close")).toBeVisible();
      await button(page, "Keep editing").click();
    }
    await button(page, "Close").click();
    await expect(button(page, "Discard private edits and close")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("tuki-back", { cancelable: true })));
    await expect(alert).toBeVisible();
    expect(await sketch(page, ids.map)).toEqual(drawn);
    await restore();
    await button(page, "Retry save").click();
    await expect(alert).toHaveCount(0);
    await button(page, "Close").click();
    await expect(board(page)).toHaveCount(0);
    await openBoard(page, true);
    await button(page, "Private sketch").click();
    await expect(attachButton(page)).toBeEnabled();
    expect(frames.some((frame) => frame.includes(text))).toBe(false);
    expect(await sketch(page, ids.map)).toEqual([...drawn, text]);
  });
}

test("an attached picture does not discard private edits when storage is blocked", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [desktop, web]);
  await openBoard(web);
  await draw(web);
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  const restore = await blockSketchWrites(web);
  await paste(web, { text: "Footpath" });
  await expect(board(web).getByRole("alert")).toContainText("not saved");
  const canLeave = () =>
    web.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await canLeave()).toBe(false);
  await attachButton(web).click();
  await expect(picture(desktop)).toHaveCount(1);
  await expect(board(web).getByRole("alert")).toContainText("Picture attached");
  await button(web, "Close").click();
  await button(web, "Keep editing").click();
  await expect(board(web)).toBeVisible();
  await button(web, "Close").click();
  await restore();
  await button(web, "Discard private edits and close").click();
  await expect(board(web)).toHaveCount(0);
  expect(await canLeave()).toBe(true);
  await openBoard(web, true);
  expect(await sketch(web, ids.map)).toEqual(drawn);
  await expect(picture(desktop)).toHaveCount(1);
});

async function openWindowPair(workspace: ScriptedWorkspace, web: Page) {
  const desktop = await workspace.open(peer);
  const other = await web.context().newPage();
  await other.route("https://models.dev/**", (route) => route.abort());
  await openLocalRenderer(other, join(workspace.dir, "profile"));
  await addThreads(workspace, desktop, [desktop, web, other]);
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await button(desktop, "Done").click();
  return { desktop, other };
}

test("a second window's sketch survives a blocked reload and an explicit choice", async ({
  page: web,
  workspace,
}) => {
  const { desktop, other } = await openWindowPair(workspace, web);
  await openBoard(web);
  await openBoard(other);
  await draw(other);
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  await draw(web, "Bridge");
  await expect(board(web).getByRole("alert")).toContainText("changed in another window");
  await button(web, "Open shared board").click();
  await expect(board(web).getByRole("alert")).toContainText("private sketch changed");
  await button(web, "Close").click();
  await expect(button(web, "Discard private edits and close")).toBeVisible();
  await button(web, "Private sketch").click();
  const restore = await web.evaluateHandle(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name.startsWith("tuki.whiteboard.")) throw new DOMException("Blocked", "SecurityError");
      return read.call(this, name);
    };
    return () => {
      Storage.prototype.getItem = read;
    };
  });
  await button(web, "Open that version").click();
  await expect(attachButton(web)).toBeEnabled();
  await expect(board(web).getByRole("alert")).toContainText("blocked");
  expect(await sketch(other, ids.map)).toEqual(drawn);
  await restore.evaluate((restore) => restore());
  await button(web, "Retry save").click();
  await expect(button(web, "Keep this one")).toBeEnabled();
  await button(web, "Open shared board").click();
  await rectangle(web, 0.4, 0.5);
  await expect(save(web)).toBeEnabled();
  await expect(button(web, "Private sketch")).toBeDisabled();
  await button(web, "Replace saved private sketch").click();
  await expect.poll(() => sketch(other, ids.map)).toEqual(["rectangle", "Bridge", "arrow"]);
  await expect(save(web)).toBeEnabled();
  await saveBoard(web);
  await expect(attachButton(desktop)).toBeEnabled({ timeout: 30_000 });
  await button(web, "Close").click();
  await expect(board(web)).toHaveCount(0);
  await other.close();
});

test("a failed private copy leaves the other window's drawing usable", async ({
  page: web,
  workspace,
}) => {
  const { desktop, other } = await openWindowPair(workspace, web);
  await openBoard(other);
  await openShared(web);
  await draw(other);
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  await rectangle(web, 0.3, 0.3);
  await rectangle(desktop, 0.6, 0.6);
  await saveBoard(desktop);
  await web.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
  await button(web, "Copy my changes").click({ timeout: 15_000 });
  const copyFailed = board(web).getByText(/Could not copy your changes/);
  await expect(copyFailed).toBeVisible();
  const restore = await blockSketchWrites(web);
  await button(web, "Keep in private sketch").click();
  await expect(board(web).getByText(/Could not save the private sketch/)).toBeVisible();
  await expect(copyFailed).toHaveCount(0);
  await button(web, "Discard mine and open latest").click();
  await button(web, "Private sketch").click();
  await expect(board(web).getByRole("alert")).toHaveCount(0);
  await expect(attachButton(web)).toBeEnabled();
  await expect(button(web, "Clear")).toBeEnabled();
  await restore();
  await button(web, "Close").click();
  expect(await sketch(other, ids.map)).toEqual(drawn);
  await other.close();
});

test("a sketch stays on its device until someone attaches a picture of it", async ({
  page: web,
  workspace,
}) => {
  const frames = traffic(web);
  const outside: string[] = [];
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  web.on("request", (request) => {
    const { protocol, hostname } = new URL(request.url());
    // The model catalog has its own fixed address. The editor may not add another.
    if (protocol.startsWith("http") && !["127.0.0.1", "models.dev"].includes(hostname))
      outside.push(hostname);
  });
  await openBoard(web);
  await expect(attachButton(web)).toBeDisabled();
  await draw(web);
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  await button(web, "Close").click();
  await expect(board(web)).toHaveCount(0);

  await web.reload();
  await expect(web.locator(".center .crumb strong")).toHaveText("Trail map");
  await openBoard(web, true);
  await expect(attachButton(web)).toBeEnabled();
  expect(await sketch(web, ids.map)).toEqual(drawn);
  // Another viewer of the same thread knows nothing about the sketch.
  await openBoard(desktop);
  await expect(attachButton(desktop)).toBeDisabled();
  await button(desktop, "Close").click();
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.filter((frame) => frame.includes(label) || frame.includes("Whiteboard"))).toEqual(
    [],
  );

  await attachButton(web).click();
  await expect(board(web)).toHaveCount(0);
  for (const viewer of [web, desktop]) await expect(picture(viewer)).toBeVisible();
  await expect(button(web, "Attach")).toBeFocused();
  const attached = await pictureData(desktop);
  // The attached picture has no editable copy of the sketch.
  expect(Buffer.from(attached!.split(",")[1]!, "base64").includes("excalidraw")).toBe(false);
  expect(frames.filter((frame) => frame.includes(label))).toEqual([]);

  // Editing afterwards changes the sketch only.
  await openBoard(web, true);
  await button(web, "Clear").click();
  await expect.poll(() => sketch(web, ids.map)).toBeNull();
  await board(web).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  await button(web, "Clear").click();
  await button(web, "Close").click();
  expect(await sketch(web, ids.map)).toBeNull();
  await web.reload();
  for (const viewer of [web, desktop]) expect(await pictureData(viewer)).toBe(attached);

  // Nothing was sent. The agent gets the picture with the next message.
  await expect(web.locator(".message")).toHaveCount(0);
  await input(web).fill("context test");
  await input(web).press("Enter");
  await expect(desktop.getByText(/^Blocks .*image/)).toBeVisible();
  expect(outside).toEqual([]);
});

test("typing in another viewer and switching threads leave a pending picture with its thread", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await input(web).fill("Move the lantern");
  await expect(input(desktop)).toHaveValue("Move the lantern");
  const files = web.locator('input[type="file"]').first();
  await files.setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("x"),
  });
  await expect(button(desktop, "Remove attachment, notes.txt")).toBeVisible();

  await openBoard(web);
  await draw(web);
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  const release = await holdPicture(web);
  await attachButton(web).click();
  await expect(button(web, "Attaching…")).toBeDisabled();
  await input(desktop).fill("Move the lantern to the bridge");
  // A notification or another control can open a thread while the board covers the sidebar.
  await web
    .getByRole("navigation", { name: "Projects", includeHidden: true })
    .getByText("Trail guide", { exact: true })
    .evaluate((row: HTMLElement) => row.click());
  await expect(web.locator(".center .crumb strong")).toHaveText("Trail guide");
  await expect(board(web)).toHaveCount(0);
  await release();

  await expect(picture(desktop)).toBeVisible();
  await expect(button(desktop, "Remove attachment, notes.txt")).toBeVisible();
  await expect(input(desktop)).toHaveValue("Move the lantern to the bridge");
  await expect(picture(web)).toHaveCount(0);
  await expect(input(web)).toHaveValue("");
  await openBoard(web);
  await expect(attachButton(web)).toBeDisabled();
  await button(web, "Close").click();
  await openThread(web, "Trail map");
  await expect(picture(web)).toBeVisible();
  await expect(input(web)).toHaveValue("Move the lantern to the bridge");
  await openBoard(web, true);
});

test("cancelling and attachment limits keep the draft, files and sketch", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  await input(web).fill("Compare the routes");
  await openBoard(web);
  await draw(web);
  const release = await holdPicture(web);
  await attachButton(web).click();
  await button(web, "Cancel").click();
  await expect(board(web)).toHaveCount(0);
  await release();
  const files = Array.from({ length: 8 }, (_, i) => ({
    name: `route-${i}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from("x"),
  }));
  await web.locator('input[type="file"]').first().setInputFiles(files);
  const removals = (page: Page) => page.getByRole("button", { name: /^Remove (?:image|attach)/ });
  for (const viewer of [web, desktop]) {
    await expect(removals(viewer)).toHaveCount(8);
    await expect(picture(viewer)).toHaveCount(0);
  }
  await openBoard(web, true);
  await attachButton(web).click();
  // The board stays open, so a sketch that could not be saved is not lost.
  await expect(board(web).getByRole("alert")).toContainText("The message has no room");
  await button(web, "Close").click();
  await expect(web.getByRole("alert")).toContainText("Attach up to eight files.");
  for (const viewer of [web, desktop]) {
    await expect(removals(viewer)).toHaveCount(8);
    await expect(input(viewer)).toHaveValue("Compare the routes");
  }
  expect(await sketch(web, ids.map)).toEqual(drawn);

  // A file from another viewer can fill the last place after the picture was requested.
  await button(web, "Remove attachment, route-7.txt").click();
  await expect(removals(desktop)).toHaveCount(7);
  await openBoard(web, true);
  const finish = await holdPicture(web);
  await attachButton(web).click();
  await desktop.locator('input[type="file"]').first().setInputFiles(files.slice(7));
  await expect(removals(desktop)).toHaveCount(8);
  await finish();
  await expect(board(web).getByRole("alert")).toContainText("Check the draft before retrying");
  await button(web, "Close").click();
  await expect(web.getByRole("alert")).toContainText("Attach up to eight files.");
  await expect(picture(web)).toHaveCount(0);
  await expect(removals(desktop)).toHaveCount(8);
});

test("a rejected upload keeps the unsaved shared drawing and never confirms an attachment", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web, desktop]);
  const files = Array.from({ length: 8 }, (_, i) => ({
    name: "marker-" + i + ".txt",
    mimeType: "text/plain",
    buffer: Buffer.from("x"),
  }));
  await web.locator('input[type="file"]').first().setInputFiles(files.slice(0, 7));
  await expect(desktop.getByRole("button", { name: /Remove attachment/ })).toHaveCount(7);
  await openBoard(desktop);
  await button(desktop, "Share").click();
  await button(desktop, "Create shared board").click();
  await expect(desktop.getByLabel("Agent in this thread")).toHaveValue("off");
  await button(desktop, "Done").click();
  await draw(desktop);
  const finish = await holdPicture(desktop);
  await attachButton(desktop).click();
  await web.locator('input[type="file"]').first().setInputFiles(files.slice(7));
  await expect(web.getByRole("button", { name: /Remove attachment/ })).toHaveCount(8);
  await finish();
  await expect(board(desktop).getByRole("alert")).toContainText("Check the draft before retrying");
  await expect(button(desktop, "Discard and close")).toHaveCount(0);
  await expect(picture(web)).toHaveCount(0);
  await button(web, "Remove attachment, marker-7.txt").click();
  // The composer is behind the open whiteboard dialog.
  await expect(
    desktop.locator('.attachments button[aria-label^="Remove attachment,"]'),
  ).toHaveCount(7);
  await attachButton(desktop).click();
  await expect(board(desktop).getByRole("alert")).toContainText("Picture attached to the draft");
  await expect(picture(web)).toHaveCount(1);
  const first = await pictureData(web);
  await button(desktop, "Clear").click();
  await expect(button(desktop, "Discard and close")).toHaveCount(0);
  await draw(desktop, "Revised route");
  const release = await holdPicture(desktop);
  await attachButton(desktop).click();
  await expect(button(desktop, "Discard and close")).toHaveCount(0);
  await release();
  await expect(board(desktop).getByRole("alert")).toContainText("The message has no room");
  await expect(board(desktop)).not.toContainText("Picture attached");
  expect(await pictureData(web)).toEqual(first);
  await saveBoard(desktop);
  await button(desktop, "Close").click();
  await openBoard(web);
  await button(web, "Share").click();
  await button(web, "Done").click();
  await expect(attachButton(web)).toBeEnabled();
});

test("removing and reopening a project keeps an older private sketch across reload", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web]);
  await openBoard(web);
  await draw(web);
  await button(web, "Close").click();
  await expect.poll(() => sketch(web, ids.map)).toEqual(drawn);
  await web.evaluate((id) => {
    const key = "tuki.whiteboard." + id;
    localStorage.setItem(
      key,
      JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), updated: 1 }),
    );
  }, ids.map);
  await desktop.getByRole("button", { name: /^Project actions for / }).click();
  await desktop.getByRole("menuitem", { name: "Remove project" }).click();
  await desktop
    .getByRole("dialog", { name: "Remove project?" })
    .getByRole("button", { name: "Remove project" })
    .click();
  await expect(web.getByText("Trail map", { exact: true })).toHaveCount(0);
  expect(await sketch(web, ids.map)).toEqual(drawn);
  await web.reload();
  await expect(web.getByRole("navigation", { name: "Projects" })).toBeVisible();
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Projects", exact: true }).click();
  const settings = desktop.getByRole("region", { name: "Projects" });
  await settings.getByText("Removed projects").click();
  await settings.getByRole("button", { name: "Reopen" }).click();
  await openThread(web, "Trail map");
  await openBoard(web, true);
  expect(await sketch(web, ids.map)).toEqual(drawn);
  expect(await sketch(desktop, ids.map)).toBeNull();
});

test("deleting a thread removes its sketch and leaves the neighbor's", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web]);
  for (const title of ["Trail map", "Trail guide"]) {
    await openThread(web, title);
    await openBoard(web);
    await draw(web);
    await button(web, "Close").click();
  }
  for (const id of Object.values(ids)) expect(await sketch(web, id)).toEqual(drawn);
  await deleteReviewedThread(desktop, ids.map);
  await expect.poll(() => sketch(web, ids.map)).toBeNull();
  expect(await sketch(web, ids.guide)).toEqual(drawn);
});

test("the editor loads on demand and a failed download can be retried", async ({
  page: web,
  workspace,
}) => {
  const requested: string[] = [];
  web.on("request", (request) => requested.push(new URL(request.url()).pathname));
  await workspace.open(peer);
  const editor = () => requested.filter((path) => /\/Editor-[^/]+\.js$/.test(path));
  expect(requested.length).toBeGreaterThan(0);
  expect(editor()).toEqual([]);
  await web.route(/\/Editor-[^/]+\.js/, (route) => route.abort());
  await button(web, "Attach").click();
  await web.getByRole("menuitem", { name: "Whiteboard", exact: true }).click();
  await expect(board(web).getByRole("alert")).toContainText("Could not open the whiteboard");
  await web.unroute(/\/Editor-[^/]+\.js/);
  await button(web, "Try again").click();
  await expect(board(web).locator("canvas.interactive")).toBeVisible();
});

const hidden = ["Shift+?", "Control+Shift+E", "Control+Backspace", "Control+Delete", "Control+f"];
const editorPanels = (page: Page) =>
  page.locator(".excalidraw-modal-container, .excalidraw .sidebar, .excalidraw .Toast");

test("pasted pictures and tables stay out and shapes and text go in", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [web]);
  const shapes = () => sketch(web, ids.map);
  await openBoard(web);
  await draw(web);
  await expect.poll(shapes).toEqual(drawn);
  const refused = board(web).getByRole("alert");
  for (const data of [
    { file: "photo.png" },
    { text: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' },
    { text: "Route\tMiles\nBridge\t4\nHarbor\t7" },
  ]) {
    await paste(web, data);
    await expect(refused).toContainText("holds shapes and text");
    await expect(editorPanels(web)).toHaveCount(0);
    expect(await shapes()).toEqual(drawn);
    // Any change clears the notice before the next paste.
    await web.keyboard.press("ControlOrMeta+a");
    await web.keyboard.press("ArrowRight");
    await expect(refused).toHaveCount(0);
  }
  await web.keyboard.press("Escape");
  await paste(web, { text: "Bring rope" });
  await expect.poll(shapes).toEqual([...drawn, "Bring rope"]);

  const copied = await holdClipboard(web);
  await web.keyboard.press("ControlOrMeta+a");
  await web.keyboard.press("ControlOrMeta+c");
  await expect.poll(copied).toContain(label);
  await paste(web, { text: await copied() });
  await expect.poll(shapes).toHaveLength(8);
  await expect(refused).toHaveCount(0);
  // A copy from another editor can carry a link, a frame and a picture.
  const clipboard = JSON.parse(await copied());
  const [shape] = clipboard.elements;
  const other = (elements: object[], files = {}) =>
    paste(web, { text: JSON.stringify({ ...clipboard, elements, files }) });
  await other([
    { ...shape, link: "https://example.org", frameId: "frame", boundElements: null },
    { ...shape, id: "frame", type: "frame", name: null },
  ]);
  await expect(refused).toContainText("without links, frames");
  await expect.poll(shapes).toHaveLength(9);
  const stored = await web.evaluate(
    (id) => JSON.parse(localStorage.getItem("tuki.whiteboard." + id)!).elements,
    ids.map,
  );
  expect(stored.at(-1)).toMatchObject({ type: "rectangle", link: null, frameId: null });
  await other([shape], { photo: { id: "photo", mimeType: "image/png", dataURL: "data:," } });
  await expect(refused).toContainText("holds shapes and text");
  expect(await shapes()).toHaveLength(9);
  // F draws a frame in the editor's own shortcuts.
  await web.keyboard.press("Escape");
  await web.keyboard.press("f");
  await expect(button(web, "Select")).toHaveAttribute("aria-pressed", "true");

  // Leaving the page saves an edit that is still waiting for its pause.
  await web.keyboard.press("ControlOrMeta+a");
  await web.keyboard.press("Delete");
  await web.reload();
  await expect(web.locator(".center .crumb strong")).toHaveText("Trail map");
  expect(await shapes()).toBeNull();
});

test("keys pressed on the board never reach the workspace", async ({ page: web, workspace }) => {
  const desktop = await workspace.open(peer);
  await input(desktop).fill("approval");
  await input(desktop).press("Enter");
  for (const viewer of [desktop, web]) await expect(button(viewer, "Allow once")).toBeVisible();
  for (const viewer of [desktop, web]) {
    await openBoard(viewer);
    // In the workspace, these stop the agent and open the command palette.
    await viewer.keyboard.press("Escape");
    await viewer.keyboard.press("Control+k");
    // The editor answers these with its help, export, clear, library and command panels.
    for (const key of hidden) await viewer.keyboard.press(key);
    await expect(board(viewer)).toBeVisible();
    await expect(viewer.getByRole("dialog")).toHaveCount(1);
    await expect(editorPanels(viewer)).toHaveCount(0);
    await button(viewer, "Close").click();
  }
  await button(web, "Allow once").click();
  await expect(desktop.locator(".message.agent .prose")).toHaveText("Permission: once");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 720 } });

  test("Back keeps a private sketch open until storage recovers", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    await pairPhone(phone);

    await phone.setViewportSize({ width: 320, height: 720 });
    await openBoard(phone);
    const restore = await blockSketchWrites(phone);
    await rectangle(phone, 0.4, 0.5);
    await expect(board(phone).getByRole("alert")).toContainText("not saved");
    const depth = await phone.evaluate(() => history.state.tukiDepth);
    await phone.goBack();
    await expect(button(phone, "Discard private edits and close")).toBeInViewport();
    await expect.poll(() => phone.evaluate(() => history.state?.tukiDepth)).toBe(depth);
    await button(phone, "Keep editing").tap();
    await phone.goBack();
    await expect(button(phone, "Retry save")).toBeInViewport();
    await restore();
    await button(phone, "Retry save").tap();
    await expect(board(phone).getByRole("alert")).toHaveCount(0);
    await phone.goBack();
    await expect(board(phone)).toHaveCount(0);
    await openBoard(phone, true);
    await expect(attachButton(phone)).toBeEnabled();
  });

  test("disconnect protects private work until confirmed and retries only on request", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    const { desktop } = await pairPhone(phone);
    const held = Promise.withResolvers<void>();
    let requests = 0;
    try {
      await phone.route("**/pair", async (route) => {
        expect(route.request().method()).toBe("DELETE");
        switch (++requests) {
          case 1:
            return route.abort("failed");
          case 2:
            await held.promise;
            return route.abort();
          case 3:
            return route.fulfill({ status: 503 });
          default:
            return route.continue();
        }
      });
      await openBoard(phone);
      await draw(phone, "Garden plan");
      await button(phone, "Close").tap();
      const sketches = () =>
        phone.evaluate(() =>
          Object.keys(localStorage)
            .filter((key) => key.startsWith("tuki.whiteboard."))
            .map((key) => localStorage.getItem(key)),
        );
      await expect.poll(sketches).toEqual([expect.stringContaining("Garden plan")]);
      const saved = await sketches();
      await input(phone).fill("Map the garden");
      await expect(input(desktop)).toHaveValue("Map the garden");
      async function review() {
        await button(phone, "Thread options").tap();
        await button(phone, "Disconnect this device").tap();
        await expect(phone.getByText(/permanently deletes private sketches/)).toContainText(
          "unsent work saved only on this device",
        );
        await expect(phone.getByText(/Synced drafts/)).toBeVisible();
      }
      await review();
      await button(phone, "Cancel").tap();
      await expect(input(phone)).toHaveValue("Map the garden");
      expect(await sketches()).toEqual(saved);
      expect(requests).toBe(0);

      await review();
      await button(phone, "Disconnect").tap();
      const error = phone.getByRole("alert");
      await expect(error).toContainText("Check Phone access");
      await expect(error).not.toContainText("Failed to fetch");
      expect(await sketches()).toEqual(saved);
      const retry = button(phone, "Try again");
      await retry.tap();
      const pending = phone.getByRole("status").filter({ hasText: "Waiting for your computer" });
      await expect(pending).toBeVisible();
      await expect(button(phone, "Cancel")).toBeDisabled();
      await phone.goBack();
      await expect(pending).toBeVisible();
      // A notification can request the chat before the disconnect times out.
      await phone.evaluate(() => window.dispatchEvent(new Event("tuki-show-chat")));
      await expect(retry).toBeEnabled({ timeout: 20_000 });
      held.resolve();
      await expect(error).toContainText("couldn’t confirm");
      expect(requests).toBe(2);
      await retry.tap();
      await expect(error).toContainText("Check Phone access");
      expect(requests).toBe(3);
      expect(await sketches()).toEqual(saved);
      await button(phone, "Cancel").tap();
      await input(phone).fill("Still paired");
      await expect(input(desktop)).toHaveValue("Still paired");
      await review();
      await button(phone, "Disconnect").tap();
      await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
      await expect.poll(sketches).toEqual([]);
      await expect(input(desktop)).toHaveValue("Still paired");
      expect(requests).toBe(4);
    } finally {
      held.resolve();
    }
  });

  test("a lost disconnect reply still ends access on just that browser", async ({
    context,
    browser,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);
    const other = await browser.newPage({ ignoreHTTPSErrors: true });
    try {
      const { origin, pair } = await desktop.evaluate(() =>
        window.tuki.managePhones!({ action: "pair" }),
      );
      if (!origin || !pair) throw new Error("Missing pairing invitation");
      await other.goto(origin + "/#pair=" + pair);
      await other.getByLabel("Device name").fill("Greenhouse");
      await button(other, "Pair device").click();
      await expect(input(other)).toBeVisible();
      await openBoard(phone);
      await draw(phone);
      await button(phone, "Close").tap();
      const saved = () =>
        phone.evaluate(() =>
          Object.keys(localStorage).some((key) => key.startsWith("tuki.whiteboard.")),
        );
      await expect.poll(saved).toBe(true);
      let requests = 0;
      await phone.route("**/pair", async (route) => {
        requests++;
        const response = await route.fetch();
        expect(response.status()).toBe(204);
        await route.abort("failed");
      });
      await button(phone, "Thread options").tap();
      await button(phone, "Disconnect this device").tap();
      await button(phone, "Disconnect").tap();
      await expect(phone.getByText(/Access was revoked/)).toBeVisible();
      expect(await saved()).toBe(false);
      await phone.reload();
      await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
      expect(requests).toBe(1);
      await input(other).fill("Second browser");
      await expect(input(desktop)).toHaveValue("Second browser");
      const remaining = await desktop.evaluate(async () =>
        (await window.tuki.managePhones!({ action: "list" })).devices.map(({ name }) => name),
      );
      expect(remaining).toEqual(["Greenhouse"]);
    } finally {
      await other.close();
    }
  });

  test("a phone draws, attaches and forgets its own sketch", async ({ context, pairPhone }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await openBoard(phone);
    const close = (await button(phone, "Close").boundingBox())!;
    expect(close.height).toBeGreaterThanOrEqual(44);
    // Android's back button closes the board and leaves the thread open.
    const leftOpen = await phone.evaluate(() =>
      window.dispatchEvent(new Event("tuki-back", { cancelable: true })),
    );
    expect(leftOpen).toBe(false);
    await expect(board(phone)).toHaveCount(0);
    await expect(button(phone, "Attach")).toBeVisible();
    await openBoard(phone);
    await phone.goBack();
    await expect(board(phone)).toHaveCount(0);
    await expect(button(phone, "Attach")).toBeVisible();
    await openBoard(phone);
    await draw(phone);
    const saved = () =>
      phone.evaluate(
        () => Object.keys(localStorage).filter((key) => key.startsWith("tuki.whiteboard.")).length,
      );
    await expect.poll(saved).toBe(1);
    await attachButton(phone).tap();
    await expect(board(phone)).toHaveCount(0);
    await expect(picture(phone)).toBeVisible();
    await expect(picture(desktop)).toBeVisible();
    await button(phone, "Thread options").click();
    await button(phone, "Disconnect this device").click();
    // Either the socket revocation or the HTTP response can arrive first.
    await button(phone, "Disconnect").click();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect.poll(saved).toBe(0);
    await phone.reload();
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    expect(await saved()).toBe(0);
  });

  test("replacing an offline phone pairing starts with a blank sketch in the same browser", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await openBoard(phone);
    await draw(phone);
    await button(phone, "Close").click();
    await phone.reload();
    await openBoard(phone, true);
    await expect(attachButton(phone)).toBeEnabled();
    // Revoke while this tab cannot receive the old connection's close event.
    await phone.goto("about:blank");
    const { origin, pair } = await desktop.evaluate(async () => {
      const { devices } = await window.tuki.managePhones!({ action: "list" });
      await window.tuki.managePhones!({ action: "revoke", id: devices[0]!.id });
      return window.tuki.managePhones!({ action: "pair" });
    });
    if (!origin || !pair) throw new Error("Missing pairing invitation");
    await phone.goto(origin + "/#pair=" + pair);
    await expect(phone).toHaveURL(origin + "/");
    await button(phone, "Pair device").click();
    await openBoard(phone);
    await expect(attachButton(phone)).toBeDisabled();
  });

  test("revoking a phone clears the sketches on it", async ({ context, pairPhone }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await openBoard(phone);
    await draw(phone);
    const saved = () => phone.evaluate(() => JSON.stringify(localStorage));
    await expect.poll(saved).toContain("tuki.whiteboard.");
    await desktop.evaluate(async () => {
      const { devices } = await window.tuki.managePhones!({ action: "list" });
      await window.tuki.managePhones!({ action: "revoke", id: devices[0]!.id });
    });
    await expect(phone.getByRole("heading", { name: "Pair with your computer" })).toBeVisible();
    await expect.poll(saved).not.toContain("tuki.whiteboard.");
  });
});

test("Clear returns keyboard undo to the drawing", async ({ workspace }) => {
  const p = await workspace.open(peer);
  await openBoard(p);
  await draw(p);
  await button(p, "Clear").click();
  await expect(attachButton(p)).toBeDisabled();
  await p.keyboard.press("ControlOrMeta+z");
  await expect(attachButton(p)).toBeEnabled();
  await button(p, "Close").click();
  await openBoard(p, true);
  await expect(attachButton(p)).toBeEnabled();
});

test("moving an agent diagram in the editor keeps its label and arrow attached", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await addThreads(workspace, desktop, [desktop, web]);
  const message = input(desktop);
  await message.fill("Plan the trail");
  await message.press("Enter");
  await expect(desktop.getByText("Received: Plan the trail", { exact: true })).toBeVisible();
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  if (!(await tools.isChecked())) await tools.click();
  await expect(tools).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  const request = (action: import("@tuki/protocol").BoardAction) =>
    desktop.evaluate(([threadId, action]) => window.tuki.board!(threadId, action), [
      ids.map,
      action,
    ] as const);
  const initial = await request({ type: "publish", elements: [] });
  const edit = await request({ type: "agent", revision: initial.revision, access: "edit" });
  const box = {
    type: "rectangle",
    x: 110,
    y: 0.01,
    width: 180,
    height: 90,
    key: "start",
    label: "Collect recipes from friends",
    backgroundColor: "#bbffcc",
  };
  await expect(message).toHaveValue("");
  await message.fill(
    "tuki:" +
      JSON.stringify({
        name: "tuki_whiteboard",
        arguments: {
          action: "addMany",
          revision: edit.revision,
          shapes: [
            box,
            { ...box, type: "diamond", x: 410, key: "end" },
            { type: "arrow", from: "start", to: "end" },
            { ...box, type: "ellipse", x: 410, y: box.y + 270, key: "below" },
            { type: "arrow", from: "end", to: "below" },
          ],
        },
      }),
  );
  await message.press("Enter");
  await expect.poll(async () => (await request({ type: "read" })).elements?.length).toBe(8);
  // Attach before making an edit. Export used to draw a single line across the arrow.
  await openShared(desktop);
  await attachButton(desktop).click();
  const png = picture(desktop).locator("img");
  await expect(png).toBeVisible();
  const height = await png.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    return image.naturalHeight;
  });
  expect(height).toBeGreaterThan((270 + box.height + 2 * 24) * 2);
  await openShared(web);
  const bounds = (await board(web).locator("canvas.interactive").boundingBox())!;
  // The editor centers the 480 px drawing on open. Drag the first box by its fill.
  const x = bounds.x + bounds.width / 2 - 180;
  const y = bounds.y + bounds.height / 2 - 150;
  await web.mouse.move(x, y);
  await web.mouse.down();
  await web.mouse.move(x + 40, y, { steps: 8 });
  await web.mouse.up();
  await saveBoard(web);
  const [start, text, end, caption, below, description, arrow, down] = (
    await request({ type: "read" })
  ).elements as {
    x: number;
    y: number;
    width: number;
    height: number;
    text?: string;
    originalText?: string;
    id: string;
    containerId?: string;
    startBinding?: { elementId: string };
    endBinding?: { elementId: string };
    points?: number[][];
  }[];
  expect(start!.x).toBeGreaterThan(140);
  for (const [shape, label] of [
    [start!, text!],
    [end!, caption!],
    [below!, description!],
  ] as const) {
    expect(label.containerId).toBe(shape.id);
    expect(label.originalText).toBe(box.label);
    expect(label.text).toContain("\n");
    expect(label.text!.replace(/\s+/g, " ")).toBe(box.label);
    expect(label.x + label.width / 2).toBeCloseTo(shape.x + shape.width / 2, 0);
    expect(label.y + label.height / 2).toBeCloseTo(shape.y + shape.height / 2, 0);
    const scale = shape === end ? 0.5 : shape === below ? Math.SQRT1_2 : 1;
    expect(label.height).toBeLessThanOrEqual(shape.height * scale);
    expect(label.width).toBeLessThanOrEqual(shape.width * scale);
  }
  expect(text!.x).toBeGreaterThan(145);
  expect(arrow!.startBinding?.elementId).toBe(start!.id);
  expect(arrow!.x).toBeGreaterThan(280);
  expect(arrow!.y + arrow!.points![1]![1]!).toBeCloseTo(end!.y + end!.height / 2, 0);
  expect(down!.startBinding?.elementId).toBe(end!.id);
  expect(down!.endBinding?.elementId).toBe(below!.id);
  expect(down!.y).toBeCloseTo(end!.y + end!.height + 4);
  expect(down!.y + down!.points![1]![1]!).toBeCloseTo(below!.y - 4);
});
