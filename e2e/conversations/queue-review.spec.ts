import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

const queue = (page: Page) => page.getByRole("region", { name: "Queued messages" });
const prompts = ["North", "South", "West", "East"].map(
  (side) => "Inspect the garden notes for the next scheduled review — " + side,
);

test("review queued messages and promote the intended attachment from a paired phone", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { desktop } = await pairPhone(phone);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string, name?: string) {
    await input.fill(text);
    if (name) {
      await desktop.locator('.composer input[type="file"]').setInputFiles({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(name),
      });
      await expect(button(desktop, "Remove attachment, " + name)).toBeVisible();
    }
    await input.press("Enter");
    await expect(input).toHaveValue("");
  }

  await send("approval");
  await expect(button(desktop, "Allow once")).toBeVisible();
  for (const text of prompts) await send(text);
  await button(desktop, "Stop").click();
  await expect(button(desktop, "Resume queue")).toBeVisible();
  await send("Read the notes", "North.txt");
  await send("Read the notes", "South.txt");
  for (const viewer of [desktop, web, phone]) {
    await button(viewer, "Show all 6 queued messages").click();
  }
  const review = (page: Page, position: number) =>
    queue(page).getByRole("button", {
      name: new RegExp("^Review queued prompt " + position + ","),
    });
  await review(phone, 4).tap();
  await expect(queue(phone).locator(".queue-details")).toHaveText(prompts[3]!);
  await expect(queue(phone).locator(".queue-details")).toBeInViewport({ ratio: 1 });
  await expect(review(web, 4)).toHaveAttribute("aria-expanded", "false");
  await review(web, 5).press("Enter");
  await expect(queue(web).locator(".queue-details")).toContainText(
    "North.txt · text/plain · 9 bytes",
  );
  await review(desktop, 6).press("Space");
  await expect(queue(desktop).locator(".queue-details")).toContainText(
    "South.txt · text/plain · 9 bytes",
  );
  await review(phone, 6).tap();
  await expect(queue(phone).locator(".queue-details")).toContainText(
    "South.txt · text/plain · 9 bytes",
  );
  for (const width of [320, 390]) {
    await phone.setViewportSize({ width, height: 844 });
    expect(await queue(phone).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await button(phone, "Run next, 6, South.txt").tap();
  for (const viewer of [desktop, web, phone]) {
    await expect(button(viewer, "Remove queued prompt, 1, South.txt")).toBeEnabled();
    await expect(button(viewer, "Move up, 6, North.txt")).toBeEnabled();
  }
  await expect(review(web, 6)).toHaveAttribute("aria-expanded", "true");
  await expect(review(desktop, 1)).toHaveAttribute("aria-expanded", "true");
  await expect(review(phone, 1)).toHaveAttribute("aria-expanded", "true");
  await button(desktop, "Edit queued prompt, 6, North.txt").click();
  await expect(queue(desktop).locator(".queue-edit")).toContainText(
    "North.txt · text/plain · 9 bytes",
  );
  const editor = queue(desktop).getByLabel("Queued message", { exact: true });
  await expect(editor).toHaveValue("Read the notes");
  await editor.fill("Read the northern notes");
  await button(desktop, "Save edit").click();
  await expect(queue(web).locator(".queue-details")).toContainText("Read the northern notes");
  await expect(queue(phone).locator(".queue-details")).toContainText("Read the notes");
  await expect(review(phone, 6)).toContainText("Read the northern notes");
  await button(phone, "Resume queue").tap();
  for (const viewer of [desktop, web, phone]) {
    await expect(
      viewer.locator(".message.user .bubble").filter({ hasNotText: /^approval$/ }),
    ).toHaveText(["[South.txt] Read the notes", ...prompts, "[North.txt] Read the northern notes"]);
    await expect(queue(viewer)).toHaveCount(0);
  }
});
