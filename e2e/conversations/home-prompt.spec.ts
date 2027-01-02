import { expect, type Page } from "@playwright/test";
import { basename } from "node:path";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

test.use({ ignoreHTTPSErrors: true, trace: "off" });

const text = "Check the tide tables\nCompare the morning crossings.";
const prompt = (page: Page) => page.getByRole("textbox", { name: "New prompt" });
const project = (page: Page) => page.getByRole("combobox", { name: "Project", exact: true });
const edits = (page: Page) => button(page, "Unsaved edits");
const canLeave = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

async function toggleHome(desktop: Page, enabled: boolean) {
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Lab", exact: true }).click();
  const home = desktop.getByRole("switch", { name: "Home", exact: true });
  await home.click();
  await expect(home).toBeChecked({ checked: enabled });
  await desktop.keyboard.press("Escape");
}

async function cancelReload(page: Page) {
  const warning = page.waitForEvent("dialog", { timeout: 3500 }).then(async (dialog) => {
    await dialog.dismiss();
    return dialog.type();
  });
  void page.reload().catch(() => {});
  expect(await warning).toBe("beforeunload");
}

test("Home warns on reload until the prompt reaches the new thread", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await toggleHome(desktop, true);
  await button(page, "Home").click();
  await project(page).selectOption("");
  expect(await canLeave(page)).toBe(true);
  await button(page, "Back to chat").click();
  await button(page, "Home").click();
  await expect(project(page)).toHaveValue("");
  await prompt(page).click();
  await prompt(page).fill(text);
  await project(page).selectOption({ label: basename(workspace.dir) });
  await cancelReload(page);
  await expect(prompt(page)).toHaveValue(text);
  await expect(project(page).locator("option:checked")).toHaveText(basename(workspace.dir));
  await project(page).selectOption("");
  await button(page, "Back to chat").click();
  await cancelReload(page);
  await button(page, "Home").click();
  await expect(project(page)).toHaveValue("");
  await expect(prompt(page)).toHaveValue(text);
  await prompt(page).clear();
  await expect(edits(page)).toHaveCount(0);
  expect(await canLeave(page)).toBe(true);
  await prompt(page).fill(text);
  await button(page, "Open thread").click();
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await expect(message).toHaveValue(text);
  await expect(edits(page)).toHaveCount(0);
  expect(await canLeave(page)).toBe(true);
  await page.reload();
  await expect(message).toHaveValue(text);
  await expect(page.locator(".center .message.user")).toHaveCount(0);
  await button(page, "Home").click();
  await expect(prompt(page)).toHaveValue("");
});

test("a hidden or disabled Home leaves a private copy until confirmed discard", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  await toggleHome(desktop, true);
  const unexpected: string[] = [];
  let frames = 0;
  page.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      frames++;
      if (
        /morning crossings|"openHomeDraft"|"newThread"|"newScratch"|"submit"/.test(String(payload))
      )
        unexpected.push("sent");
    });
  });
  await page.reload();
  await button(page, "Home").click();
  await prompt(page).fill(text);
  await project(page).selectOption("");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    "morning crossings",
  );
  await button(desktop, "Home").click();
  await expect(prompt(desktop)).toHaveValue("");
  await expect(edits(desktop)).toHaveCount(0);
  await button(desktop, "Customize Home").click();
  await button(desktop, "Hide New prompt").click();
  await button(desktop, "Done").click();
  await expect(prompt(page)).toHaveCount(0);
  await cancelReload(page);
  await button(desktop, "Back to chat").click();
  await toggleHome(desktop, false);
  await expect(button(page, "Home")).toHaveCount(0);
  await edits(page).click();
  const copy = page.getByRole("textbox", { name: "Home prompt · No Project" });
  await expect(copy).toHaveValue(text);
  const discard = button(page, "Discard local copy · Unsaved edits · Home prompt · No Project");
  await discard.click();
  await expect(page.getByRole("dialog", { name: "Discard changes?" })).toContainText(
    "Unsaved edits · Home prompt · No Project",
  );
  await button(page, "Keep editing").click();
  await expect(copy).toHaveValue(text);
  expect(await canLeave(page)).toBe(false);
  await button(page, "Close").click();
  await toggleHome(desktop, true);
  await button(desktop, "Home").click();
  await button(desktop, "Customize Home").click();
  await button(desktop, "Show New prompt").click();
  await button(desktop, "Done").click();
  await button(page, "Home").click();
  await expect(prompt(page)).toHaveValue(text);
  await expect(project(page)).toHaveValue("");
  await edits(page).click();
  await discard.click();
  await button(page, "Discard changes").click();
  await expect(edits(page)).toHaveCount(0);
  expect(await canLeave(page)).toBe(true);
  await expect(prompt(page)).toHaveValue("");
  expect(frames).toBeGreaterThan(0);
  expect(unexpected).toEqual([]);
});

test("a pending or rejected open keeps the Home copy", async ({ workspace, page }) => {
  const reject = Promise.withResolvers<() => void>();
  let attempts = 0;
  await page.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      const { command, id } = JSON.parse(String(frame));
      if (command?.type !== "openHomeDraft") return server.send(frame);
      if (++attempts === 1)
        reject.resolve(() => socket.send(JSON.stringify({ id, error: "Project closed." })));
      else socket.send(JSON.stringify({ id, value: null }));
    });
  });
  const desktop = await workspace.open(peer);
  await toggleHome(desktop, true);
  await button(page, "Home").click();
  await prompt(page).fill(text);
  await button(page, "Open thread").click();
  const fail = await reject.promise;
  await button(page, "Back to chat").click();
  await edits(page).click();
  await expect(
    page.getByRole("textbox", { name: "Home prompt · " + basename(workspace.dir) }),
  ).toHaveValue(text);
  const discard = button(
    page,
    "Discard local copy · Unsaved edits · Home prompt · " + basename(workspace.dir),
  );
  await expect(discard).toBeDisabled();
  expect(await canLeave(page)).toBe(false);
  fail();
  await expect(discard).toBeEnabled();
  await button(page, "Close").click();
  await button(page, "Home").click();
  await expect(page.getByRole("alert")).toHaveText("Project closed.");
  await cancelReload(page);
  await expect(prompt(page)).toHaveValue(text);
  await button(page, "Open thread").click();
  await expect(page.getByRole("alert")).toContainText("couldn’t confirm");
  await expect(button(page, "Retry opening")).toBeEnabled();
  await expect(prompt(page)).toHaveValue(text);
  expect(await canLeave(page)).toBe(false);
  expect(attempts).toBe(2);
  await prompt(page).clear();
});

test("paired Home warns on touch reload and drops private text on revocation", async ({
  pairPhone,
  isolatedPhone: phone,
}) => {
  const { desktop } = await pairPhone(phone);

  await toggleHome(desktop, true);
  await button(phone, "Threads").tap();
  await button(phone, "Home").tap();
  await prompt(phone).tap();
  await prompt(phone).fill(text);
  await project(phone).selectOption("");
  await cancelReload(phone);
  await expect(prompt(phone)).toHaveValue(text);
  await expect(project(phone)).toHaveValue("");
  await button(phone, "Back to chat").tap();
  await button(phone, "Threads").tap();
  await edits(phone).tap();
  await expect(phone.getByRole("textbox", { name: "Home prompt · No Project" })).toHaveValue(text);
  await button(desktop, "Settings").click();
  await desktop.getByRole("button", { name: "Clients", exact: true }).click();
  await button(desktop, "Revoke").click();
  await button(desktop, "Confirm revoke").click();
  await expect(phone.getByText("Access was revoked. Pair again to continue.")).toBeVisible();
  expect(await canLeave(phone)).toBe(true);
  await expect(edits(phone)).toHaveCount(0);
});
