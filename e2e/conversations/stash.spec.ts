import { expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 640 } });
const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const prefix =
  "Compare the garden plans and mark the differences for the morning shift. Select Gate ";
const a = prefix + "A.";
const b = prefix + "B.";

async function openStash(page: Page, count: number) {
  await button(page, "Attach").click();
  await page
    .getByRole("menuitem", { name: count ? `Stash, ${count} saved` : "Stash", exact: true })
    .click();
}

// Deliver patches immediately, even when the command reply is still in flight.
async function delayReply(page: Page) {
  let action: string | undefined;
  let held = Promise.withResolvers<() => void>();
  await page.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let pending: number | undefined;
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (action && command?.action?.type === action) {
        pending = id;
        action = undefined;
      }
      server.send(frame);
    });
    server.onMessage((frame) => {
      const { id } = JSON.parse(String(frame));
      if (pending !== undefined && id === pending) {
        pending = undefined;
        held.resolve(() => socket.send(frame));
      } else socket.send(frame);
    });
  });
  return (type: string) => {
    action = type;
    held = Promise.withResolvers<() => void>();
    return held.promise;
  };
}

const garden = "Read the garden notes";
const trail = "Inspect another trail";
const longPrompt = "North entrance\n" + "Map of lane ".repeat(450) + "\nSouth entrance";

async function checkLongPrompt(viewer: Page) {
  const trash = button(viewer, "Delete stashed prompt 1");
  await trash.press("Enter");
  const cancel = button(viewer, "Cancel");
  await expect(cancel).toBeFocused();
  const panel = viewer.getByRole("region", { name: "Stash" });
  await expect(panel.locator("pre")).toHaveJSProperty("textContent", longPrompt);
  await expect(cancel).toBeInViewport({ ratio: 1 });
  // Leave room for the focus outline below the button.
  await expect
    .poll(() =>
      cancel.evaluate(
        (button) =>
          button.closest(".prompt-panel")!.getBoundingClientRect().bottom -
          button.getBoundingClientRect().bottom,
      ),
    )
    .toBeGreaterThanOrEqual(4);
  await viewer.keyboard.press("Shift+Tab");
  await expect(button(viewer, "Delete")).toBeFocused();
  await viewer.keyboard.press("Escape");
  await expect(trash).toBeFocused();
  await expect(trash).toBeInViewport({ ratio: 1 });
}

async function save(page: Page, other: Page, text: string) {
  await prompt(page).fill(text);
  await expect(prompt(other)).toHaveValue(text);
  await button(page, "Stash text").click();
  await expect(prompt(other)).toHaveValue("");
  await expect(prompt(page)).toHaveValue("");
}

test.describe("keyboard", () => {
  test.use({ hasTouch: false, viewport: { width: 1440, height: 920 } });

  test("a late delete cannot turn a preview into a send", async ({ workspace, page }) => {
    const hold = await delayReply(page);
    const log = join(workspace.dir, "requests");
    await writeFile(log, "");
    const desktop = await workspace.open("prompt.ts", { TUKI_TEST_RECEIPTS: log });
    const sent = async () =>
      (await readFile(log, "utf8"))
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line).prompt[0].text);
    await prompt(page).fill("Start the walk");
    await page.keyboard.press("Enter");
    await expect(prompt(page)).toHaveValue("");
    await expect.poll(sent).toEqual(["Start the walk"]);
    await openStash(page, 0);
    await save(page, desktop, garden);
    await save(page, desktop, trail);
    await prompt(page).fill("Draft C");
    await expect(prompt(desktop)).toHaveValue("Draft C");
    const reply = hold("deleteStashedPrompt");
    await button(page, "Delete stashed prompt 1").press("Enter");
    await expect(button(page, "Cancel")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(button(page, "Delete")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "Cancel")).toHaveCount(0);
    const survivor = button(page, garden);
    await expect(survivor).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(survivor).toBeFocused();
    (await reply)();
    await expect(button(page, "Add to draft, prompt 1")).toBeEnabled();
    await expect(survivor).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, "Hide prompt")).toBeFocused();
    await expect(prompt(desktop)).toHaveValue("Draft C");
    expect(await sent()).toEqual(["Start the walk"]);
    await prompt(page).press("Enter");
    await expect.poll(sent).toEqual(["Start the walk", "Draft C"]);
  });

  test("adding and stashing text respect newer previews, panel closure and thread changes", async ({
    workspace,
    page,
  }) => {
    const hold = await delayReply(page);
    const desktop = await workspace.open("agent.ts");
    await openStash(page, 0);
    await save(page, desktop, garden);
    await save(page, desktop, trail);
    const add = button(page, "Add to draft, prompt 1");
    const preview = button(page, "Hide prompt");
    const restore = hold("restoreStashedPrompt");
    await add.press("Enter");
    await expect(prompt(desktop)).toHaveValue(trail);
    await button(page, garden).press("Enter");
    (await restore)();
    await expect(add).toBeEnabled();
    await expect(preview).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(page, garden)).toBeFocused();
    const stash = hold("stashPrompt");
    await button(page, "Stash text").press("Enter");
    await expect(prompt(desktop)).toHaveValue("");
    await expect(prompt(page)).toHaveValue("");
    await page.keyboard.press("Tab");
    await expect(page.locator(".stash-toggle").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(button(page, "Close prompt panel")).toBeFocused();
    await button(page, garden).press("Enter");
    (await stash)();
    await expect(add).toBeEnabled();
    await expect(preview).toBeFocused();
    await expect(page.locator(".message.user")).toHaveCount(0);

    const close = hold("restoreStashedPrompt");
    await add.press("Enter");
    await expect(prompt(desktop)).toHaveValue(trail);
    await button(page, "Close prompt panel").click();
    await openStash(page, 3);
    await button(page, garden).press("Enter");
    (await close)();
    await page.evaluate(() => window.tuki.projects());
    await expect(preview).toBeFocused();
    const change = hold("stashPrompt");
    await button(page, "Stash text").press("Enter");
    await expect(prompt(desktop)).toHaveValue("");
    await button(page, "New thread in No Project").click();
    await expect(preview).toHaveCount(0);
    await openStash(page, 0);
    const dismiss = button(page, "Close prompt panel");
    await dismiss.focus();
    (await change)();
    await page.evaluate(() => window.tuki.projects());
    await expect(dismiss).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dismiss).toHaveCount(0);
  });

  test("long delete confirmations keep Cancel visible", async ({ workspace, page }) => {
    const desktop = await workspace.open("agent.ts");
    await openStash(page, 0);
    await save(page, desktop, garden);
    await save(page, desktop, longPrompt);
    await openStash(desktop, 2);
    await checkLongPrompt(page);
    await checkLongPrompt(desktop);
  });
});

test("paired phone shows the focused action for long prompts", async ({ page, pairPhone }) => {
  const { desktop } = await pairPhone(page);

  await openStash(page, 0);
  await save(page, desktop, garden);
  await save(page, desktop, longPrompt);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    await checkLongPrompt(page);
  }
  await button(page, "Delete stashed prompt 1").press("Enter");
  const cancel = button(page, "Cancel");
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(cancel).toBeFocused();
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(button(page, "Delete stashed prompt 1")).toBeFocused();
});

test("review stashed prompts across viewers without editing the draft", async ({
  page,
  pairPhone,
}) => {
  const { desktop } = await pairPhone(page);

  await openStash(page, 0);
  const panel = page.getByRole("region", { name: "Stash" });
  for (const text of [a, b]) {
    await prompt(page).fill(text);
    await expect(prompt(desktop)).toHaveValue(text);
    await button(page, "Stash text").tap();
    await expect(prompt(desktop)).toHaveValue("");
    await expect(prompt(page)).toHaveValue("");
  }
  await prompt(desktop).fill("Keep this draft");
  await expect(prompt(page)).toHaveValue("Keep this draft");
  const preview = panel.getByRole("button", { name: /Gate B\.$/ });
  const full = panel.locator("pre");
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    if (width === 768) {
      await expect(page.getByRole("navigation", { name: "Threads" })).toBeInViewport();
      expect((await panel.boundingBox())!.width).toBeLessThan(500);
    }
    await preview.tap();
    await expect(full).toHaveText(b);
    await expect(full).toBeInViewport({ ratio: 1 });
    await expect(panel.getByRole("button", { expanded: true })).toHaveCount(1);
    await panel.getByRole("button", { expanded: true }).tap();
    await expect(full).toHaveCount(0);
  }
  await expect(page.locator(".message")).toHaveCount(0);
  await expect(prompt(desktop)).toHaveValue("Keep this draft");
  await expect(prompt(page)).toHaveValue("Keep this draft");
  const trash = button(page, "Delete stashed prompt 1");
  await expect(trash).toHaveAccessibleDescription(b);
  await trash.tap();
  await expect(full).toHaveText(b);
  await button(page, "Cancel").tap();
  await expect(full).toHaveCount(0);
  await expect(panel.locator(".stash-title")).toHaveText([b, a]);

  await openStash(desktop, 2);
  const saved = desktop.getByRole("region", { name: "Stash" });
  const first = saved.getByRole("button", { name: /Gate B\.$/ });
  await first.focus();
  await desktop.keyboard.press("Enter");
  await expect(saved.locator("pre")).toHaveText(b);
  await desktop.keyboard.press("Space");
  await expect(saved.locator("pre")).toHaveCount(0);

  await desktop.keyboard.press("Tab");
  await expect(button(desktop, "Add to draft, prompt 1")).toBeFocused();
  await desktop.keyboard.press("Tab");
  await desktop.keyboard.press("Enter");
  await expect(button(desktop, "Cancel")).toBeFocused();
  await desktop.keyboard.press("Enter");
  await expect(button(desktop, "Delete stashed prompt 1")).toBeFocused();

  await trash.tap();
  const rtl = "בדיקת התוכנית\n\n" + "א".repeat(200) + " סוף";
  await prompt(desktop).fill(rtl);
  await expect(prompt(page)).toHaveValue(rtl);
  await button(desktop, "Stash text").click();
  await expect(prompt(page)).toHaveValue("");
  await first.press("Enter");
  await expect(saved.locator("pre")).toHaveText(b);
  await expect(full).toHaveText(b);
  await expect(button(page, "Delete")).toHaveAccessibleDescription(b);
  await button(page, "Delete").tap();
  await expect(saved.locator("pre")).toHaveCount(0);
  await expect(saved.locator(".stash-title")).toHaveText([rtl, a]);
  await expect(saved.getByRole("button", { name: /Gate A\.$/ })).toBeFocused();
  await button(page, "Close prompt panel").tap();
  await openStash(page, 2);
  await expect(panel.locator(".stash-title")).toHaveText([rtl, a]);
  await page.setViewportSize({ width: 320, height: 640 });
  await panel.getByRole("button", { name: /סוף$/ }).tap();
  await expect(full).toHaveJSProperty("textContent", rtl);
  await expect(full).toHaveCSS("direction", "rtl");
  await expect(full).toHaveCSS("white-space", "pre-wrap");
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(prompt(desktop)).toHaveValue("");
  await expect(page.locator(".message")).toHaveCount(0);
  await button(page, "Delete stashed prompt 1").press("Enter");
  await expect(full).toHaveJSProperty("textContent", rtl);
  await expect(button(page, "Cancel")).toBeFocused();
  await expect(button(page, "Cancel")).toBeInViewport();
  await page.keyboard.press("Enter");
  const add = button(page, "Add to draft, prompt 2");
  await expect(add).toHaveAccessibleDescription(a);
  await add.tap();
  await expect(prompt(desktop)).toHaveValue(a);
  await expect(prompt(page)).toHaveValue(a);
  await expect(prompt(page)).toBeFocused();
  await button(desktop, "Delete stashed prompt 2").press("Enter");
  await button(page, "Delete stashed prompt 2").tap();
  await button(page, "Delete").tap();
  await expect(saved.getByRole("button", { name: /סוף$/ })).toBeFocused();
  await button(page, "Delete stashed prompt 1").tap();
  await button(page, "Delete").tap();
  await expect(button(desktop, "Close prompt panel")).toBeFocused();
  await expect(prompt(desktop)).toHaveValue(a);
});

test("stashing text keeps pasted images in reading order through submission", async ({
  workspace,
  page,
  context,
  pairPhone,
}) => {
  const log = join(workspace.dir, "prompts");
  await writeFile(log, "");
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  await page.setViewportSize({ width: 1100, height: 780 });
  const { desktop } = await pairPhone(phone, {
    script: "suggestions.ts",
    env: { TUKI_TEST_SUGGESTIONS: log },
  });

  const input = prompt(desktop);
  const viewers = [desktop, page, phone];
  const files = (viewer: Page) => viewer.locator(".attachments button bdi");
  const draft = "First: . Second: .";
  await openStash(phone, 0);
  await input.fill(draft);
  await expect(prompt(phone)).toHaveValue(draft);
  const paste = (color: string, at: number) =>
    input.evaluate(
      (node: HTMLTextAreaElement, { color, at }) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 18;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 18, 18);
        const data = canvas.toDataURL().split(",")[1]!;
        const clipboardData = new DataTransfer();
        clipboardData.items.add(
          new File([Uint8Array.fromBase64(data)], color + ".png", { type: "image/png" }),
        );
        node.focus();
        node.setSelectionRange(at, at);
        node.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
        return data;
      },
      { color, at },
    );
  const blue = await paste("Blue", 17);
  await expect(input).toHaveValue("First: . Second: [Blue.png ×].");
  const red = await paste("Red", 7);
  for (const viewer of viewers)
    await expect(prompt(viewer)).toHaveValue("First: [Red.png ×]. Second: [Blue.png ×].");
  await button(phone, "Stash text").tap();
  for (const viewer of viewers) {
    await expect(prompt(viewer)).toHaveValue("");
    await expect(files(viewer)).toHaveText(["Red.png", "Blue.png"]);
  }
  await phone.reload();
  await expect(files(phone)).toHaveText(["Red.png", "Blue.png"]);
  const text = "Describe the first image only.";
  await input.fill(text);
  await expect(prompt(phone)).toHaveValue(text);
  await openStash(phone, 1);
  await button(phone, "Add to draft, prompt 1").tap();
  const restored = text + "\n\n" + draft;
  for (const viewer of viewers) {
    await expect(prompt(viewer)).toHaveValue(restored);
    await expect(files(viewer)).toHaveText(["Red.png", "Blue.png"]);
  }
  expect(await readFile(log, "utf8")).toBe("");
  await input.press("Enter");
  await expect
    .poll(async () => {
      const contents = await readFile(log, "utf8");
      return contents.endsWith("\n") && JSON.parse(contents).prompt;
    })
    .toEqual([
      { type: "text", text: restored },
      { type: "image", mimeType: "image/png", data: red, uri: "tuki://attachment/0/Red.png" },
      { type: "image", mimeType: "image/png", data: blue, uri: "tuki://attachment/1/Blue.png" },
    ]);
  for (const viewer of viewers) await expect(files(viewer)).toHaveCount(0);
});
