import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { type AddressInfo } from "node:net";
import { once } from "node:events";
import { createServer } from "node:http";
import { browserFlow } from "../../../../e2e/fixtures/browser-flow.ts";

test("agent previews, offline inline scripts, saved visual, Markdown and usage", async ({
  desktop: { page, button, send },
}) => {
  await send("visual");
  await expect(page.getByText("Published.", { exact: true })).toBeVisible();
  await expect(page.locator(".tuki-browser")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+b");
  await expect(page.locator(".tuki-browser")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Build report", exact: true })).toBeVisible();
  const frame = page.frameLocator('iframe[title="Build report"]');
  await page.screenshot({ path: test.info().outputPath("visual.png") });
  await expect(frame.locator("body")).toHaveAttribute("data-blocked", "yes");
  await expect(frame.locator("#result")).toHaveText("undefined undefined");
  await frame.getByText("Inspect").click();
  await expect(frame.getByText("Selected")).toBeVisible();
  await button("Close panel").click();
  await page.reload();
  await expect(frame.getByText("Build report")).toBeVisible();
  await page
    .locator(".fenced")
    .filter({ has: button("Run HTML") })
    .hover();
  await button("Run HTML").click();
  await expect(page.getByText("Offline preview")).toBeVisible();
  await button("Close panel").click();
  await page.keyboard.press("Control+u");
  await expect(page.getByRole("heading", { name: "Usage", exact: true })).toBeVisible();
  await expect(page.getByText("35% used", { exact: true })).toBeVisible();
  await expect(page.getByText(/Resets in/)).toBeVisible();
  await expect(page.getByRole("slider", { name: "Explore limit by time" })).toHaveAttribute(
    "aria-valuetext",
    /35% used/,
  );
  await expect(page.getByRole("dialog", { name: "Usage" }).getByRole("table")).toHaveCount(0);
  await button("Close usage").hover();
  const hint = page.locator("dialog[open]").getByRole("tooltip");
  await expect(hint).toHaveText("Close usage (Esc)");
  await expect(hint).toBeInViewport();
  await hint.hover({ timeout: 2500 });
  await page.keyboard.press("Escape");
  await expect(hint).toHaveCount(0);
  await expect(button("Close usage")).toBeVisible();
  await page.keyboard.press("Escape");
  await send("web");
  await expect(page.getByText("Agent web access blocked")).toBeVisible();
});

test("web navigation, search, isolation and interrupted loading", ({ desktop: { page, app } }) =>
  browserFlow(page, app));

test("MCP controls only the agent's own tabs and revocation cancels a pending read", async ({
  desktop: { page, button, send, app },
}) => {
  const fixture = createServer((req, res) => {
    if (req.url === "/hold") return;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(
      "<input><button onclick=\"document.body.innerText=document.querySelector('input').value\">Submit</button>",
    );
  });
  fixture.listen(0, "127.0.0.1");
  await once(fixture, "listening");
  const url = "http://127.0.0.1:" + (fixture.address() as AddressInfo).port;
  try {
    await page.keyboard.press("Control+t");
    await expect(page.getByLabel("Browser address")).toBeVisible();
    await button("Add tab").click();
    await page.getByRole("menuitem", { name: "Thread details" }).click();
    const access = page.getByLabel("Browser control for this session");
    await access.click();
    await expect(access).toBeChecked();
    await page.locator(".panel-tab[data-page]").first().click();
    const address = page.getByLabel("Browser address");
    await address.fill(url + "/mine");
    await address.press("Enter");
    await expect(button("Reload")).toBeEnabled();
    await send("browse " + url);
    await expect(page.getByText("Prior tabs 0. Result Edited")).toBeVisible();
    await expect(address).toHaveValue(url + "/mine");
    const agentTabs = page.locator(".panel-tab[data-page][data-agent=true]");
    await agentTabs.first().click();
    async function desktopWidth() {
      return app.evaluate(({ BrowserWindow, WebContentsView }) => {
        const child = BrowserWindow.getAllWindows()[0]!.contentView.children.find((c) =>
          c.getVisible(),
        );
        if (child instanceof WebContentsView)
          return child.webContents.executeJavaScript("innerWidth");
      });
    }
    await button("Use phone width").click();
    await button("Use full width").click();
    await expect.poll(desktopWidth).toBeGreaterThan(390);
    await send("browse " + url + "/hold");
    await expect(agentTabs).toHaveCount(2);
    await agentTabs.last().click();
    await expect(page.getByLabel("Browser address")).toHaveValue(url + "/hold");
    await page.getByRole("tab", { name: "Thread details" }).click();
    await access.click();
    await expect(access).not.toBeChecked();
    await agentTabs.last().click();
    await expect(page.getByText("Snapshot denied")).toBeVisible();
    await button("Stop loading").click();
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
});
