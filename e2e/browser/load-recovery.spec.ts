import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";
const composer = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
test.use({ ignoreHTTPSErrors: true });
test("a dropped answer stays readable and Retry fetches it without losing the phone draft", async ({
  page,
  pairPhone,
}) => {
  const { desktop } = await pairPhone(page);

  let requests = 0;
  await page.route("**/assets/Answer-*.js", (route) =>
    ++requests === 1 ? route.abort("connectionreset") : route.continue(),
  );
  await composer(desktop).fill("orchard notes");
  await composer(desktop).press("Enter");
  await expect(button(page, "Retry")).toBeVisible();
  await expect(page.getByText("Received: orchard notes", { exact: true })).toBeVisible();
  await composer(page).fill("Next question");
  await button(page, "Retry").click();
  await expect(page.locator(".message .prose:not(.plain-text)").last()).toContainText(
    "orchard notes",
  );
  expect(requests).toBe(2);
  await expect(composer(page)).toHaveValue("Next question");
  await expect(composer(desktop)).toHaveValue("Next question");
});
for (const panel of ["Browser", "Project activity"]) {
  test(panel + " survives missing assets after an update", async ({ workspace, page }) => {
    await workspace.open(peer);
    await composer(page).fill("Keep this question");
    let failures = 0;
    await page.route("**/assets/**", (route) => {
      failures++;
      return route.fulfill({ status: 404 });
    });
    if (panel === "Browser") await button(page, "Browser").click();
    else
      await page
        .getByRole("button", { name: /Project activity in / })
        .first()
        .click();
    await expect(button(page, "Retry")).toBeVisible();
    const first = failures;
    await button(page, "Retry").click();
    await expect.poll(() => failures).toBeGreaterThan(first);
    await expect(button(page, "Reload")).toBeVisible();
    await expect(button(page, "Settings")).toBeVisible();
    await page.unroute("**/assets/**");
    await Promise.all([page.waitForEvent("load"), button(page, "Reload").click()]);
    await expect(composer(page)).toHaveValue("Keep this question");
  });
}

test("the startup chunk can be retried before React mounts", async ({ workspace, page }) => {
  await workspace.open(peer);
  const chunk = "**/assets/main-*.js";
  await page.route(chunk, (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("Tuki couldn’t load");
  await page.unroute(chunk);
  const fetched = page.waitForResponse(chunk);
  await button(page, "Retry").click();
  expect((await fetched).ok()).toBe(true);
  await expect(composer(page)).toBeVisible();
});
test("a render exception leaves the composer usable and blocks reload while offline", async ({
  page,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await page.route("**/assets/BrowserPanel-*.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export function BrowserPanel(){throw Error('test detail')}",
    }),
  );
  await button(page, "Browser").click();
  await expect(page.locator(".load-failure")).toContainText(
    "Something went wrong displaying this view.",
  );
  await expect(page.locator("body")).not.toContainText("test detail");
  await page.context().setOffline(true);
  await composer(page).fill("Keep me offline");
  await button(page, "Reload").click();
  await expect(page.locator(".load-failure")).toContainText("wait for drafts to sync");
  await expect(composer(page)).toHaveValue("Keep me offline");
  await page.context().setOffline(false);
  await expect(composer(desktop)).toHaveValue("Keep me offline");
});
