import { expect, type Page } from "@playwright/test";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true });

for (const viewer of ["phone", "web", "web after removal"])
  test(`a delayed ${viewer} must review the changed queue before resuming`, async ({
    workspace,
    pairPhone,
    page,
  }) => {
    let delay = false;
    const held: (() => void)[] = [];
    let attempts = 0;
    await page.routeWebSocket("**/client", (socket) => {
      const server = socket.connectToServer();
      socket.onMessage((frame) => {
        if (JSON.parse(String(frame)).command?.action?.type === "resumeQueue") attempts++;
        server.send(frame);
      });
      server.onMessage((frame) => {
        if (delay) held.push(() => socket.send(frame));
        else socket.send(frame);
      });
    });
    const phone = viewer === "phone";
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    const desktop = phone ? (await pairPhone(page)).desktop : await workspace.open("agent.ts");
    const rows = (p: Page) => p.locator(".prompt-queue .row span");
    const message = desktop.getByRole("textbox", { name: "Message", exact: true });
    async function send(text: string) {
      await message.fill(text);
      await message.press("Enter");
      await expect(message).toHaveValue("");
    }
    const original = ["Plan A via lake", "Plan C reserve"] as const;
    const reviewed = phone ? ["Plan B via canyon", "Plan C reserve"] : [...original].reverse();

    await send("approval");
    await expect(button(desktop, "Allow once")).toBeVisible();
    await send(original[0]);
    await send(original[1]);
    await expect(rows(desktop)).toHaveText(original);
    await button(desktop, "Stop").click();
    const resume = button(page, "Resume queue");
    await expect(resume).toBeVisible();
    await expect(rows(page)).toHaveText(original);
    delay = true;
    const first = desktop.locator(".prompt-queue .row").first();
    if (phone) {
      await first.getByLabel(/^Edit queued prompt/).click();
      await desktop.getByLabel("Queued message", { exact: true }).fill(reviewed[0]!);
      await button(desktop, "Save edit").click();
    } else if (viewer === "web after removal") {
      await first.getByLabel(/^Remove queued prompt/).click();
      await expect(rows(desktop)).toHaveText([original[1]]);
      await first.getByLabel(/^Remove queued prompt/).click();
    } else await first.getByLabel(/^Move down/).click();
    await expect(rows(desktop)).toHaveText(viewer === "web after removal" ? [] : reviewed);
    await expect(rows(page)).toHaveText(original);
    await resume.click();
    await expect.poll(() => attempts).toBe(1);
    delay = false;
    for (const deliver of held) deliver();
    const warning = page.getByRole("alert").filter({ hasText: "The queue changed" });
    await expect(warning).toBeInViewport();
    if (viewer === "web after removal") {
      await expect(resume).toBeHidden();
      await warning.getByRole("button", { name: "Dismiss" }).click();
      await expect(warning).toBeHidden();
      expect(attempts).toBe(1);
      return;
    }
    await expect(resume).toBeInViewport();
    await expect(rows(page)).toHaveText(reviewed);
    await expect(button(desktop, "Resume queue")).toBeVisible();
    expect(attempts).toBe(1);
    await resume.click();
    const replies = reviewed.map((text) => "Received: " + text);
    for (const p of [desktop, page])
      await expect(p.locator(".message.agent .prose").filter({ hasText: "Received:" })).toHaveText(
        replies,
      );
    await expect(warning).toBeHidden();
    expect(attempts).toBe(2);
  });
