import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";

const prompt = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });

async function replaceComposition(web: Page, desktop: Page) {
  const session = await web.context().newCDPSession(web);
  try {
    for (const text of ["旧案", "新案"]) {
      await prompt(web).press("ControlOrMeta+a");
      await session.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await session.send("Input.insertText", { text });
      await expect(prompt(desktop)).toHaveValue(text);
    }
  } finally {
    await session.detach();
  }
}

test.describe("Shared draft history", () => {
  test.use({ ignoreHTTPSErrors: true, hasTouch: true });

  test("Undo cannot append discarded IME text to a phone edit", async ({
    context,
    page: web,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 320, height: 720 });
    const { desktop } = await pairPhone(phone);

    await web.reload();
    const input = prompt(web);
    await expect(input).toHaveValue("");
    await replaceComposition(web, desktop);
    await expect(prompt(phone)).toHaveValue("新案");
    const attach = button(web, "Attach");
    await attach.focus();
    await prompt(phone).fill("Phone update");
    for (const page of [web, desktop, phone])
      await expect(prompt(page)).toHaveValue("Phone update");
    await expect(attach).toBeFocused();
    await input.press("ControlOrMeta+z");
    expect(await input.inputValue()).toBe("Phone update");
    await web.reload();
    for (const page of [web, desktop, phone])
      await expect(prompt(page)).toHaveValue("Phone update");
    await expect(web.locator(".message.user")).toHaveCount(0);
  });
});

test("Redo cannot replay an undone composition over a synced draft", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = prompt(web);
  await replaceComposition(web, desktop);
  await input.press("ControlOrMeta+z");
  await expect(prompt(desktop)).toHaveValue("旧案");
  await prompt(desktop).fill("Desktop update");
  await expect(input).toHaveValue("Desktop update");
  await expect(input).toBeFocused();
  await web.keyboard.press("ControlOrMeta+Shift+z");
  expect(await input.inputValue()).toBe("Desktop update");
  // Test one new undo step after the remote edit. Continuous typing has a separate test.
  await web.keyboard.insertText(" with edits");
  await expect(prompt(desktop)).toHaveValue("Desktop update with edits");
  await web.keyboard.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("Desktop update");
  await expect(prompt(desktop)).toHaveValue("Desktop update");
  await web.keyboard.press("ControlOrMeta+Shift+z");
  expect(await input.inputValue()).toBe("Desktop update with edits");
  await expect(prompt(desktop)).toHaveValue("Desktop update with edits");
  await web.reload();
  await expect(input).toHaveValue("Desktop update with edits");
});

test("Stash restoration starts a new Undo history", async ({ workspace, page: web }) => {
  const desktop = await workspace.open(peer);
  const input = prompt(web);
  await input.fill("Saved");
  await expect(prompt(desktop)).toHaveValue("Saved");
  await button(web, "Attach").click();
  await web.getByRole("menuitem", { name: "Stash", exact: true }).click();
  await button(web, "Stash text").click();
  await expect(input).toHaveValue("");
  await button(web, "Close prompt panel").click();
  await replaceComposition(web, desktop);
  await button(web, "Attach").click();
  await web.getByRole("menuitem", { name: "Stash, 1 saved", exact: true }).click();
  const add = button(web, "Add to draft, prompt 1");
  await expect(add).toHaveAccessibleDescription("Saved");
  await add.click();
  await expect(input).toHaveValue("新案\n\nSaved");
  await input.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("新案\n\nSaved");
  await expect(prompt(desktop)).toHaveValue("新案\n\nSaved");
});

test("Undo cannot restore a discarded composition after Send", async ({ workspace, page: web }) => {
  const desktop = await workspace.open(peer);
  const input = prompt(web);
  await replaceComposition(web, desktop);
  await input.press("Enter");
  await expect(desktop.getByText("Received: 新案")).toBeVisible();
  await expect(input).toHaveValue("");
  await input.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("");
  await expect(prompt(desktop)).toHaveValue("");
});

for (const focus of ["Message", "Attach"])
  test(
    "a delayed Send keeps the next draft and selection with focus on " + focus,
    async ({ workspace, page: web }) => {
      let paused = false;
      const held: (() => void)[] = [];
      await web.routeWebSocket("**/client", (socket) => {
        const server = socket.connectToServer();
        server.onMessage((frame) => {
          if (paused) held.push(() => socket.send(frame));
          else socket.send(frame);
        });
      });
      const desktop = await workspace.open(peer);
      const input = prompt(web);
      await input.fill("First message");
      await expect(prompt(desktop)).toHaveValue("First message");
      paused = true;
      await input.press("Enter");
      await expect(desktop.getByText("Received: First message")).toBeVisible();
      await input.press("ControlOrMeta+a");
      await web.keyboard.insertText("Next draft");
      await input.press("Shift+ArrowLeft");
      if (focus === "Attach") await button(web, "Attach").focus();
      paused = false;
      for (const deliver of held) deliver();
      await expect(web.getByText("Received: First message")).toBeVisible();
      await expect(prompt(desktop)).toHaveValue("Next draft");
      await expect(focus === "Attach" ? button(web, "Attach") : input).toBeFocused();
      if (focus === "Attach") await input.focus();
      await web.keyboard.press("ControlOrMeta+z");
      expect(await input.inputValue()).toBe("Next draft");
      await web.keyboard.type("t!");
      await expect(prompt(desktop)).toHaveValue("Next draft!");
    },
  );

test("Undo stays in the current thread", async ({ workspace, page: web }) => {
  const desktop = await workspace.open(peer);
  const input = prompt(web);
  await replaceComposition(web, desktop);
  await button(web, "New thread in No Project").click();
  await expect(input).toHaveValue("");
  await input.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("");
  await expect(prompt(desktop)).toHaveValue("新案");
});

test("Enter ranks command and skill names ahead of descriptions", async ({ workspace }) => {
  const page = await workspace.open(peer, { TUKI_TEST_COMPLETIONS: "1" });
  const input = prompt(page);
  await input.fill("hello");
  await input.press("Enter");
  await expect(page.getByText("Received: hello")).toBeVisible();
  await input.fill("/compact");
  await expect(page.getByRole("option")).toHaveCount(4);
  expect(await page.getByRole("option").allTextContents()).toEqual([
    "/compactexact",
    "/compact-allprefix",
    "/precompactcontains",
    "/handoffcompact context",
  ]);
  for (const command of ["/compact", "$explain"]) {
    await input.fill(command);
    await input.press("Enter");
    expect(await input.inputValue()).toBe(command + " ");
    await input.press("Enter");
    await expect(page.getByText("Received: " + command)).toBeVisible();
  }
});

for (const text of ["fix #7", "cost $5", "ask @missing-file"]) {
  test("Enter sends literal " + text + " once", async ({ workspace }) => {
    const page = await workspace.open(peer);
    const input = prompt(page);
    await input.fill(text);
    await expect(page.locator(".slash")).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("Enter");
    await expect(page.getByText("Received: " + text, { exact: true })).toBeVisible({
      timeout: 5000,
    });
    await expect(page.locator(".message.user")).toHaveCount(1);
    await expect(input).toHaveValue("");
  });
}

test("Undo groups continuous typing", async ({ workspace }) => {
  const page = await workspace.open(peer);
  const input = prompt(page);
  await input.pressSequentially("alpha beta gamma");
  await input.press("ControlOrMeta+z");
  expect(await input.inputValue()).toBe("");
});

for (const action of ["Reuse prompt", "Quote", "file"]) {
  test("Undo restores the draft after " + action, async ({ workspace, page: web }) => {
    const page = await workspace.open(peer);
    await writeFile(join(workspace.dir, "orchid.txt"), "sample");
    const input = prompt(page);
    await input.fill("hello");
    await input.press("Enter");
    await expect(page.getByText("Received: hello")).toBeVisible();
    const draft = action === "file" ? "my draft @orch" : "my draft";
    await input.pressSequentially(draft);
    if (action === "file") {
      await page.getByRole("option", { name: /orchid.txt/ }).click();
    } else {
      if (action === "Quote") {
        await expect(page.locator(".message.agent .prose p")).toHaveText("Received: hello");
        await page
          .locator(".message.agent .prose p")
          .evaluate((el) => window.getSelection()!.selectAllChildren(el));
      } else await page.locator(".message.user").hover();
      await page.getByRole("button", { name: action, exact: true }).click();
    }
    const changed = await input.inputValue();
    expect(changed).toContain(action === "file" ? "orchid.txt" : "hello");
    await input.press("ControlOrMeta+z");
    expect(await input.inputValue()).toBe(draft);
    await expect(prompt(web)).toHaveValue(draft);
  });
}
