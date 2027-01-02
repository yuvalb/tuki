import { expect, type Page } from "@playwright/test";

import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const timeline = (page: Page) => page.getByRole("region", { name: "Timeline" });
const activity = (page: Page) => page.getByRole("region", { name: "Activity" });
const checkFiles = (page: Page) =>
  timeline(page).getByRole("button", { name: /Check files.*Other tool.*completed/ });

async function expectSelectedCommand(page: Page) {
  const row = page.locator(".transcript-row[data-timeline-entry]");
  await expect(row).toBeInViewport();
  await expect(row).toContainText("Check files");
  await expect(button(page, "Ran 3 commands · 1 failed")).toHaveAttribute("aria-expanded", "true");
}

async function setProfiler(page: Page, enabled: boolean) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  const lab = page.getByRole("region", { name: "Lab" });
  const toggle = lab.getByRole("switch", { name: "Thread profiler", exact: true });
  await expect(toggle).toBeChecked({ checked: !enabled });
  await toggle.click();
  await expect(toggle).toBeChecked({ checked: enabled });
  await page.keyboard.press("Escape");
}

async function send(page: Page, prompt: string) {
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(field).toHaveValue("");
  await field.fill(prompt);
  await button(page, "Send message").click();
  await expect(field).toHaveValue("");
}

test("Activity refreshes across viewers and Timeline reveals the right collapsed command", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await web.setViewportSize({ width: 320, height: 720 });
  for (const page of [desktop, web]) {
    await button(page, "Open thread sidebar").click();
    await expect(page.getByRole("region", { name: "Thread details" })).toBeVisible();
    await expect(activity(page)).toHaveCount(0);
  }
  const menuItem = desktop.getByRole("menuitem", { name: "Timeline" });
  await button(desktop, "Add tab").click();
  await expect(desktop.getByRole("menuitem", { name: "Thread details" })).toBeVisible();
  await expect(menuItem).toHaveCount(0);
  await desktop.keyboard.press("Escape");
  await setProfiler(web, true);
  for (const page of [desktop, web]) {
    await expect(activity(page).getByText("No timing data")).toBeVisible();
  }
  await button(web, "Open timeline").press("Enter");
  await expect(web.getByRole("tab", { name: "Timeline" })).toBeFocused();
  await expect(timeline(web).getByText("No timing data")).toBeVisible();
  await web.clock.install();
  await send(desktop, "approval");
  await expect(activity(desktop).getByText("Waiting for approval")).toBeVisible();
  await expect(timeline(web).getByText("In progress")).toBeVisible();
  const wait = timeline(web)
    .getByRole("row", { name: /Waiting for approval/ })
    .getByRole("cell")
    .first();
  const elapsed = await wait.innerText();
  await web.clock.fastForward(5000);
  await expect(wait).not.toHaveText(elapsed);
  await button(desktop, "Allow once").click();
  await expect(desktop.getByText("Permission: once", { exact: true })).toBeVisible();
  await expect(activity(desktop).getByText("Waiting for approval")).toHaveCount(0);
  await expect(timeline(web).getByText("In progress")).toHaveCount(0);
  await expect(timeline(web).getByRole("row", { name: /Waiting for approval/ })).toBeVisible();
  await expect(activity(desktop).getByText("Waited on you")).toBeVisible();
  await expect(activity(desktop).locator("dd").last()).not.toHaveText("0s");
  await button(desktop, "Open timeline").click();
  await send(desktop, "group command output");
  await expect(desktop.getByText("Check the build error.")).toBeVisible();
  for (const page of [desktop, web]) {
    const panel = timeline(page);
    const turn = panel.locator("summary");
    await expect(turn).toHaveCount(2);
    await expect(turn.first()).toContainText("group command output");
    await expect(turn.last()).toContainText("approval");
    await turn.last().press("Enter");
    await expect(panel.getByRole("list", { name: "Turn timeline" })).toContainText(
      "Waiting for approval",
    );
    const axis = panel.locator(".time-axis");
    await expect(axis).toBeVisible();
    await expect(axis.locator("span").first()).toHaveText("0s");
    await expect(axis.locator("span").last()).toHaveText(
      await turn.last().locator("b").innerText(),
    );
    await turn.first().click();
    await expect(panel.locator("details[open]")).toHaveCount(1);
    await expect(panel.getByRole("button", { name: /Other tool/ })).toHaveText([
      /Prepare files.*completed/,
      /Check files.*completed/,
      /Compile files.*failed/,
    ]);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(page.locator(".transcript").getByText("Check files", { exact: true })).toHaveCount(
      0,
    );
    await checkFiles(page).click();
    await expectSelectedCommand(page);
  }
  await expect(timeline(web)).toHaveCount(0);
  await expect(timeline(desktop)).toBeVisible();
  await desktop.reload();
  await expect(timeline(desktop).locator("summary").first()).toContainText("group command output");
  const tab = desktop.getByRole("tab", { name: "Timeline" });
  await setProfiler(web, false);
  await expect(timeline(desktop)).toHaveCount(0);
  await button(desktop, "Open thread sidebar").click();
  await expect(desktop.getByRole("region", { name: "Thread details" })).toBeVisible();
  await expect(tab).toHaveCount(0);
  await expect(activity(desktop)).toHaveCount(0);
  await setProfiler(web, true);
  await expect(activity(desktop).getByText("Waited on you")).toBeVisible();
  const totals = await activity(desktop).locator("dd").allTextContents();
  const bar = activity(desktop).getByRole("img");
  await expect(bar).toHaveAccessibleName(`Agent worked ${totals[0]}, Waited on you ${totals[1]}`);
  await expect(bar.locator(":scope > span")).toHaveCount(
    totals.filter((time) => time !== "0s").length,
  );
  await expect(tab).toHaveCount(0);
  await button(desktop, "Add tab").click();
  await menuItem.click();
  await expect(timeline(desktop).locator("summary")).toHaveCount(2);
  await tab.press("Escape");
  await expect(button(desktop, "Open thread sidebar")).toBeFocused();
});

test.describe("paired phone", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true, viewport: { width: 320, height: 720 } });
  test("an older turn pages back to the exact message in a bounded phone transcript", async ({
    context,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    const { desktop } = await pairPhone(phone);

    await send(desktop, "Check the trail map");
    await expect(desktop.getByText("Received: Check the trail map")).toBeVisible();
    await send(desktop, "group command output");
    await expect(desktop.getByText("Check the build error.")).toBeVisible();
    // Fill one complete timeline page after the original turns. Every prompt
    // and reply also advances the phone's independent 100-message window.
    await desktop.evaluate(async () => {
      const threadId = sessionStorage.getItem("lastThread")!;
      for (let i = 1; i <= 50; i++) {
        await window.tuki.remote.request({
          type: "thread",
          threadId,
          action: { type: "submit", text: "Route " + i },
        });
      }
    });
    await expect(phone.getByText("Received: Route 50", { exact: true })).toBeInViewport();
    async function reloadBoundedChat() {
      await phone.reload();
      await expect(phone.getByText("Received: Route 50", { exact: true })).toBeInViewport();
      await phone.locator(".transcript-scroll").evaluate((el) => el.scrollTo(0, 0));
      await expect(button(phone, "Load earlier messages")).toBeVisible();
      await expect(phone.locator(".transcript")).not.toContainText("Check the trail map");
      await expect(phone.locator(".transcript")).not.toContainText("group command output");
    }
    const panel = timeline(phone);
    async function enableAndOpenTimeline() {
      await button(phone, "Thread options").tap();
      await expect(button(phone, "Find in thread")).toBeVisible();
      await expect(button(phone, "Timeline")).toHaveCount(0);
      await setProfiler(desktop, true);
      await button(phone, "Timeline").tap();
      await expect(panel.locator("summary")).toHaveCount(50);
    }
    await reloadBoundedChat();
    await enableAndOpenTimeline();
    await setProfiler(desktop, false);
    await expect(panel).toHaveCount(0);
    // Opening the tool must not fetch older chat messages just to display its name.
    const history = await phone.evaluateHandle(() => {
      const { remote } = window.tuki;
      const request = remote.request;
      const pages: boolean[] = [];
      remote.request = (command) => {
        if (command.type === "loadHistory") pages.push(command.all);
        return request(command);
      };
      return pages;
    });
    await enableAndOpenTimeline();
    await expect(panel.locator("summary").first()).toContainText("Route 50");
    await expect(panel.locator("summary").last()).toContainText("Route 1");
    await button(phone, "Older turns").tap();
    await expect(panel.locator("summary")).toHaveCount(2);
    await panel.getByText("group command output", { exact: true }).tap();
    await expect(checkFiles(phone)).toBeVisible();
    expect(await history.jsonValue()).toEqual([]);
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await checkFiles(phone).tap();
    await expectSelectedCommand(phone);
    expect(await history.jsonValue()).toEqual([false]);
    await history.dispose();

    await reloadBoundedChat();
    await button(phone, "Thread options").tap();
    await button(phone, "Timeline").tap();
    await button(phone, "Older turns").tap();
    await expect(panel.locator("summary")).toHaveCount(2);
    await panel.getByText("Check the trail map", { exact: true }).tap();
    await expect(button(phone, "Newer turns")).toBeVisible();
    await expect(button(phone, "Jump to prompt")).toBeEnabled();
    expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button(phone, "Jump to prompt").tap();
    const selected = phone.locator(".transcript-row[data-timeline-entry] .bubble");
    await expect(selected).toHaveText("Check the trail map");
    await expect(selected).toBeInViewport();
    await expect(button(phone, "Load earlier messages")).toHaveCount(0);
    expect(await phone.locator(".message").count()).toBeLessThan(80);
  });
});
