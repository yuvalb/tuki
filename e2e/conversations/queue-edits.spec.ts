import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const editor = (page: Page) => page.getByRole("textbox", { name: "Queued message", exact: true });
const messages = (page: Page) => page.locator(".queue-summary span");
async function edit(page: Page, text: string) {
  await page
    .getByRole("button", { name: /^Edit queued prompt/ })
    .first()
    .click();
  await expect(editor(page)).toHaveValue("First revised");
  await editor(page).fill(text);
}

test("a remounted queue saves by item and waits for its own acknowledgement", async ({
  workspace,
  page: web,
}) => {
  const reply = Promise.withResolvers<() => void>();
  await web.routeWebSocket("**/*", (socket) => {
    const server = socket.connectToServer();
    let saving: number | undefined;
    socket.onMessage((frame) => {
      const { id, command } = JSON.parse(String(frame));
      if (command?.action?.type === "editQueued") saving = id;
      server.send(frame);
    });
    server.onMessage((frame) => {
      if (saving !== undefined && JSON.parse(String(frame)).id === saving)
        reply.resolve(() => socket.send(frame));
      else socket.send(frame);
    });
  });
  const desktop = await workspace.open(peer);
  for (const text of ["approval", "First revised", "Leave alone"]) {
    await prompt(desktop).fill(text);
    if (text === "First revised") {
      await desktop.locator('.composer input[type="file"]').setInputFiles({
        name: "Trail.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Map"),
      });
      await expect(button(desktop, "Remove attachment, Trail.txt")).toBeVisible();
    }
    await prompt(desktop).press("Enter");
    await expect(prompt(desktop)).toHaveValue("");
    await expect(button(web, "Allow once")).toBeVisible();
  }
  await expect(messages(web)).toHaveText(["First revised", "Leave alone"]);
  await edit(web, "New version");
  const revisit = async () => {
    await button(web, "Thread menu").click();
    await web.getByRole("menuitem", { name: "Continue in new thread" }).click();
    await web.getByRole("button", { name: /^Open parent thread,/ }).click();
    await expect(editor(web)).toHaveValue("New version");
  };
  await desktop
    .getByRole("button", { name: /^Run next/ })
    .last()
    .click();
  await expect(messages(web)).toHaveText(["Leave alone", "First revised"]);
  await revisit();
  await expect(web.locator(".queue-edit .queue-files")).toHaveText(
    "Trail.txt · text/plain · 3 bytes",
  );
  await button(web, "Unsaved edits").click();
  const discard = (title: string) =>
    button(web, "Discard local copy · Unsaved edits · Queued message · " + title);
  await discard("approval").click();
  const confirmation = web.getByRole("dialog", { name: "Discard changes?" });
  await expect(confirmation).toContainText("Queued message · approval");
  await button(desktop, "Thread menu").click();
  await desktop.getByRole("menuitem", { name: "Rename thread", exact: true }).click();
  const title = desktop.getByLabel("Thread title", { exact: true });
  await title.fill("Trail review");
  await title.press("Enter");
  await expect(confirmation).toHaveCount(0);
  await expect(web.getByRole("textbox", { name: "Queued message · Trail review" })).toHaveValue(
    "New version",
  );
  await button(web, "Close").click();
  await button(web, "Save edit").click();
  const acknowledge = await reply.promise;
  await expect(messages(desktop)).toHaveText(["Leave alone", "New version"]);
  await button(desktop, "Review queued prompt 2, New version Trail.txt").click();
  await expect(desktop.locator(".queue-details .queue-files")).toHaveText(
    "Trail.txt · text/plain · 3 bytes",
  );
  await revisit();
  await expect(editor(web)).toBeDisabled();
  await expect(button(web, "Cancel edit")).toBeDisabled();
  await button(web, "Unsaved edits").click();
  await expect(discard("Trail review")).toBeDisabled();
  await button(web, "Close").click();
  acknowledge();
  await expect(editor(web)).toHaveCount(0);
  await expect(button(web, "Unsaved edits")).toHaveCount(0);
  await expect(messages(web)).toHaveText(["Leave alone", "New version"]);
});

test("queued edits stay private across thread changes and a remote agent switch", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 800 });
  const { desktop } = await pairPhone(phone);

  const send = async (text: string) => {
    await prompt(desktop).fill(text);
    await prompt(desktop).press("Enter");
    await expect(prompt(desktop)).toHaveValue("");
  };
  await send("approval");
  await expect(button(desktop, "Allow once")).toBeVisible();
  await send("First draft");
  await expect(messages(web)).toHaveText(["First draft"]);
  await send("Leave alone");
  await expect(messages(web)).toHaveText(["First draft", "Leave alone"]);
  await prompt(desktop).fill("Main scratchpad");
  await web
    .getByRole("button", { name: /^Edit queued prompt/ })
    .first()
    .click();
  await expect(editor(web)).toHaveValue("First draft");
  await editor(web).fill("First revised");
  await button(web, "Save edit").click();
  for (const viewer of [desktop, phone, web]) {
    await expect(messages(viewer)).toHaveText(["First revised", "Leave alone"]);
    await expect(prompt(viewer)).toHaveValue("Main scratchpad");
  }

  await edit(desktop, "Desktop only");
  await desktop.keyboard.press("Control+n");
  await expect(prompt(desktop)).toHaveValue("");
  await expect(editor(desktop)).toHaveCount(0);
  await send("Sibling");
  await expect(desktop.getByText("Received: Sibling")).toBeVisible();
  await desktop
    .getByRole("navigation", { name: "Projects" })
    .getByText("approval", { exact: true })
    .click();
  await expect(prompt(desktop)).toHaveValue("Main scratchpad");
  await expect(editor(desktop)).toHaveValue("Desktop only");

  await edit(phone, "Phone only");
  const selectPhone = async (title: RegExp) => {
    await button(phone, "Threads").tap();
    await phone
      .getByRole("navigation", { name: "Threads" })
      .getByRole("button", { name: title })
      .tap();
  };
  await selectPhone(/Sibling/);
  await expect(prompt(phone)).toHaveValue("");
  await expect(editor(phone)).toHaveCount(0);
  await selectPhone(/approval/);
  await expect(prompt(phone)).toHaveValue("Main scratchpad");
  await expect(editor(phone)).toHaveValue("Phone only");

  await web.addStyleTag({ content: ".center .chat { width: 360px; }" });
  await edit(web, "Web only");
  await expect(button(web, "Save edit")).toBeInViewport();
  await button(web, "Thread menu").click();
  await web.getByRole("menuitem", { name: "Continue in new thread" }).click();
  await web.getByRole("button", { name: /^Open parent thread,/ }).click();
  await expect(prompt(web)).toHaveValue("Main scratchpad");
  await expect(editor(web)).toHaveValue("Web only");
  await button(web, "Unsaved edits").click();
  const recovery = web.getByRole("dialog", { name: "Unsaved edits" });
  await expect(recovery.getByRole("textbox", { name: /Queued message.*approval/ })).toHaveValue(
    "Web only",
  );
  await button(web, "Close").click();

  await button(desktop, "Attach").click();
  await desktop.getByRole("menuitem", { name: "Stop", exact: true }).click();
  await expect(button(web, "Resume queue")).toBeVisible();
  await expect(prompt(desktop)).toHaveValue("Main scratchpad");
  await button(web, "Cancel edit").click();
  await expect(button(web, "Unsaved edits")).toHaveCount(0);
  await editor(phone).focus();
  await editor(phone).evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(6, 10));
  await prompt(desktop).focus();
  await button(web, "Select model, Claude Code, Demo").click();
  await web.getByRole("option", { name: "Codex", exact: true }).click();
  await expect(desktop.getByRole("button", { name: /^Select model, Codex/ })).toBeVisible();
  await web.getByRole("option", { name: /Other.*Codex|Codex.*Other/ }).click();
  await button(web, "Done").click();
  await expect(button(desktop, "Select model, Codex, Other")).toBeVisible();
  await expect(phone.getByText("Claude Code → Codex")).toBeVisible();
  await expect(button(phone, "Resume queue")).toBeVisible();
  await expect(editor(web)).toHaveCount(0);
  await expect(button(web, "Unsaved edits")).toHaveCount(0);
  await expect(editor(phone)).toHaveValue("Phone only");
  await expect(editor(desktop)).toHaveValue("Desktop only");
  await expect(prompt(desktop)).toBeFocused();
  await expect(editor(phone)).toBeFocused();
  await phone.keyboard.type("copy");
  await expect(editor(phone)).toHaveValue("Phone copy");
  await expect(prompt(phone)).toHaveValue("Main scratchpad");
  await expect(messages(web)).toHaveText(["First revised", "Leave alone"]);
  await edit(web, "Saved elsewhere");
  await button(web, "Save edit").click();
  for (const viewer of [phone, desktop]) {
    await expect(messages(viewer)).toHaveText(["Saved elsewhere", "Leave alone"]);
    await expect(button(viewer, "Save edit")).toBeDisabled();
    await expect(viewer.getByText(/Copy your edit before closing/)).toBeVisible();
  }
  await web
    .getByRole("button", { name: /^Remove queued prompt/ })
    .first()
    .click();
  await expect(messages(phone)).toHaveText(["Leave alone"]);
  await expect(editor(phone)).toHaveValue("Phone copy");
  await expect(button(phone, "Save edit")).toBeDisabled();
  await selectPhone(/Sibling/);
  await selectPhone(/approval/);
  await expect(editor(phone)).toHaveValue("Phone copy");
  await expect(button(phone, "Save edit")).toBeDisabled();
  await button(phone, "Cancel edit").tap();
  await phone.getByRole("button", { name: /^Edit queued prompt/ }).click();
  await expect(editor(phone)).toHaveValue("Leave alone");
  await expect(prompt(phone)).toHaveValue("Main scratchpad");
  await expect(desktop.locator(".message.user")).toHaveCount(1);

  await editor(phone).fill("Private replacement");
  await expect(button(web, "Unsaved edits")).toHaveCount(0);
  await button(web, "Resume queue").click();
  await expect(messages(phone)).toHaveCount(0);
  await expect(desktop.locator(".message.user").last()).toContainText("Leave alone");
  await expect(editor(phone)).toHaveValue("Private replacement");
  await expect(button(phone, "Save edit")).toBeDisabled();
  await button(desktop, "Settings").click();
  await desktop.getByRole("button", { name: "Clients", exact: true }).click();
  await button(desktop, "Revoke").click();
  await button(desktop, "Confirm revoke").click();
  await expect(phone.getByText("Access was revoked. Pair again to continue.")).toBeVisible();
  await expect(editor(phone)).toHaveCount(0);
  await expect(button(phone, "Unsaved edits")).toHaveCount(0);
});
