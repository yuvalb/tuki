import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true });

test("resuming on a paired phone discloses and sends handoff history once", async ({
  page: web,
  context,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 844 });
  const { desktop } = await pairPhone(phone);
  const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
  const send = async (text: string) => {
    await prompt.fill(text);
    await prompt.press("Enter");
    await expect(prompt).toHaveValue("");
  };
  const resume = (page: Page) => button(page, "Resume queue");
  const queue = (page: Page) => page.getByRole("region", { name: "Queued messages" });
  const replies = desktop.locator(".message.agent .prose");
  const stopWithQueue = async (...messages: string[]) => {
    await send("approval");
    await expect(button(desktop, "Allow once")).toBeVisible();
    for (const message of messages) await send(message);
    await button(desktop, "Stop").click();
    await expect(resume(desktop)).toBeEnabled();
  };

  await send("Review the trail");
  await expect(replies).toHaveText(["Received: Review the trail"]);
  await stopWithQueue("First revised", "Leave alone");
  await expect(resume(desktop)).toHaveAccessibleDescription("");
  const model = desktop.getByRole("button", { name: /^Select model,/ });
  await model.click();
  const picker = desktop.getByRole("dialog", { name: "Select model" });
  await expect(picker).toBeVisible();
  await expect(picker).toHaveAccessibleDescription(
    /Queued messages stay paused.*Resuming.*history/,
  );
  await picker.getByRole("option", { name: "Codex", exact: true }).click();
  await picker.getByRole("option", { name: /Other.*Codex/ }).click();
  await expect(model).toHaveAccessibleName("Select model, Codex, Other");
  await picker.getByRole("button", { name: "Done" }).click();
  const notice = "Resuming sends queued messages and conversation history to Codex.";
  await expect(resume(phone)).toHaveAccessibleDescription(notice);
  await phone.reload();
  for (const viewer of [desktop, web, phone]) {
    await expect(resume(viewer)).toBeEnabled();
    await expect(queue(viewer)).toContainText(/First revised.*Leave alone/);
    await expect(queue(viewer).getByText(notice)).toBeVisible();
    await expect(resume(viewer)).toHaveAccessibleDescription(notice);
  }
  await button(web, "Open thread sidebar").click();
  await expect(button(web, "Add tab")).toBeVisible();
  for (const viewer of [web, phone]) {
    await expect(queue(viewer).getByText(notice)).toBeInViewport({ ratio: 1 });
    await expect(resume(viewer)).toBeInViewport({ ratio: 1 });
  }
  await expect(replies).toHaveText(["Received: Review the trail", "Permission cancelled"]);
  await resume(phone).tap();
  await expect(replies).toHaveText([
    "Received: Review the trail",
    "Permission cancelled",
    /Received: Conversation handoff.*Review the trail.*Received: Review the trail.*approval.*First revised/s,
    "Received: Leave alone",
  ]);
  await stopWithQueue("Later");
  for (const viewer of [desktop, phone]) {
    await expect(resume(viewer)).toHaveAccessibleDescription("");
    await expect(queue(viewer)).not.toContainText("conversation history");
  }
});
