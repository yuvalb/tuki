import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { peer } from "@tuki/testing/paths";
import { join } from "node:path";
import { test } from "../fixtures/phone-browser.ts";

const mac = process.platform === "darwin";
const modified = mac ? "⌘Enter" : "Ctrl+Enter";
const shifted = mac ? "⇧⌘Enter" : "Ctrl+Shift+Enter";
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("Send now preserves neighbors, shortcuts invert the default and Clear reviews changes", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("steering.ts");
  const box = message(desktop);
  await box.fill("Review the release notes");
  await box.press("Enter");
  await expect(desktop.getByText("Review in progress", { exact: true })).toBeVisible();
  for (const text of ["Check the examples", "Use the new title", "Verify the links"]) {
    await expect(box).toHaveValue("");
    await box.fill(text);
    await box.press("Enter");
  }
  await expect(box).toHaveValue("");
  await web.setViewportSize({ width: 390, height: 780 });
  const rows = web.locator(".queue-summary");
  await expect(rows).toHaveCount(3);
  await expect(button(web, "Send now, 2")).toBeInViewport();
  await web
    .locator(".composer-area")
    .last()
    .screenshot({ path: test.info().outputPath("queue-phone.png") });
  await desktop
    .locator(".composer-area")
    .last()
    .screenshot({ path: test.info().outputPath("queue-desktop.png") });
  await web.setViewportSize({ width: 1280, height: 800 });
  const area = web.locator(".composer-area").last();
  await area.evaluate((el) => (el.style.width = "340px"));
  expect(await area.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await area.screenshot({ path: test.info().outputPath("queue-split.png") });
  await area.evaluate((el) => el.style.removeProperty("width"));
  await web.setViewportSize({ width: 390, height: 780 });
  await button(web, "Send now, 2").click();
  await expect(rows).toHaveText(["Check the examples", "Verify the links"]);
  await expect(desktop.locator(".notice").filter({ hasText: "Use the new title" })).toHaveCount(1);
  await box.fill("Prefer short examples");
  await box.press("ControlOrMeta+Enter");
  await expect(box).toHaveValue("");
  await expect(rows).toHaveCount(2);
  await button(desktop, "Settings").click();
  await desktop.getByRole("searchbox", { name: "Search settings" }).fill("steer");
  await desktop.getByRole("button", { name: /While the agent works/ }).click();
  const field = desktop.locator('[data-setting="delivery"]');
  await expect(field).toBeFocused();
  const delivery = desktop.getByRole("group", { name: "While the agent works" });
  await expect(delivery.getByRole("button", { name: "Queue" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const steer = delivery.getByRole("button", { name: "Steer" });
  const shortcuts = button(desktop, "About delivery shortcuts");
  await expect(shortcuts).toHaveAccessibleDescription(
    `Press Enter to queue. Use ${modified} or the button to steer when available.`,
  );
  await steer.click();
  await expect(steer).toHaveAttribute("aria-pressed", "true");
  await expect(shortcuts).toHaveAccessibleDescription(
    `Press Enter or use the button to steer when available. Press ${modified} to queue instead.`,
  );
  await field.screenshot({
    path: test.info().outputPath("queue-settings.png"),
  });
  await button(desktop, "Close settings").click();
  await box.fill("Follow the guide");
  await expect(button(desktop, "Steer")).toHaveAttribute(
    "data-tooltip",
    `Steer · Enter — Guide the current turn.\nQueue · ${modified} — Send after this turn.\nStop · Esc`,
  );
  await box.press("Enter");
  await expect(box).toHaveValue("");
  await expect(rows).toHaveCount(2);
  await button(web, "Clear queue").click();
  await box.fill("Review the footer");
  await box.press("ControlOrMeta+Enter");
  await expect(box).toHaveValue("");
  const dialog = web.getByRole("dialog", { name: "Clear queue?" });
  await expect(dialog).toContainText("The queue changed");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(rows).toHaveText(["Check the examples", "Verify the links", "Review the footer"]);
  await button(web, "Clear queue").click();
  await button(web, "Remove 3 messages").click();
  await expect(desktop.locator(".queue-summary")).toHaveCount(0);
  await expect(button(desktop, "Stop")).toBeVisible();
  await web.keyboard.press("ControlOrMeta+Comma");
  await button(web, "Chat & dictation").click();
  const shared = web.locator('[data-setting="delivery"]');
  await expect(shared.getByRole("button", { name: "Steer" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(await shared.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  expect(
    log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .map((r) => [r.method, r.params.prompt[0].text]),
  ).toEqual([
    ["session/prompt", "Review the release notes"],
    ["_session/steering", "Use the new title"],
    ["_session/steering", "Prefer short examples"],
    ["_session/steering", "Follow the guide"],
  ]);
});

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 390, height: 780 } });

  test("phone shortcuts keep modified Enter for the default and add Shift to steer", async ({
    workspace,
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone, { script: "steering.ts" });

    const box = message(phone);
    await expect(box).toHaveAttribute("enterkeyhint", "enter");
    await box.fill("Review the guide");
    await box.press("ControlOrMeta+Enter");
    await expect(phone.getByText("Review in progress", { exact: true })).toBeVisible();
    await expect(box).toHaveValue("");
    const stop = await button(phone, "Stop").boundingBox();
    await box.fill("Wait for the review");
    expect(await button(phone, "Steer").boundingBox()).toEqual(stop);
    await box.press("ControlOrMeta+Enter");
    const queue = desktop.locator(".queue-summary");
    await expect(queue).toHaveText(["Wait for the review"]);
    await expect(box).toHaveValue("");
    await box.fill("Start with the title");
    await expect(button(phone, "Steer")).toHaveAttribute("data-tooltip", /Attach → Stop$/);
    await box.press("ControlOrMeta+Shift+Enter");
    await expect(box).toHaveValue("");
    await expect(
      desktop.locator(".notice").filter({ hasText: "Start with the title" }),
    ).toHaveCount(1);
    await expect(queue).toHaveText(["Wait for the review"]);
    const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
    expect(
      log
        .trim()
        .split("\n")
        .map((line) => {
          const entry = JSON.parse(line);
          return [entry.method, entry.params.prompt[0].text];
        }),
    ).toEqual([
      ["session/prompt", "Review the guide"],
      ["_session/steering", "Start with the title"],
    ]);
    await box.fill("Check the appendix");
    await button(phone, "Attach").tap();
    await phone.getByRole("menuitem", { name: "Queue message" }).tap();
    await expect(queue).toHaveText(["Wait for the review", "Check the appendix"]);
    await expect(box).toHaveValue("");
    await box.fill("Keep for tomorrow");
    await button(phone, "Attach").tap();
    await phone.getByRole("menuitem", { name: "Stop" }).tap();
    await expect(button(desktop, "Resume queue")).toBeVisible();
    await expect(message(desktop)).toHaveValue("Keep for tomorrow");
  });
});

test.describe("paired chat with a mouse", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: false });

  test("Stop hints point to the menu even when Enter sends", async ({ context, pairPhone }) => {
    const viewer = await context.newPage();
    const { desktop } = await pairPhone(viewer, { script: "steering.ts" });

    await message(desktop).fill("Check the examples");
    await message(desktop).press("Enter");
    await expect(viewer.getByText("Review in progress", { exact: true })).toBeVisible();
    await expect(button(viewer, "Stop")).toHaveAttribute("title", "Stop");
    const stop = await button(viewer, "Stop").boundingBox();
    await message(viewer).fill("Check the title first");
    expect(await button(viewer, "Steer").boundingBox()).toEqual(stop);
    await expect(button(viewer, "Steer")).toHaveAttribute(
      "data-tooltip",
      /Queue · Enter.*\nAttach → Stop$/,
    );
    await button(viewer, "Attach").click();
    await viewer.getByRole("menuitem", { name: "Stop" }).click();
    await expect(button(desktop, "Send message")).toBeEnabled();
    await expect(message(desktop)).toHaveValue("Check the title first");
  });
});

test("losing the Send now reply reconciles a single injection after reconnect", async ({
  workspace,
  page,
}) => {
  let attempts = 0;
  let dropped = false;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    let waiting: number | undefined;
    socket.onMessage((frame) => {
      const { command, id } = JSON.parse(String(frame));
      if (command?.action?.type === "steerQueued") {
        waiting = id;
        attempts++;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (waiting === undefined) return socket.send(frame);
      if (JSON.parse(String(frame)).id === waiting) {
        dropped = true;
        void server.close({ code: 4001 });
        void socket.close({ code: 4001 });
      }
    });
  });
  const desktop = await workspace.open("steering.ts");
  await message(desktop).fill("Start review");
  await button(desktop, "Send message").click();
  await expect(page.getByText("Review in progress", { exact: true })).toBeVisible();
  for (const text of ["First", "Middle", "Last"]) {
    await expect(message(desktop)).toHaveValue("");
    await message(desktop).fill(text);
    await message(desktop).press("Enter");
  }
  await expect(page.locator(".queue-summary")).toHaveCount(3);
  await button(page, "Send now, 2").click();
  await expect.poll(() => dropped).toBe(true);
  for (const viewer of [desktop, page]) {
    await expect(viewer.locator(".queue-summary")).toHaveText(["First", "Last"]);
    await expect(
      viewer.locator(".notice").filter({ hasText: "Direction accepted Middle" }),
    ).toHaveCount(1);
  }
  expect(attempts).toBe(1);
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  expect(
    log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).method),
  ).toEqual(["session/prompt", "_session/steering"]);
});

test("steering the current draft preserves neighbors and holds a refused direction", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open("steering.ts");
  await message(desktop).fill("Review tests");
  await button(desktop, "Send message").click();
  await expect(web.getByText("Review in progress", { exact: true })).toBeVisible();
  await expect(message(desktop)).toHaveValue("");
  await message(desktop).fill("Follow up later");
  await message(desktop).press("Enter");
  await expect(message(desktop)).toHaveValue("");

  await web.setViewportSize({ width: 390, height: 780 });
  for (const [page, other, direction] of [
    [desktop, web, "Task from thread A takes priority"],
    [web, desktop, "Task from a linked computer"],
    [desktop, web, "Stopped"],
  ] as const) {
    await message(page).fill(direction);
    await expect(button(page, "Stop")).toHaveCount(0);
    await button(page, "Steer").click();
    await expect(other.locator(".notice").filter({ hasText: direction })).toHaveText(
      "Direction accepted " + direction,
    );
    await expect(
      other.locator(".message.agent").filter({ hasText: "Review now covers " + direction }),
    ).toBeVisible();
    await expect(message(other)).toHaveValue("");
    await expect(message(page)).toHaveValue("");
    await expect(other.getByText("Follow up later", { exact: true })).toBeVisible();
  }
  await message(web).fill("reject");
  await button(web, "Steer").click();
  await expect(web.getByText(/The agent did not accept this direction/)).toBeVisible();
  await expect(desktop.locator(".queue-summary")).toHaveText(["Follow up later", "reject"]);
  await expect(message(desktop)).toHaveValue("");
  await button(desktop, "Stop").click();
  await expect(button(web, "Steer")).toHaveCount(0);
  await expect(button(web, "Resume queue")).toBeVisible();
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  const calls = log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(calls.map((call) => call.method)).toEqual([
    "session/prompt",
    "_session/steering",
    "_session/steering",
    "_session/steering",
    "_session/steering",
    "session/cancel",
  ]);
  expect(calls.slice(1, 5).map((call) => call.params.prompt[0].text)).toEqual([
    "Task from thread A takes priority",
    "Task from a linked computer",
    "Stopped",
    "reject",
  ]);
});

test("the running action follows the draft and the configured shortcuts", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("steering.ts");
  const box = message(page);
  await box.fill("Review the guide");
  await box.press("Enter");
  await expect(page.getByText("Review in progress", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");
  const stop = button(page, "Stop");
  await expect(stop).toBeVisible();
  const position = await stop.boundingBox();
  const steer = button(page, "Steer");
  await box.fill("  \n ");
  await expect(stop).toBeVisible();
  await expect(steer).toHaveCount(0);
  await box.fill("Check the examples");
  await expect(steer).toBeEnabled();
  expect(await steer.boundingBox()).toEqual(position);
  await expect(stop).toHaveCount(0);
  await expect(button(page, "Queue message")).toHaveCount(0);
  await steer.hover();
  const hint = page.getByRole("tooltip");
  await expect(hint).toContainText(`Steer · ${modified} — Guide the current turn.`);
  await expect(hint).toContainText("Queue · Enter — Send after this turn.");
  await expect(hint).toContainText("Stop · Esc");
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(steer).toBeEnabled();
  await box.fill("");
  await expect(stop).toBeVisible();
  await expect(steer).toHaveCount(0);
  await button(desktop, "Settings").click();
  await button(desktop, "Chat & dictation").click();
  await desktop
    .getByRole("group", { name: "Send message" })
    .getByRole("button", { name: mac ? "⌘Enter" : "Ctrl + Enter" })
    .click();
  await expect(button(desktop, "About delivery shortcuts")).toHaveAccessibleDescription(
    `Press ${modified} to queue. Use ${shifted} or the button to steer when available.`,
  );
  await button(desktop, "Close settings").click();
  await box.fill("Check the examples");
  await expect(steer).toHaveAttribute(
    "data-tooltip",
    `Steer · ${shifted} — Guide the current turn.\nQueue · ${modified} — Send after this turn.\nStop · Esc`,
  );
  await box.press("ControlOrMeta+Shift+Enter");
  await expect(desktop.locator(".notice").filter({ hasText: "Check the examples" })).toHaveCount(1);
  await expect(box).toHaveValue("");
  await box.fill("Keep the draft");
  await box.press("Escape");
  await expect(button(page, "Send message")).toBeEnabled();
  await expect(box).toHaveValue("Keep the draft");
  await expect(message(desktop)).toHaveValue("Keep the draft");
});

test("a late steer never starts a new turn or overwrites a newer draft", async ({
  workspace,
  page,
}) => {
  let release: (() => void) | undefined;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (JSON.parse(String(frame)).command?.action?.steerTurn) release = () => server.send(frame);
      else server.send(frame);
    });
  });
  const desktop = await workspace.open("steering.ts");
  const box = message(page);
  await box.fill("Check tests");
  await box.press("Enter");
  await expect(page.getByText("Review in progress", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");
  await box.fill("Late correction");
  await button(page, "Steer").click();
  await expect.poll(() => !!release).toBe(true);
  await expect(message(desktop)).toHaveValue("Late correction");
  await message(desktop).press("Escape");
  await expect(button(desktop, "Send message")).toBeEnabled();
  await box.fill("A newer edit");
  release!();
  await expect(button(page, "Send message")).toBeEnabled();
  await expect(message(desktop)).toHaveValue("A newer edit");
  await expect(box).toHaveValue("A newer edit");
  await expect(page.locator(".queue-summary")).toHaveCount(0);
  const log = await readFile(join(workspace.dir, "steering.jsonl"), "utf8");
  expect(
    log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).method),
  ).toEqual(["session/prompt", "session/cancel"]);
});

test("side chat steering, queuing and stopping stay in the side chat", async ({ workspace }) => {
  const page = await workspace.open("steering.ts");
  await message(page).fill("Main draft");
  await button(page, "Side chats").click();
  await page.getByRole("menuitem", { name: /New side chat/ }).click();
  const box = page.getByRole("textbox", { name: "Side message" });
  const area = page.locator(".composer-area").filter({ has: box });
  await box.fill("Review the side notes");
  await box.press("Enter");
  await expect(page.getByText("Review in progress", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");
  await box.fill("Focus on tests");
  await area.getByRole("button", { name: "Steer", exact: true }).click();
  await expect(page.locator(".notice").filter({ hasText: "Focus on tests" })).toHaveCount(1);
  await expect(box).toHaveValue("");
  await box.fill("Follow up");
  await box.press("Enter");
  await expect(area.locator(".queue-summary")).toHaveText(["Follow up"]);
  await expect(box).toHaveValue("");
  await box.fill("Side draft");
  await box.press("Escape");
  await expect(area.getByRole("button", { name: "Resume queue" })).toBeVisible();
  await expect(box).toHaveValue("Side draft");
  await expect(message(page)).toHaveValue("Main draft");
});

test("an agent without steering only offers Queue", async ({ workspace, page }) => {
  const desktop = await workspace.open(peer);
  const box = message(page);
  await box.fill("hold command");
  await box.press("Enter");
  await expect(button(page, "Stop")).toBeVisible();
  await expect(box).toHaveValue("");
  await box.fill("Another question");
  await expect(button(page, "Steer")).toHaveCount(0);
  const queue = button(page, "Queue message");
  await expect(queue).toHaveAttribute("data-tooltip", /Steering is unavailable/);
  await box.press("ControlOrMeta+Enter");
  await expect(page.getByText(/can't steer the current turn/)).toBeVisible();
  await expect(box).toHaveValue("Another question");
  await expect(page.locator(".queue-summary")).toHaveCount(0);
  await queue.click();
  await expect(desktop.locator(".queue-summary")).toHaveText(["Another question"]);
  await expect(box).toHaveValue("");
  await box.press("Escape");
  await expect(button(desktop, "Resume queue")).toBeVisible();
});
test("a file cannot steer a supported turn", async ({ workspace, page }) => {
  const desktop = await workspace.open("steering.ts");
  const box = message(page);
  await box.fill("Review examples");
  await box.press("Enter");
  await expect(page.getByText("Review in progress", { exact: true })).toBeVisible();
  await expect(box).toHaveValue("");
  await box.fill("Include notes");
  await expect(button(page, "Steer")).toBeEnabled();
  await page.locator('.composer-area input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Review notes"),
  });
  const queue = button(page, "Queue message");
  await expect(queue).toHaveAttribute("data-tooltip", /Attachments can’t steer/);
  await expect(button(page, "Steer")).toHaveCount(0);
  await box.fill("");
  await expect(queue).toBeEnabled();
  await queue.click();
  await expect(desktop.locator(".queue-summary")).toContainText("notes.txt");
  await expect(box).toHaveValue("");
  await button(page, "Stop").click();
  await expect(button(desktop, "Resume queue")).toBeVisible();
});
