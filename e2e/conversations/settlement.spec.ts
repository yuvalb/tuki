import { expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { button, test } from "../fixtures/phone-browser.ts";

import { peer } from "@tuki/testing/paths";

test.use({ hasTouch: true });

test("review local work before settling a conversation", async ({ workspace, page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const desktop = await workspace.open(peer);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", workspace.dir, ...args], { windowsHide: true });
  git("init", "-q", "-b", "main");
  git(
    "-c",
    "user.name=Example",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "--no-gpg-sign",
    "-qm",
    "Start",
  );
  writeFileSync(join(workspace.dir, ".gitignore"), "profile/\n");
  writeFileSync(join(workspace.dir, "routes.txt"), "Garden trail");
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Check route");
  await input.press("Enter");
  await expect(page.getByText("Received: Check route", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await page.getByRole("button", { name: "Actions for Check route" }).tap();
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Settle anyway" });
  await expect(confirm).toBeEnabled();
  await expect(dialog).toContainText("Uncommitted changes");
  await dialog.getByRole("button", { name: "Keep active" }).tap();
  await expect(page.getByRole("button", { name: "Actions for Check route" })).toBeVisible();
  await desktop.getByRole("button", { name: "Thread menu" }).click();
  await desktop.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const modal = desktop.getByRole("dialog");
  const accept = modal.getByRole("button", { name: "Settle anyway" });
  await expect(accept).toBeEnabled();
  writeFileSync(join(workspace.dir, "map.txt"), "Workshop");
  await accept.click();
  await expect(modal.getByRole("alert")).toContainText(/review/i);
  await expect(accept).toBeDisabled();
  await modal.getByRole("button", { name: "Check again" }).click();
  await accept.click();
  await expect(page.getByRole("button", { name: "Settled", exact: true })).toBeVisible();
  await expect(modal).toHaveCount(0);
});

test("a deliberate right swipe settles one thread, with Undo and Reopen on a small phone", async ({
  page,
  pairPhone,
  isolatedPhone: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 480 });
  const { desktop } = await pairPhone(phone);

  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Plan the route");
  await input.press("Enter");
  await expect(page.getByText("Received: Plan the route")).toBeVisible();
  await input.fill("Keep these notes");
  await button(phone, "Threads").tap();
  const row = phone.getByRole("button", { name: /Plan the route/ });
  await expect(row).toBeVisible();
  const client = await phone.context().newCDPSession(phone);
  async function drag(dx: number, dy = 0, cancel = false) {
    const box = (await row.boundingBox())!;
    const x = box.x + 40,
      y = box.y + box.height / 2;
    await client.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let step = 1; step <= 8; step++)
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + (step * dx) / 8, y: y + (step * dy) / 8 }],
      });
    if (dx > 110 && dy === 0)
      await expect(phone.locator(".swipe-settle[data-ready=true]")).toHaveCount(1);
    // Release at rest. Chromium discards the next tap when it cancels a fling.
    if (!cancel && dx > 110) await phone.waitForTimeout(160);
    await client.send("Input.dispatchTouchEvent", {
      type: cancel ? "touchCancel" : "touchEnd",
      touchPoints: [],
    });
  }
  for (const [dx, dy, cancel] of [
    [42, 0, false],
    [28, 68, false],
    [141, 0, true],
  ] as const) {
    await drag(dx, dy, cancel);
    await expect(row).toBeVisible();
    await expect(button(phone, "Settled")).toHaveCount(0);
  }
  await expect(row).toHaveCSS("transition-duration", "0.16s");
  await drag(142);
  await expect(button(page, "Settled")).toBeVisible();
  await expect(row).toHaveCount(0);
  await button(phone, "Undo").tap();
  await expect(button(phone, "Undo")).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect(button(page, "Settled")).toHaveCount(0);
  await phone.emulateMedia({ reducedMotion: "reduce" });
  await expect(row).toHaveCSS("transition-duration", "0s");
  await drag(142);
  await button(phone, "Settled").tap();
  await expect(row).toBeVisible();
  await row.tap();
  await button(phone, "Thread options").tap();
  await button(phone, "Reopen").tap();
  await expect(button(page, "Settled")).toHaveCount(0);
  await expect(input).toHaveValue("Keep these notes");
  await button(phone, "Thread options").tap();
  await button(phone, "Settle").tap();
  await expect(button(page, "Settled")).toBeVisible();
  await button(phone, "Undo").tap();
  await expect(button(page, "Settled")).toHaveCount(0);
  const desktopRow = desktop.locator(".thread-line").filter({ hasText: "Plan the route" });
  await desktopRow.hover();
  await desktopRow.getByRole("button", { name: "Settle Plan the route" }).click();
  await expect(button(page, "Settled")).toBeVisible();
  await expect(input).toHaveValue("Keep these notes");
});
