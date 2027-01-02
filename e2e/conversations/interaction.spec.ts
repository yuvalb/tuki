import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

test("Find reveals the words inside long prose and nested code scrollers", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const id = crypto.randomUUID();
  const prose = "Trail notes.\n\n".repeat(140) + "Lookout marker";
  const code = "// İstanbul\n" + "const point = 123;\n".repeat(4000) + "const lookout = 456;";
  await desktop.evaluate(
    async ({ id, dir, prose, code }) => {
      const thread = {
        id,
        workspace: dir,
        title: "Route notes",
        provider: "claude",
        updated: Date.now(),
      };
      const entries = [prose, "```ts\n" + code + "\n```"].map((text, position) => ({
        threadId: id,
        position,
        type: "agent" as const,
        text,
        time: thread.updated,
      }));
      const continuation = {
        threadId: id,
        position: 2,
        type: "user" as const,
        continuation: true,
        text: "Continue the ascent",
        time: thread.updated,
      };
      await window.tuki.remote.request({
        type: "importThread",
        data: { thread, entries: [...entries, continuation], usage: [] },
      });
    },
    { id, dir: workspace.dir, prose, code },
  );
  for (const viewer of [desktop, page]) {
    await viewer.evaluate(
      (threadId) =>
        window.tuki.remote.request({ type: "thread", threadId, action: { type: "selectThread" } }),
      id,
    );
    const block = viewer.locator(".prose pre code");
    await expect(block).toHaveText(code);
    await viewer.keyboard.press("Control+f");
    const search = viewer.getByRole("searchbox", { name: "Find in thread" });
    await search.fill("lookout");
    await expect(viewer.getByText("Lookout marker", { exact: true })).toBeInViewport();
    await search.press("Enter");
    await expect
      .poll(() =>
        block.evaluate((el) => {
          const pre = el.closest("pre")!;
          return pre.scrollHeight - pre.scrollTop - pre.clientHeight;
        }),
      )
      .toBeLessThan(25);
    await expect(block.locator("span")).toHaveCount(0);
    const highlighted = () =>
      viewer.evaluate(() => CSS.highlights.get("thread-match")?.values().next().value?.toString());
    await expect.poll(highlighted).toBe("lookout");
    await search.press("Shift+Enter");
    await expect(viewer.getByText("Lookout marker", { exact: true })).toBeInViewport();
    await search.fill("İstanbul");
    await expect.poll(highlighted).toBe("İstanbul");
    await search.fill("ascent");
    await expect(viewer.getByText("Continue the ascent", { exact: true })).toBeInViewport();
    await search.press("Escape");
    await expect(block).toBeInViewport();
  }
});

async function send(page: Page, text: string) {
  await message(page).fill(text);
  await message(page).press("Enter");
  await expect(message(page)).toHaveValue("");
}

test("Escape in a queue edit preserves the edit and the pending approval", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await send(desktop, "approval");
  await expect(button(page, "Allow once")).toBeVisible();
  await send(desktop, "Next task");
  for (const viewer of [page, desktop]) {
    await button(viewer, "Edit queued prompt").click();
    const edit = viewer.getByLabel("Queued message", { exact: true });
    await viewer.keyboard.press("Escape");
    await expect(edit).toBeFocused();
    await expect(button(viewer, "Allow once")).toBeVisible();
    await edit.fill("Keep editing");
    await edit.press("Escape");
    await expect(edit).toHaveValue("Keep editing");
    await button(viewer, "Cancel edit").click();
    await expect(button(viewer, "Allow once")).toBeVisible();
  }
  await button(page, "Allow once").click();
  await expect(desktop.getByText("Received: Next task")).toBeVisible();
});

test.describe("short phone", () => {
  test.use({ hasTouch: true, ignoreHTTPSErrors: true, viewport: { width: 568, height: 320 } });
  async function checkSendSize(phone: Page, name: "Send message" | "Queue message") {
    const control = button(phone, name);
    await expect(control).toBeInViewport({ ratio: 1 });
    await expect(control).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
    await expect(control).toHaveCSS("background-clip", "padding-box");
    const bounds = (await control.boundingBox())!;
    expect(bounds).toMatchObject({ width: 44, height: 44 });
    expect(await control.evaluate((el) => [el.clientWidth, el.clientHeight])).toEqual([32, 32]);
    expect(await control.locator("svg").boundingBox()).toMatchObject({ width: 18, height: 18 });
    return bounds;
  }

  test("approval, queue and a long draft leave room for reading and sending", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await desktop.keyboard.press("Control+Comma");
    await desktop.getByRole("button", { name: "Lab", exact: true }).click();
    await desktop.getByRole("switch", { name: "Pinned phrases" }).click();
    await desktop.keyboard.press("Escape");
    await button(desktop, "Pin a phrase").click();
    await desktop.getByLabel("Phrase", { exact: true }).fill("Review directions");
    await button(desktop, "Pin phrase").click();
    await expect(button(desktop, "New phrase")).toBeVisible();
    await desktop.keyboard.press("Escape");
    await expect(button(phone, "Review directions")).toBeVisible();
    await checkSendSize(phone, "Send message");
    const live = phone.locator(".turn-announcements");
    await expect(live).toHaveAttribute("aria-live", "polite");
    await send(desktop, "approval");
    await expect(live).toHaveText("Approval needed. Choose an option.");
    await expect(button(phone, "Allow once")).toBeVisible();
    for (const viewer of [desktop, phone]) {
      const approval = viewer.getByRole("group", { name: "Approval required" });
      const status = approval.getByRole("status");
      await expect(status).toHaveText("Waiting for approval");
      await expect(status).toHaveAttribute("aria-live", "off");
      await expect(viewer.locator(".turn-announcements")).not.toContainText("Waiting for approval");
      await expect(viewer.getByText("Waiting for approval", { exact: true })).toHaveCount(1);
    }
    expect(
      await button(phone, "Allow once").evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    await send(desktop, "First");
    await send(desktop, "Second");
    await expect(phone.getByText("Second", { exact: true })).toBeVisible();
    await message(phone).fill("More details\n".repeat(12));
    const queue = await checkSendSize(phone, "Queue message");
    await expect(phone.locator(".transcript-scroll")).toBeVisible();
    await expect(phone.locator(".approval .request-body")).toBeInViewport({ ratio: 1 });
    await expect(button(phone, "Allow once")).toBeInViewport({ ratio: 1 });
    // Tap the transparent rim outside the colored circle.
    await phone.touchscreen.tap(queue.x + 3, queue.y + queue.height / 2);
    await expect(desktop.locator(".prompt-queue .row span")).toHaveCount(3);
    await button(phone, "Allow once").tap();
    await expect(live).not.toContainText("Approval needed");
    await expect(desktop.getByText(/Received: More details/)).toBeVisible();
    for (const viewer of [desktop, phone]) {
      await expect(viewer.getByText("Waiting for approval", { exact: true })).toHaveCount(0);
    }
  });
});

test("large drafts keep the whole message without thousands of decorations", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const draft = " /var/log/app/service.log ".repeat(8000);
  await message(page).fill(draft);
  await expect(message(desktop)).toHaveValue(draft);
  for (const viewer of [page, desktop]) {
    expect(await viewer.locator(".prompt-decoration mark").count()).toBeLessThan(500);
  }
  await message(desktop).press("End");
  await message(desktop).press("a");
  await expect(message(page)).toHaveValue(draft + "a");
});
