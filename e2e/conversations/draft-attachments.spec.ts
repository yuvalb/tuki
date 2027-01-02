import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

const section = (n: number) => "Garden inspection notes from March section " + n + ".txt";
const files = [...Array.from({ length: 6 }, (_, i) => section(i + 1)), "west.txt", "west.txt"].map(
  (name, index) => ({ name, mimeType: "text/plain", buffer: Buffer.from("x".repeat(index + 1)) }),
);
const removals = (page: Page) => page.getByRole("button", { name: /^Remove attachment,/ });

test("inspect eight draft files without removing a namesake in another viewer", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { desktop } = await pairPhone(phone);

  await web.setViewportSize({ width: 320, height: 844 });
  await desktop.locator('.composer input[type="file"]').setInputFiles(files);
  for (const viewer of [desktop, web, phone]) await expect(removals(viewer)).toHaveCount(8);
  const review = (page: Page, index: number) =>
    page.getByRole("button", { name: new RegExp("^Review attachment " + index + " ") });
  const tray = (page: Page) => page.locator(".attachments");
  const clipped = review(phone, 1).locator("bdi");
  await expect(clipped).toHaveText(section(1));
  expect(
    await clipped.evaluate((el) => {
      const range = document.createRange();
      const text = el.lastChild!;
      range.setStart(text, text.textContent!.length - "1.txt".length);
      range.setEndAfter(text);
      const suffix = range.getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return suffix.width > 0 && suffix.left >= bounds.left && suffix.right <= bounds.right + 1;
    }),
  ).toBe(true);
  for (const target of [review(phone, 1), removals(phone).first()]) {
    expect(
      await target.evaluate((el) => Math.min(el.clientWidth, el.clientHeight)),
    ).toBeGreaterThanOrEqual(44);
  }
  await clipped.tap();
  await expect(review(phone, 1)).toHaveAttribute("aria-expanded", "true");
  await expect(review(phone, 1)).toContainText(section(1));
  await expect(review(phone, 1)).toContainText("text/plain · 1 byte");
  await expect(review(web, 1)).toHaveAttribute("aria-expanded", "false");
  await review(web, 6).press("Enter");
  await review(desktop, 3).press("Space");
  for (const [viewer, index] of [
    [phone, 1],
    [web, 6],
    [desktop, 3],
  ] as const) {
    await expect(removals(viewer)).toHaveCount(8);
    await expect(review(viewer, index)).toBeInViewport({ ratio: 1 });
    const name = review(viewer, index).locator("bdi");
    await expect(name).toHaveText(section(index));
    expect(await name.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await tray(viewer).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(button(viewer, "Send message")).toBeInViewport();
  }
  await review(web, 6).press("Space");
  await expect(review(web, 6)).toHaveAttribute("aria-expanded", "false");
  await review(phone, 8).tap();
  await expect(review(phone, 8)).toContainText("text/plain · 8 bytes");
  await expect(review(phone, 8)).toBeInViewport({ ratio: 1 });
  await expect(button(phone, "Remove attachment, west.txt, 7, 7 bytes")).toBeVisible();
  await button(web, "Remove attachment, " + section(1)).press("Enter");
  await expect(review(phone, 7)).toHaveAttribute("aria-expanded", "true");
  await expect(review(phone, 7)).toContainText("text/plain · 8 bytes");
  await button(phone, "Remove attachment, west.txt, 7, 8 bytes").tap();
  for (const viewer of [desktop, web, phone]) {
    await expect(removals(viewer)).toHaveCount(6);
    await expect(review(viewer, 6)).toHaveAccessibleName(
      "Review attachment 6 west.txt text/plain · 7 bytes",
    );
    await expect(review(viewer, 6)).toHaveAttribute("aria-expanded", "false");
  }
  await review(phone, 6).tap();
  await button(desktop, "Remove attachment, west.txt").click();
  await expect(removals(phone)).toHaveCount(5);
  await expect(tray(phone)).not.toContainText("west.txt");
  await expect(button(phone, "Remove attachment, " + section(6))).toBeVisible();
  await web.setViewportSize({ width: 1280, height: 844 });
  await web.keyboard.press("Control+Shift+g");
  const split = web.locator(".split").last();
  await split.press("Home");
  await review(web, 5).press("Enter");
  await expect(review(web, 5)).toBeInViewport({ ratio: 1 });
  await expect(review(web, 5)).toContainText(section(6));
  expect(await tray(web).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await tray(web).evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(340);
});
