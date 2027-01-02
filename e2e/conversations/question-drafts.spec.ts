import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, hasTouch: true });
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const note = (page: Page) => page.getByRole("textbox", { name: "Other" }).last();
const choice = (page: Page, name: string) => page.getByRole("radio", { name });

test("question answers stay with each viewer across thread changes", async ({
  page: web,
  context,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 390, height: 720 });
  const replies: string[] = [];
  phone.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      const action = JSON.parse(String(payload)).command?.action;
      if (action?.type === "answer") replies.push(action.content);
    }),
  );
  const { desktop } = await pairPhone(phone);

  await message(desktop).fill("pick a route");
  await message(desktop).press("Enter");
  await expect(button(desktop, "Send answers")).toBeVisible();
  const draft = "Walk notes\nBring water\nCheck weather";
  await message(desktop).fill(draft);
  for (const [viewer, text] of [
    [desktop, "Morning"],
    [web, "Lunch"],
    [phone, "Sunset"],
  ] as const) {
    await expect(message(viewer)).toHaveValue(draft);
    await expect(viewer.getByText("0 of 2 answered")).toBeVisible();
    await choice(viewer, "Summer").check();
    await choice(viewer, "Hill").check();
    await note(viewer).fill(text);
    await expect(viewer.getByText("2 of 2 answered")).toBeVisible();
    if (viewer === phone) {
      await phone.setViewportSize({ width: 568, height: 320 });

      await button(phone, "Expand questions").tap();
      await expect(phone.getByRole("dialog", { name: "Answer questions" })).toBeVisible();

      await expect(phone.getByText("Which season?")).toBeInViewport({ ratio: 1 });
      await expect(choice(phone, "Summer")).toBeInViewport({ ratio: 1 });
      await expect(button(phone, "Send answers")).toBeInViewport({ ratio: 1 });
      expect(
        await phone
          .locator(".question .request-body")
          .evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight >= 180),
      ).toBe(true);
      await expect(choice(phone, "Summer")).toBeChecked();
      await expect(note(phone)).toHaveValue(text);
      await note(phone).focus();
      await phone.setViewportSize({ width: 390, height: 350 });
      await note(phone).fill("Evening");
      await expect(note(phone)).toBeInViewport();

      await note(phone).fill(text);
      await phone.keyboard.press("Escape");
      await expect(button(phone, "Expand questions")).toBeFocused();
      await phone.setViewportSize({ width: 768, height: 720 });
      await expect(phone.getByRole("navigation", { name: "Threads" })).toBeInViewport();
      await expect(button(phone, "Expand questions")).toBeInViewport({ ratio: 1 });
      await expect(message(phone)).toHaveValue(draft);
      await phone.setViewportSize({ width: 390, height: 720 });
      await button(phone, "Threads").tap();
      await button(phone, "New thread").tap();
    } else await button(viewer, "New thread in No Project").click();
    await expect(button(viewer, "Send answers")).toHaveCount(0);
    await expect(message(viewer)).toHaveValue("");
    if (viewer === phone) {
      await button(phone, "Threads").tap();
      await phone.locator(".phone-threads button").filter({ hasText: "pick a route" }).tap();
    } else await viewer.locator(".thread-name").filter({ hasText: "pick a route" }).click();
    await expect(message(viewer)).toHaveValue(draft);
    await expect(button(viewer, "Send answers")).toBeVisible();

    await expect(viewer.getByText("2 of 2 answered")).toBeVisible();
    await expect(choice(viewer, "Summer")).toBeChecked();
    await expect(choice(viewer, "Hill")).toBeChecked();
    await expect(note(viewer)).toHaveValue(text);
  }
  await button(web, "Expand questions").press("Enter");
  await expect(web.getByRole("dialog", { name: "Answer questions" })).toBeVisible();
  await button(phone, "Expand questions").tap();
  await expect(phone.getByText("Which season?")).toBeInViewport();

  await button(phone, "Send answers").tap();
  const payload = '{"question_0":"Summer","question_1":"Hill","question_1_custom":"Sunset"}';
  for (const viewer of [desktop, web, phone]) {
    await expect(viewer.getByText("Report accept " + payload)).toHaveCount(1);
    await expect(button(viewer, "Send answers")).toHaveCount(0);
    await expect(viewer.getByRole("dialog", { name: "Answer questions" })).toHaveCount(0);
    await expect(message(viewer)).toHaveValue(draft);
  }
  expect(replies).toEqual([payload]);
  await message(desktop).fill("pick a route");
  await message(desktop).press("Enter");
  for (const viewer of [desktop, web, phone]) {
    await expect(viewer.getByText("0 of 2 answered")).toBeVisible();
    await expect(note(viewer)).toHaveValue("");
  }
  await button(phone, "Expand questions").tap();
  await phone.setViewportSize({ width: 390, height: 437 });
  await choice(phone, "Summer").check();
  await button(phone, "Send answers").tap();
  await expect(button(phone, "Skip 1 and send")).toBeVisible();
  await expect(phone.getByText("Which route?")).toBeInViewport();

  await button(phone, "Cancel").tap();
  await expect(desktop.getByText("Report cancel null")).toBeVisible();
  await expect(phone.locator(".question")).toHaveCount(0);
});

test("only an explicit retry delivers answers after rejection and disconnect", async ({
  workspace,
  page,
}) => {
  const attempts: string[] = [];
  let deliver: (() => void) | undefined;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.action?.type === "answer") {
        attempts.push(command.action.content);
        if (attempts.length === 1) {
          socket.send(JSON.stringify({ id, error: "Check your route." }));
          return;
        }
        if (attempts.length === 2) {
          void socket.close();
          return;
        }
        deliver = () => server.send(frame);
        return;
      }
      server.send(frame);
    });
  });
  const desktop = await workspace.open("agent.ts");
  await message(desktop).fill("pick a route");
  await message(desktop).press("Enter");
  await choice(page, "Summer").check();
  await choice(page, "Hill").check();
  await note(page).fill("Sunrise");
  const send = button(page, "Send answers");
  await send.click();
  await expect(page.getByText("Error: Check your route.")).toBeVisible();
  await expect(note(page)).toHaveValue("Sunrise");
  await send.click();
  await expect(page.getByText(/Delivery unconfirmed/)).toBeVisible();
  await expect(send).toBeEnabled();
  await expect(note(page)).toHaveValue("Sunrise");
  await expect(page.getByText("2 of 2 answered")).toBeVisible();
  const payload = '{"question_0":"Summer","question_1":"Hill","question_1_custom":"Sunrise"}';
  expect(attempts).toEqual([payload, payload]);
  await send.click();
  await expect.poll(() => attempts.length).toBe(3);
  await button(page, "New thread in No Project").click();
  await expect(send).toHaveCount(0);
  await page.locator(".thread-name").filter({ hasText: "pick a route" }).click();
  await expect(send).toBeDisabled();
  await expect(page.locator('textarea[name=":question_1_custom"]')).toHaveValue("Sunrise");
  deliver!();
  await expect(desktop.getByText("Report accept " + payload)).toBeVisible();
  await expect(send).toHaveCount(0);
  expect(attempts).toEqual([payload, payload, payload]);
});
