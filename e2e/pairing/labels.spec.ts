import { expect } from "@playwright/test";
import { test } from "../fixtures/scripted-workspace.ts";
import { button, openPhone } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true });

test("apply a label from the paired phone and keep search words together", async ({
  workspace,
  page: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 640 });
  const { desktop, close } = await openPhone(workspace, phone);
  try {
    const prompt = desktop.getByRole("textbox", { name: "Message", exact: true });
    await prompt.fill("Review release checks");
    await prompt.press("Enter");
    await expect(desktop.getByText("Received: Review release checks")).toBeVisible();
    await button(desktop, "Thread menu").click();
    await desktop.getByRole("menuitem", { name: "Labels…" }).click();
    const picker = desktop.getByRole("dialog", { name: "Labels" });
    await picker.getByRole("searchbox").fill("CI");
    await picker.getByRole("button", { name: "Create “CI”" }).click();
    const ci = picker.getByRole("checkbox", { name: "CI" });
    await expect(ci).toBeChecked();
    await ci.click();
    await expect(ci).not.toBeChecked();
    await picker.getByText("Done").click();

    await button(phone, "Thread options").click();
    await button(phone, "Labels…").click();
    const mobile = phone.getByRole("dialog", { name: "Labels" });
    await expect(mobile.getByText(/Choose more threads/)).toHaveCount(0);
    await mobile.getByRole("checkbox", { name: "CI" }).click();
    await expect(desktop.getByRole("img", { name: "Labels: CI" })).toBeVisible();
    await mobile.getByText("Done").click();
    await button(phone, "Back to chat").click();
    await button(phone, "Threads").click();
    const search = phone.getByRole("searchbox", { name: "Search threads" });
    const row = phone.locator(".phone-threads button").filter({ hasText: "Review release checks" });
    await search.fill("no:label");
    await expect(row).toHaveCount(0);
    await search.fill("release label:CI checks");
    await expect(row).toBeVisible();
    await button(phone, "Clear filters").click();
    await expect(search).toHaveValue("release checks");
    await expect(row).toBeVisible();
  } finally {
    await close();
  }
});
