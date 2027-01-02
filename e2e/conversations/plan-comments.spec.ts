import { expectStoredText } from "../fixtures/stored-file.ts";
import { expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const canLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
const prompts = async (dir: string) =>
  (await readFile(join(dir, "requests.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((r) => r.method === "session/prompt");

test("keyboard review keeps private notes until the chosen comment is removed", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  await message(desktop).fill("Plan review");
  await button(desktop, "Send message").click();
  const dialog = page.getByRole("dialog");
  const title = dialog.getByRole("heading", { name: "Review comments" });
  const review = button(page, "Review comments (1)");
  const add = async (text: string) => {
    const step = button(page, "Comment on step 1");
    await step.click();
    await dialog.getByLabel("Comment", { exact: true }).fill(text);
    await button(page, "Add comment").click();
    await expect(step).toBeFocused();
  };
  await add("Map the ferry.");
  await review.press("Enter");
  await expect(title).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("Map the ferry.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  expect(await canLeave(page)).toBe(false);
  await add("Map the bridge.");
  await button(page, "Review comments (2)").press("Enter");
  await expect(title).toBeFocused();
  await page.keyboard.press("Tab");
  const ferry = button(page, "Remove comment 1 on step 1");
  const bridge = button(page, "Remove comment 2 on step 1");
  await expect(ferry).toBeFocused();
  await expect(ferry).toHaveAccessibleDescription("Map the ferry.");
  await expect(bridge).toHaveAccessibleDescription("Map the bridge.");
  await page.keyboard.press("Enter");
  await expect(button(page, "Keep comment")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(ferry).toBeFocused();
  await bridge.press("Enter");
  await expect(button(page, "Keep comment")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bridge).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAccessibleDescription("Map the bridge.");
  await page.keyboard.press("Tab");
  await expect(button(page, "Remove comment")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(title).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByText("Map the ferry.")).toBeVisible();
  await expect(dialog.getByText("Map the bridge.")).toHaveCount(0);
  await button(page, "Back").press("Enter");
  await expect(review).toBeFocused();
  await expect(message(desktop)).toHaveValue("");
  expect(await canLeave(page)).toBe(false);
  const kept = "Plan step 1\n> Test routes\nMap the ferry.";
  const unsaved = button(page, "Unsaved edits");
  await unsaved.press("Enter");
  const copy = dialog.getByRole("textbox");
  await expect(copy).toHaveAccessibleName("Plan comments · Plan review");
  await expect(copy).toHaveValue(kept);
  await button(page, "Close").press("Enter");
  await expect(unsaved).toBeFocused();
  await review.press("Enter");
  await expect(title).toBeFocused();
  await dialog.getByRole("button", { name: "Add to draft", exact: true }).press("Enter");
  await expect(message(desktop)).toHaveValue(kept);
  await expect(message(page)).toBeFocused();
  expect(await canLeave(page)).toBe(true);
  expect(await prompts(workspace.dir)).toHaveLength(1);
});

test.describe("paired review", () => {
  test.use({ hasTouch: true, ignoreHTTPSErrors: true, viewport: { width: 320, height: 680 } });
  test("Back keeps the last note and removing it returns to the untouched draft", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await message(desktop).fill("publish checklist");
    await message(desktop).press("Enter");
    await expect(phone.getByText("Checklist saved")).toBeVisible();
    await message(desktop).fill("Keep this draft.");
    await expect(message(phone)).toHaveValue("Keep this draft.");
    const step = button(phone, "Comment on step 1");
    await step.tap();
    await phone
      .getByRole("dialog")
      .getByLabel("Comment", { exact: true })
      .fill("Check both builds.");
    await button(phone, "Add comment").tap();
    await expect(step).toBeFocused();
    await button(phone, "Review comments (1)").press("Enter");
    await expect(phone.getByRole("heading", { name: "Review comments" })).toBeFocused();
    await phone.keyboard.press("Enter");
    const remove = button(phone, "Remove comment 1 on step 1");
    await remove.tap();
    await expect(button(phone, "Keep comment")).toBeFocused();
    await phone.goBack();
    await expect(remove).toBeFocused();
    await remove.tap();
    await button(phone, "Remove comment").tap();
    await expect(message(phone)).toBeFocused();
    await expect(button(phone, "Review comments (1)")).toHaveCount(0);
    for (const viewer of [phone, desktop]) {
      await expect(message(viewer)).toHaveValue("Keep this draft.");
      await expect(viewer.locator(".message.user")).toHaveCount(1);
    }
  });
});

test("unsaved comments follow the thread through matching names and a rename during discard", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { desktop } = await pairPhone(phone, {
    script: "session-options.ts",
    env: { TUKI_TEST_PREVIEW: "v2-picker-plans" },
  });
  const pine = "Pine Bridge routes";
  const plan = "Plan review";
  const viewers = [desktop, phone];
  const row = (p: Page, title: string) =>
    p
      .getByRole("navigation", { name: p === phone ? "Threads" : "Projects" })
      .getByText(title, { exact: true });
  async function send() {
    await message(web).fill(plan);
    await button(web, "Send message").click();
    await expect(button(web, "Comment on step 2")).toBeVisible();
    await expect(message(web)).toHaveValue("");
  }
  async function rename(title: string) {
    await button(web, "Thread menu").click();
    await web.getByRole("menuitem", { name: "Rename thread", exact: true }).click();
    const field = web.getByLabel("Thread title", { exact: true });
    await field.fill(title);
    await field.press("Enter");
    await expect(web.locator(".center .crumb strong")).toHaveText(title);
  }
  const dialog = (p: Page) => p.getByRole("dialog", { name: "Unsaved edits" });
  const confirm = (p: Page) => p.getByRole("dialog", { name: "Discard changes?" });
  const note = "Plan step 2\n> Update map\nCheck the bus";

  await send();
  await rename(pine);
  for (const title of [pine, plan]) {
    if (title === plan) {
      await web
        .getByRole("button", { name: /^New thread in (?!No Project)/ })
        .first()
        .click();
      await expect(web.locator(".center .crumb strong")).toHaveText("New thread");
      await send();
    }
    for (const p of viewers) {
      if (p === phone) await button(p, "Threads").click();
      await row(p, title).click();
      await button(p, "Comment on step 2").click();
      await p.getByRole("dialog").getByLabel("Comment", { exact: true }).fill("Check the bus");
      await button(p, "Add comment").click();
      await expect(button(p, "Review comments (1)")).toBeVisible();
    }
  }
  await rename("Bridge");
  await row(web, pine).click();
  await rename(plan);
  await row(web, "Bridge").click();
  await rename(pine);
  await button(phone, "Threads").click();
  for (const p of viewers) {
    await expect(row(p, pine)).toBeVisible();
    await button(p, "Unsaved edits").click();
    const boxes = dialog(p).getByRole("textbox");
    await expect(boxes).toHaveCount(2);
    const discard = dialog(p).getByRole("button", {
      name: /Discard local copy.*Pine Bridge routes · Copy 2/,
    });
    await discard.click();
    await expect(confirm(p)).toContainText("Plan comments · Pine Bridge routes · Copy 2");
    await button(p, "Keep editing").click();
    await expect(boxes.first()).toHaveAccessibleName(/Plan comments · Plan review/);
    await expect(boxes.last()).toHaveAccessibleName(/Plan comments · Pine Bridge routes/);
    await expect(boxes.first()).toHaveValue(note);
    await expect(boxes.last()).toHaveValue(note);
    await discard.click();
    await expect(confirm(p)).toContainText(pine);
  }
  await rename(plan);
  for (const p of viewers) {
    await expect(confirm(p)).toHaveCount(0);
    const boxes = dialog(p).getByRole("textbox");
    await expect(boxes).toHaveCount(2);
    await button(p, "Close").click();
    await button(p, "Unsaved edits").click();
    for (const number of [1, 2]) {
      const name = "Plan comments · Plan review · Copy " + number;
      await expect(dialog(p).getByRole("textbox", { name, exact: true })).toHaveValue(note);
      await expect(button(p, "Discard local copy · Unsaved edits · " + name)).toBeEnabled();
    }
  }
  await rename("Bridge\u202e");
  const bridge = "Plan comments · Bridge · Copy 2";
  await expect(dialog(phone).getByRole("textbox", { name: bridge, exact: true })).toHaveValue(note);
  await button(phone, "Discard local copy · Unsaved edits · " + bridge).tap();
  await expect(confirm(phone)).toContainText(bridge);
  await rename("Bridge");
  await expect(confirm(phone)).toHaveCount(0);
  await phone.setViewportSize({ width: 320, height: 640 });
  const longTitle = "Bridge".repeat(20);
  await rename(longTitle);
  await dialog(phone)
    .getByRole("button", { name: /Discard local copy.*BridgeBridge/ })
    .tap();
  await expect(confirm(phone)).toContainText(longTitle);
  expect(await confirm(phone).evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await button(phone, "Keep editing").tap();
  await rename(pine);
  for (const p of viewers) {
    await dialog(p)
      .getByRole("button", { name: /Discard local copy.*Pine Bridge routes/ })
      .click();
    await expect(confirm(p)).toContainText("Pine Bridge routes · Copy 2");
    await button(p, "Discard changes").click();
    const kept = dialog(p).getByRole("textbox");
    await expect(kept).toHaveAccessibleName(/Plan comments · Plan review/);
    await expect(kept).toHaveValue(note);
    await button(p, "Close").click();
    if (p === phone) await button(p, "Back to chat").click();
    await expect(button(p, "Review comments (1)")).toHaveCount(0);
    if (p === phone) await button(p, "Threads").click();
    await row(p, plan).click();
    await button(p, "Review comments (1)").click();
    await expect(p.getByRole("dialog")).toContainText("Check the bus");
  }
});

test("plan feedback leaves a live approval and queue untouched in a narrow pane", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await message(desktop).fill("hold checklist");
  await message(desktop).press("Enter");
  await expect(button(page, "Allow once")).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 780 });
  await page.addStyleTag({ content: ".center .chat { width: 320px; }" });
  const step = button(page, "Comment on step 2");
  await expect(step).toBeInViewport({ ratio: 1 });
  await step.click();
  const comment = page.getByRole("dialog").getByLabel("Comment");
  await comment.fill("Wait for the report.");
  await comment.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true });
  await expect(comment).toBeVisible();
  await comment.dispatchEvent("keydown", { key: "Enter", metaKey: true, keyCode: 229 });
  await expect(comment).toBeVisible();
  expect(await canLeave(page)).toBe(false);
  await comment.press("Escape");
  await button(page, "Keep editing").click();
  await expect(comment).toHaveValue("Wait for the report.");
  await button(page, "Add comment").click();
  expect(await canLeave(page)).toBe(false);
  await button(page, "Review comments (1)").click();
  await button(page, "Add to draft").click();
  for (const viewer of [desktop, page]) {
    await expect(message(viewer)).toHaveValue("Plan step 2\n> Notify team\nWait for the report.");
    await expect(button(viewer, "Allow once")).toBeEnabled();
    await expect(viewer.getByRole("region", { name: "Queued messages" })).toHaveCount(0);
    await expect(viewer.locator(".message.user")).toHaveCount(1);
  }
  await button(desktop, "Deny").click();
  await expect(page.getByText("Permission: deny")).toBeVisible();
  expect(await canLeave(page)).toBe(true);
});

test("a lost plan feedback reply cannot replay a saved note after another viewer edits the draft", async ({
  workspace,
  page: web,
}) => {
  let attempts = 0;
  const typing = Promise.withResolvers<() => void>();
  const disconnect = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<string | undefined>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let edit: number | undefined;
    let drop: number | undefined;
    let visibleDraft: string | undefined;
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.action?.type === "setDraft" && !attempts) edit = id;
      if (command?.action?.type === "appendPlanComments" && ++attempts === 1) drop = id;
      server.send(frame);
    });
    server.onMessage((frame) => {
      const { id, view } = JSON.parse(String(frame));
      if (view?.threads?.[view.selected]) visibleDraft = view.threads[view.selected].draft;
      if (edit !== undefined && id === edit) typing.resolve(() => socket.send(frame));
      else if (drop !== undefined && id === drop) {
        saved.resolve(visibleDraft);
        void disconnect.promise.then(() => socket.close());
      } else socket.send(frame);
    });
  });
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  await message(desktop).fill("Plan review");
  await button(desktop, "Send message").click();
  await expect(button(web, "Comment on step 1")).toBeVisible();
  const note = "Plan step 1\n> Test routes\nInclude the park.";
  const before = (note + "\n\nList any detours.").padEnd(32000 - note.length - 2, ".");
  await message(web).fill(before);
  const acknowledge = await typing.promise;
  await expect(message(desktop)).toHaveValue(before);
  await button(web, "Comment on step 1").click();
  await web.getByRole("dialog").getByLabel("Comment", { exact: true }).fill("Include the park.");
  await button(web, "Add comment").click();
  expect(await canLeave(web)).toBe(false);
  await button(web, "Review comments (1)").click();
  await button(web, "Add to draft").click();
  await expect(button(web, "Adding…")).toBeDisabled();
  expect(attempts).toBe(0);
  acknowledge();
  expect(await saved.promise).toBe(before + "\n\n" + note);
  await expect(message(desktop)).toHaveValue(before + "\n\n" + note);
  await expect(web.locator("#prompt")).toHaveValue(before + "\n\n" + note);
  await expect(button(web, "Adding…")).toBeDisabled();
  await expect(web.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  disconnect.resolve();
  // Counting the already saved note again would block a safe retry at the limit.
  const edited =
    before.replace("park", "lake").slice(0, -40) + "\n\n" + note + " Check both exits.";
  await message(desktop).fill(edited);
  await expect(web.locator("#prompt")).toHaveValue(edited);
  await expect(web.getByRole("dialog").getByRole("alert")).toContainText("Check your draft");
  expect(await canLeave(web)).toBe(false);
  expect(attempts).toBe(1);
  await button(web, "Back").click();
  await button(web, "Unsaved edits").click();
  const recovery = web.getByRole("dialog", { name: "Unsaved edits" });
  await expect(
    recovery.getByRole("textbox", { name: "Plan comments · Plan review", exact: true }),
  ).toHaveValue(note);
  await recovery.getByRole("button", { name: "Close", exact: true }).click();
  await button(web, "Review comments (1)").click();
  await button(web, "Add to draft").click();
  await expect(web.getByRole("dialog")).toHaveCount(0);
  expect(await canLeave(web)).toBe(true);
  await expect(message(web)).toHaveValue(edited);
  await expect(message(desktop)).toHaveValue(edited);
  expect(attempts).toBe(2);
  await message(web).press("End");
  await message(web).pressSequentially(" Keep the map.");
  await expect(message(desktop)).toHaveValue(edited + " Keep the map.");
});

test("a reorder in flight requires review, but a progress update does not", async ({
  workspace,
  page: web,
}) => {
  let held = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (frame.includes("appendPlanComments")) held.resolve(() => server.send(frame));
      else server.send(frame);
    });
    server.onMessage((frame) => socket.send(frame));
  });
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  const send = async (text: string) => {
    await message(desktop).fill(text);
    await button(desktop, "Send message").click();
    await expect(message(desktop)).toHaveValue("");
  };
  const comment = async () => {
    await button(web, "Comment on step 2").click();
    await web.getByRole("dialog").getByLabel("Comment", { exact: true }).fill("Include paths.");
    await button(web, "Add comment").click();
    await button(web, "Review comments (1)").click();
    await button(web, "Add to draft").click();
    return held.promise;
  };
  await send("Plan review");
  const progress = await comment();
  await send("Finish step");
  await expect(web.locator(".plan li").first()).toHaveAttribute("data-status", "completed");
  progress();
  const note = "Plan step 2\n> Update map\nInclude paths.";
  await expect(message(desktop)).toHaveValue(note);
  await expect(web.getByRole("dialog")).toHaveCount(0);
  await message(desktop).fill("");
  await expect(message(web)).toHaveValue("");
  held = Promise.withResolvers<() => void>();
  const reordered = await comment();
  await send("Reorder plan");
  await expect(web.locator(".plan li bdi").last()).toHaveText("Update map");
  reordered();
  await expect(web.getByRole("dialog").getByRole("alert")).toContainText("plan changed");
  await expect(message(desktop)).toHaveValue("");
  await expect(button(web, "Add to draft")).toBeDisabled();
  await expect(web.getByRole("heading", { name: "Review comments" })).toBeFocused();
  await web.keyboard.press("Tab");
  await expect(button(web, "Remove comment 1 on step 2")).toBeFocused();
  await web.keyboard.press("Tab");
  await expect(web.getByRole("checkbox")).toBeFocused();
  await web.keyboard.press("Space");
  await expect(button(web, "Add to draft")).toBeEnabled();
  held = Promise.withResolvers<() => void>();
  await button(web, "Add to draft").click();
  (await held.promise)();
  await expect(message(desktop)).toHaveValue(note);
});

for (const version of ["v1", "v2"]) {
  test(
    version + " reviews quoted plan steps before explicitly sending feedback",
    async ({ workspace, page: web }) => {
      const held = Promise.withResolvers<() => void>();
      if (version === "v2") {
        await web.routeWebSocket("**/*", (socket) => {
          const server = socket.connectToServer();
          let intercepted = false;
          socket.onMessage((frame) => {
            if (!intercepted && frame.includes("appendPlanComments")) {
              intercepted = true;
              held.resolve(() => server.send(frame));
            } else server.send(frame);
          });
          server.onMessage((frame) => socket.send(frame));
        });
      }
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-picker-plans",
      });
      const [page, other] = version === "v1" ? [desktop, web] : [web, desktop];
      await web.setViewportSize({ width: 320, height: 680 });
      const send = async (text: string) => {
        await message(page).fill(text);
        await button(page, "Send message").click();
        await expect(message(page)).toHaveValue("");
      };
      const step = (n: number) => button(page, "Comment on step " + n);
      await expect(step(1)).toHaveCount(0);
      await send("Plan review");
      await expect(step(3)).toBeVisible();
      await step(1).press("Enter");
      await button(page, "Cancel").click();
      await expect(step(1)).toBeFocused();
      const comment = async (n: number, text: string) => {
        await step(n).click();
        await page.getByRole("dialog").getByLabel("Comment", { exact: true }).fill(text);
        await button(page, "Add comment").click();
      };
      await comment(1, "Include the park.");
      await comment(3, "Check the detour.");
      const review = button(page, "Review comments (2)");
      await expect(button(other, "Review comments (2)")).toHaveCount(0);
      await send("Finish step");
      await expect(page.locator(".plan li").first()).toHaveAttribute("data-status", "completed");
      await review.click();
      await expect(button(page, "Add to draft")).toBeEnabled();
      await button(page, "Back").click();
      await send("Reorder plan");
      await expect(page.locator(".plan li bdi").last()).toHaveText("Update map");
      await review.press("Enter");
      await expect(page.getByRole("heading", { name: "Review comments" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByText("Include the park.", { exact: true })).toBeVisible();
      await expect(button(page, "Add to draft")).toBeDisabled();
      await button(page, "Back").click();
      await send("Replace plan");
      await expect(page.getByText("Check the map")).toBeAttached();
      await expect(step(1)).toHaveCount(0);
      await message(page).fill("Current draft");
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "map.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Map"),
      });
      const file = (target: Page) => button(target, "Remove attachment, map.txt");
      await expect(file(other)).toBeVisible();
      await review.click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByText("Test routes", { exact: true })).toHaveCount(2);
      await expect(button(page, "Add to draft")).toBeDisabled();
      await dialog.getByRole("checkbox").check();
      if (page === web) {
        await button(page, "Add to draft").click();
        const release = await held.promise;
        await message(other).fill("Edited elsewhere");
        await expect(page.locator("#prompt")).toHaveValue("Edited elsewhere");
        release();
        await expect(dialog.getByRole("alert")).toContainText("Check your draft");
        await expect(dialog.getByText("Check the detour.")).toBeVisible();
        await expect(dialog.getByText("Include the park.")).toBeVisible();
        await expect(message(other)).toHaveValue("Edited elsewhere");
        expect(await canLeave(web)).toBe(false);
      }
      await button(page, "Add to draft").click();
      const draft =
        (page === web ? "Edited elsewhere" : "Current draft") +
        "\n\nPlan step 1\n> Test routes\nInclude the park.\n\nPlan step 3\n> Test routes\nCheck the detour.";
      for (const viewer of [page, other]) {
        await expect(message(viewer)).toHaveValue(draft);
        await expect(file(viewer)).toBeVisible();
      }
      expect(await prompts(workspace.dir)).toHaveLength(4);
      if (page === web) expect(await canLeave(web)).toBe(true);
      await button(page, "Send message").click();
      await expect.poll(async () => (await prompts(workspace.dir)).length).toBe(5);
      const blocks = (await prompts(workspace.dir)).at(-1).params.prompt;
      await expectStoredText(
        blocks.find((block: { text?: string }) => block.text?.startsWith("\nAttached file ")),
        "map.txt",
        "Map",
      );
      expect(blocks.map((b: { text?: string }) => b.text).join("")).toContain(
        "Plan step 3\n> Test routes\nCheck the detour.",
      );
      await expect(review).toHaveCount(0);
    },
  );
}

test("plan feedback keeps the entire paste and corrects the batch before sending", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  await message(desktop).fill("Plan review");
  await button(desktop, "Send message").click();
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox", { name: "Comment" });
  await button(page, "Comment on step 1").click();
  await field.fill("Include the park.");
  await button(page, "Add comment").click();
  const step = button(page, "Comment on step 2");
  await step.click();
  const paste = "東京駅で集合。".repeat(1550);
  await field.fill(paste);
  await field.press("Control+Enter");
  await expect(field).toHaveValue(paste);
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(/575 bytes/);
  await expect(button(page, "Add comment")).toBeDisabled();
  await expect(message(desktop)).toHaveValue("");
  const prefix = "Plan step 2\n> Update map\n";
  const fits = "a".repeat(32000 - prefix.length);
  await field.fill(fits + "b");
  await expect(dialog.getByRole("alert")).toContainText("1 byte");
  await field.fill(fits);
  await field.press("Control+Enter");
  await expect(step).toBeFocused();
  await button(page, "Review comments (2)").press("Enter");
  const title = dialog.getByRole("heading", { name: "Review comments" });
  await expect(title).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("32,000");
  await expect(button(page, "Add to draft")).toBeDisabled();
  const remove = button(page, "Remove comment 2 on step 2");
  const excerpt = "a".repeat(159) + "…";
  await expect(remove).toHaveAccessibleDescription(excerpt);
  await remove.press("Enter");
  await expect(button(page, "Keep comment")).toBeFocused();
  await expect(dialog).toHaveAccessibleDescription(excerpt);
  await expect(dialog.getByText(fits, { exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Tab");
  const edit = button(page, "Edit comment on step 2, comment 2 of 2");
  await expect(edit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(fits);
  await field.fill("Discard this edit.");
  await field.press("Escape");
  await button(page, "Discard changes").click();
  await expect(title).toBeFocused();
  await edit.press("Enter");
  await expect(field).toHaveValue(fits);
  await field.fill("Meet at noon.");
  await button(page, "Save comment").click();
  await expect(title).toBeFocused();
  await expect(dialog.getByText("Include the park.")).toBeVisible();
  await button(page, "Add to draft").click();
  const expected = "Plan step 1\n> Test routes\nInclude the park.\n\n" + prefix + "Meet at noon.";
  for (const viewer of [desktop, page]) await expect(message(viewer)).toHaveValue(expected);
  expect(await prompts(workspace.dir)).toHaveLength(1);
  await button(page, "Send message").click();
  await expect.poll(async () => (await prompts(workspace.dir)).length).toBe(2);
  expect((await prompts(workspace.dir))[1].params.prompt).toEqual([
    { type: "text", text: expected },
  ]);
});

test("Electron keeps the suffix and explains an oversized plan quote", async ({ workspace }) => {
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  await message(desktop).fill("Large plan");
  await button(desktop, "Send message").click();
  const field = desktop.getByRole("textbox", { name: "Comment", exact: true });
  await button(desktop, "Comment on step 1").click();
  const paste = "a".repeat(32100) + "End of note";
  await field.focus();
  await desktop.keyboard.insertText(paste);
  await field.press("Control+Enter");
  await expect(field).toHaveValue(paste);
  await field.fill("Keep this.");
  await button(desktop, "Add comment").click();
  await button(desktop, "Comment on step 2").click();
  await expect(field).toHaveAccessibleDescription(/quote.*too long/i);
  await field.fill("OK");
  await field.press("Control+Enter");
  await expect(field).toHaveValue("OK");
  await expect(button(desktop, "Add comment")).toBeDisabled();
  await field.fill("");
  await button(desktop, "Cancel").click();
  await button(desktop, "Review comments (1)").click();
  await button(desktop, "Add to draft").click();
  await expect(message(desktop)).toHaveValue("Plan step 1\n> Test routes\nKeep this.");
});
