import { test } from "../../../../e2e/fixtures/desktop.ts";
import { expect } from "@playwright/test";
import { startAgent } from "../../../../e2e/fixtures/scripted-workspace.ts";

test("with automatic connection off, restarting shows the last confirmed model without live controls", async ({
  desktop,
}) => {
  await desktop.send("Remember the model");
  await expect(desktop.page.getByText("Received: Remember the model")).toBeVisible();
  // A restart continues an unfinished turn and connects the agent again.
  await expect(desktop.button("Send message")).toBeVisible();
  await desktop.relaunch();
  await expect(desktop.button("Select model, Claude Code, Demo")).toBeVisible();
  await desktop.button("Select model, Claude Code, Demo").click();
  await expect(desktop.page.getByRole("option", { name: /Start session$/ })).toBeVisible();
});

test.use({ registryAgent: true });

test("registry agent works across defaults, skills, subthreads, reconnect and disabling", async ({
  desktop: { page, workspace, button, prompt, send, threadAction },
}) => {
  await button(/^Select model,/).click();
  await page.getByRole("option", { name: "Demo ACP", exact: true }).click();
  await expect(button("Select model, Demo ACP, Demo")).toBeVisible();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await expect(button("Select model, Claude Code, Demo")).toBeVisible();
  await expect(button("Manage providers")).toHaveCount(0);
  await page.getByPlaceholder("Search models").fill("missing agent");
  await expect(page.getByText("No matching models")).toBeVisible();
  await expect(button("Manage providers")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".message.user")).toHaveCount(0);
  await page.keyboard.press("Control+Comma");
  await button("Providers & accounts").click();
  await expect(page.getByRole("region", { name: "Demo ACP", exact: true })).toBeVisible();
  await button("Projects").click();
  await expect(page.locator(".project-rename").first()).toHaveAttribute("title", workspace);
  await button("Threads").click();
  await page.locator("#model-scope").selectOption(workspace);
  await button("Default model").click();
  await page.getByRole("option", { name: "Demo ACP", exact: true }).click();
  await expect(button("Default model")).toHaveText("Demo ACP · Agent default");
  await page.keyboard.press("Escape");
  await button("New thread in workspace").click();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Demo ACP/);
  await send("registry question");
  await expect(page.getByText("Received: registry question")).toBeVisible();
  await prompt().fill("$ex");
  await page.getByRole("option", { name: /\$explain/ }).click();
  await expect(prompt()).toHaveValue("$explain ");
  await threadAction("New subthread");
  await expect(button(/^Open parent thread, .+/)).toBeVisible();
  await expect(button(/^Select model,/)).toHaveAccessibleName(/Demo ACP/);
  await button(/^Open parent thread, .+/).click();
  await expect(prompt()).toHaveValue("$explain ");
  await page.reload();
  await send("identify");
  await expect(page.getByText("Session test-session")).toBeVisible();
  await expect(button("Send message")).toBeVisible();
  await page.keyboard.press("Control+Comma");
  await button("Providers & accounts").click();
  await button("Demo ACP options").click();
  await page.getByRole("menuitem", { name: "Disable" }).click();
  await expect(button("Enable")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Received: registry question")).toBeVisible();
  await button(/^Select model,/).click();
  await expect(page.getByRole("option", { name: "Demo ACP Disabled" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("Escape");
  await send("disabled agent");
  await expect(prompt()).toHaveValue("disabled agent");
  await expect(button("Send message")).toBeDisabled();
  await expect(page.getByText(/Enable this agent to continue/)).toBeVisible();
  await page.keyboard.press("Control+Comma");
  await button("Providers & accounts").click();
  await button("Enable").click();
  await expect(button("Demo ACP options")).toBeVisible();
  await page.keyboard.press("Escape");
  await startAgent(page);
  await expect(button(/^Select model, .+, Demo$/)).toBeVisible();
});
