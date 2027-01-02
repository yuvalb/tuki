import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";
import { button, test } from "../fixtures/phone-browser.ts";
import { startAgent } from "../fixtures/scripted-workspace.ts";

test.use({ ignoreHTTPSErrors: true });
const sentence = "What have we done so far?";
const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const sent = (page: Page, text: string) => page.locator(".message.user").filter({ hasText: text });

async function enable(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Pinned phrases" }).click();
  await expect(page.getByRole("switch", { name: "Pinned phrases" })).toBeChecked();
  await page.keyboard.press("Escape");
}
const phrase = (page: Page, text: string) =>
  page
    .getByRole("group", { name: "Pinned phrases" })
    .getByRole("button", { name: text, exact: true });
async function pin(page: Page, text: string, icon: string | undefined, key: string) {
  await page.getByRole("button", { name: /^(Pin a phrase|Manage pinned phrases)$/ }).click();
  const form = page.getByRole("dialog", { name: "Pinned phrases" });
  const create = form.getByRole("button", { name: "New phrase" });
  if (await create.isVisible()) await create.click();
  const save = form.getByRole("button", { name: "Pin phrase" });
  // A new thread leaves little room above the message box.
  await expect(save).toBeInViewport({ ratio: 1 });
  await form.getByLabel("Phrase", { exact: true }).fill(text);
  if (icon) {
    await form.getByRole("button", { name: "Icon: Message square" }).click();
    const picker = page.getByRole("dialog", { name: "Choose an icon" });
    await picker.getByRole("radio", { name: "Blue" }).click();
    await picker.getByRole("combobox").fill(icon);
    // The grid appears once the full set has loaded.
    await expect(picker.getByRole("status")).toHaveText(/^\d+ icons?$/);
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(form).toBeVisible();
  }
  await form.getByLabel("Shortcut").selectOption(key);
  await save.click();
  await expect(create).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);
}

test("pinned phrases send, queue and join a draft from the keyboard in Electron and web", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await desktop.keyboard.press("Alt+1");
  await enable(desktop);
  await pin(desktop, sentence, "history", "1");
  await pin(web, "approval", "banknote", "3");
  for (const page of [desktop, web]) {
    await expect(phrase(page, sentence)).toHaveAttribute("aria-keyshortcuts", "Alt+1");
    // The other viewer loads the full set to draw an icon outside the bundled ones.
    await expect(phrase(page, "approval").locator("svg")).toHaveClass(/lucide-banknote/);
    await expect(phrase(page, sentence).locator("svg")).toHaveCSS("color", "rgb(106, 169, 255)");
  }
  await startAgent(desktop);

  await message(desktop).pressSequentially("Discarded");
  await expect(message(web)).toHaveValue("Discarded");
  await message(desktop).press("ControlOrMeta+a");
  await message(desktop).press("Backspace");
  await expect(message(web)).toHaveValue("");
  await desktop.keyboard.press("Alt+1");
  for (const page of [desktop, web]) await expect(sent(page, sentence)).toHaveCount(1);
  await expect(message(desktop)).toHaveValue("");
  await message(desktop).press("ControlOrMeta+z");
  expect(await message(desktop).inputValue()).toBe("");

  // Text already in the box is never sent or replaced.
  await message(web).fill("First, ");
  await message(web).press("Home");
  await web.keyboard.press("Alt+1");
  await expect(message(web)).toHaveValue(sentence + " First, ");
  await expect(message(desktop)).toHaveValue(sentence + " First, ");
  await message(web).press("ControlOrMeta+z");
  await expect(message(desktop)).toHaveValue("First, ");
  await message(web).press("ControlOrMeta+Shift+z");
  await expect(message(desktop)).toHaveValue(sentence + " First, ");
  await message(desktop).press("End");
  await phrase(desktop, sentence).click();
  await button(desktop, "Insert phrase").click();
  await expect(message(web)).toHaveValue(sentence + " First, " + sentence);
  await message(desktop).press("ControlOrMeta+z");
  await expect(message(web)).toHaveValue(sentence + " First, ");
  await expect(sent(desktop, sentence)).toHaveCount(1);
  await message(web).fill("");
  await expect(message(desktop)).toHaveValue("");

  // The agent waits on an approval, so the next phrase joins the queue.
  await desktop.keyboard.press("Alt+3");
  await expect(button(desktop, "Allow once")).toBeVisible();
  await phrase(web, sentence).click();
  await button(web, "Queue phrase").click();
  await expect(web.locator(".queued").filter({ hasText: sentence })).toBeVisible();
  await expect(sent(desktop, sentence)).toHaveCount(1);
  await button(desktop, "Allow once").click();
  for (const page of [desktop, web]) await expect(sent(page, sentence)).toHaveCount(2);

  // A dialog keeps its keys, and turning the feature off removes the shortcut.
  await button(desktop, "Manage pinned phrases").click();
  await desktop.keyboard.press("Alt+1");
  await desktop.keyboard.press("Escape");
  await enableOff(web);
  await expect(phrase(desktop, sentence)).toHaveCount(0);
  await message(desktop).focus();
  await desktop.keyboard.press("Alt+1");
  await expect(message(desktop)).toHaveValue("");
  await expect(sent(desktop, sentence)).toHaveCount(2);
  await enable(web);
  await desktop.reload();
  await expect(phrase(desktop, sentence)).toBeVisible();
});

const manager = (page: Page) => page.getByRole("dialog", { name: "Pinned phrases" });
const shortcut = (page: Page) => manager(page).getByLabel("Shortcut");
const text = (page: Page) => manager(page).getByRole("textbox", { name: "Phrase" });

async function seed(page: Page, slots: number[]) {
  await enable(page);
  await page.evaluate(async (slots) => {
    for (const slot of slots)
      await window.tuki.remote.request({
        type: "pinPhrase",
        content: { text: "Step " + slot, slot, icon: "star", color: "default" },
      });
  }, slots);
}

test("a claimed shortcut requires an explicit choice even with one free key", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await seed(web, [1, 2, 3, 4, 5, 6, 8]);
  await button(desktop, "Manage pinned phrases").click();
  await button(desktop, "New phrase").click();
  await text(desktop).fill("Shared race 7");
  await shortcut(desktop).selectOption("7");
  await button(desktop, "Icon: Message square").click();
  await desktop.getByRole("gridcell", { name: "Rocket", exact: true }).click();
  await pin(web, "Other user 7", "star", "7");
  const select = shortcut(desktop);
  const save = button(desktop, "Pin phrase");
  await expect(select).toHaveAccessibleDescription(/Choose another shortcut/);
  await expect(select).toHaveValue("7");
  await expect(select).toHaveAttribute("aria-invalid", "true");
  await expect(select.locator("option:checked")).toBeDisabled();
  await expect(save).toBeDisabled();

  await pin(web, "Last slot", "star", "9");
  await expect(select).toHaveAccessibleDescription(/All nine shortcuts/);
  await expect(save).toBeDisabled();
  await button(web, "Manage pinned phrases").click();
  await button(web, "Delete Last slot").click();
  await button(web, "Delete").click();
  await expect(button(web, "Edit Last slot")).toHaveCount(0);
  await button(web, "Close pinned phrases").click();
  await expect(select).toHaveAccessibleDescription(/Choose another shortcut/);
  await expect(save).toBeDisabled();
  await select.press("ArrowDown");
  await expect(select).toHaveValue("9");
  await expect(select).not.toHaveAttribute("aria-invalid", "true");
  await expect(text(desktop)).toHaveValue("Shared race 7");
  await expect(button(desktop, "Icon: Rocket")).toBeVisible();
  await save.click();
  await expect(button(desktop, "New phrase")).toBeVisible();
  await desktop.keyboard.press("Escape");

  await web.reload();
  await expect(phrase(web, "Pinned phrase 7, Other user 7")).toHaveAttribute(
    "aria-keyshortcuts",
    "Alt+7",
  );
  await expect(phrase(web, "Pinned phrase 8, Step 8")).toHaveAttribute(
    "aria-keyshortcuts",
    "Alt+8",
  );
  await expect(phrase(web, "Shared race 7")).toHaveAttribute("aria-keyshortcuts", "Alt+9");
  await expect(phrase(web, "Shared race 7").locator("svg")).toHaveClass(/lucide-rocket/);
  await startAgent(desktop);
  await message(desktop).press("Alt+9");
  await expect(web.locator(".message.user .bubble")).toHaveText(["Shared race 7"]);
  await expect(web.getByText("Received: Shared race 7", { exact: true })).toBeVisible();
});

test("the original shortcut can become free again without replacing a stale edit", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  await seed(desktop, [2]);
  await web.setViewportSize({ width: 320, height: 740 });
  await button(web, "Manage pinned phrases").click();
  await button(web, "Edit Step 2").click();
  await expect(text(web)).toHaveValue("Step 2");
  await text(web).fill("Keep my edit");
  await shortcut(web).selectOption("4");
  await pin(desktop, "Taken", "star", "4");
  await expect(shortcut(web)).toHaveAccessibleDescription(/Choose another shortcut/);
  await expect(shortcut(web)).toHaveValue("4");
  await expect(button(web, "Save phrase")).toBeDisabled();
  await expect(button(web, "Save phrase")).toBeInViewport();

  await button(desktop, "Manage pinned phrases").click();
  await button(desktop, "Edit Taken").click();
  await shortcut(desktop).selectOption("3");
  await button(desktop, "Save phrase").click();
  await expect(shortcut(web)).toHaveValue("4");
  await expect(button(web, "Save phrase")).toBeEnabled();
  await button(desktop, "Edit Step 2").click();
  await text(desktop).fill("Newer edit");
  await button(desktop, "Save phrase").click();
  await expect(button(desktop, "Edit Newer edit")).toBeVisible();
  await button(web, "Save phrase").click();
  await expect(manager(web).getByRole("alert")).toContainText("This phrase changed");
  await expect(text(web)).toHaveValue("Keep my edit");
  await desktop.keyboard.press("Escape");
  await expect(phrase(desktop, "Pinned phrase 2, Newer edit")).toHaveAttribute(
    "aria-keyshortcuts",
    "Alt+2",
  );
  await expect(phrase(desktop, "Pinned phrase 3, Taken")).toHaveAttribute(
    "aria-keyshortcuts",
    "Alt+3",
  );
});

async function enableOff(page: Page) {
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Pinned phrases" }).click();
  await expect(page.getByRole("switch", { name: "Pinned phrases" })).not.toBeChecked();
  await page.keyboard.press("Escape");
}

const manage = (page: Page) => button(page, "Manage pinned phrases");
const unsaved = (page: Page) => button(page, "Unsaved edits");

test("a rejected save of unchanged fields leaves no local edits", async ({ page, workspace }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await pin(desktop, "One", "star", "1");
  await manage(page).click();
  await button(page, "Edit One").click();
  await manage(desktop).click();
  await button(desktop, "Edit One").click();
  await text(desktop).fill("Replacement");
  await button(desktop, "Save phrase").click();
  await expect(button(desktop, "Edit Replacement")).toBeVisible();
  await button(page, "Save phrase").click();
  await expect(page.locator(".phrase-manager").getByRole("alert")).toContainText("phrase changed");
  await expect(unsaved(page)).toHaveCount(0);
  await button(page, "Cancel").click();
  await expect(button(page, "Edit Replacement")).toBeVisible();
});

for (const viewer of ["web", "desktop"]) {
  test(`a pinned phrase edit survives navigation and a stale save in ${viewer}`, async ({
    page: web,
    workspace,
  }) => {
    const desktop = await workspace.open(peer);
    const [page, other] = viewer === "web" ? [web, desktop] : [desktop, web];
    await enable(other);
    await pin(other, "One", "star", "1");
    await pin(other, "Neighbor", "history", "3");
    await manage(page).click();
    await button(page, "Edit One").click();
    const localText = "Review the garden plan";
    await text(page).fill(localText);
    await shortcut(page).selectOption("4");
    await text(page).press("Escape");
    await button(page, "Keep editing").click();
    await expect(text(page)).toHaveValue(localText);
    await page
      .getByRole("button", { name: /^New thread in (?!No Project)/ })
      .first()
      .click();
    await expect(text(page)).toHaveCount(0);
    await expect(unsaved(page)).toBeVisible();
    await expect(unsaved(other)).toHaveCount(0);
    // Preview only the published phrase. Cancelling it must leave the local edit alone.
    await phrase(page, "One").click();
    const preview = page.getByRole("dialog", { name: "Pinned phrase 1", exact: true });
    await expect(preview.locator("p")).toHaveText("One");
    await preview.getByRole("button", { name: "Cancel" }).click();
    await expect(unsaved(page)).toBeVisible();
    await expect(message(page)).toHaveValue("");
    await expect(sent(page, "One")).toHaveCount(0);
    // Another viewer takes the selected shortcut while this form is unmounted.
    await pin(other, "Claimed", undefined, "4");
    await manage(other).click();
    if (viewer === "web") {
      await button(other, "Edit One").click();
      await text(other).fill("Replacement");
      await button(other, "Save phrase").click();
      await expect(button(other, "Edit Replacement")).toBeVisible();
    } else {
      await button(other, "Delete One").click();
      await button(other, "Delete").click();
      await expect(button(other, "Edit One")).toHaveCount(0);
    }
    await other.keyboard.press("Escape");
    await manage(page).click();
    await expect(text(page)).toHaveValue(localText);
    await expect(shortcut(page)).toHaveValue("4");
    await expect(shortcut(page)).toHaveAccessibleDescription(/Choose another shortcut/);
    await expect(button(page, "Save phrase")).toBeDisabled();
    await shortcut(page).selectOption("5");
    await button(page, "Save phrase").click();
    await expect(page.locator(".phrase-manager").getByRole("alert")).toContainText(
      "phrase changed",
    );
    await expect(text(page)).toHaveValue(localText);
    await button(page, "Cancel").click();
    await button(page, "Keep editing").click();
    await expect(text(page)).toHaveValue(localText);
    await button(page, "Cancel").click();
    await button(page, "Discard changes").click();
    await expect(unsaved(page)).toHaveCount(0);
    await expect(button(page, "Edit Neighbor")).toBeVisible();
    await page.keyboard.press("Escape");
    for (const window of [page, other]) {
      await expect(phrase(window, localText)).toHaveCount(0);
      await expect(phrase(window, "One")).toHaveCount(0);
      await expect(phrase(window, "Replacement")).toHaveCount(viewer === "web" ? 1 : 0);
      await expect(phrase(window, "Claimed")).toHaveAttribute("aria-keyshortcuts", "Alt+4");
      await expect(phrase(window, "Neighbor")).toHaveAttribute("aria-keyshortcuts", "Alt+3");
      await expect(phrase(window, "Neighbor").locator("svg")).toHaveClass(/lucide-history/);
    }
  });

  test(`turning off pinned phrases keeps only a local copy in ${viewer}`, async ({
    page: web,
    workspace,
  }) => {
    const desktop = await workspace.open(peer);
    const [page, other] = viewer === "web" ? [web, desktop] : [desktop, web];
    const canUnload = () =>
      web.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
    await enable(other);
    await pin(other, "One", "star", "1");
    await manage(page).click();
    const creating = viewer === "web";
    await button(page, creating ? "New phrase" : "Edit One").click();
    const localText = "Review the garden plan";
    await text(page).fill(localText);
    await enableOff(other);
    await expect(manage(page)).toHaveCount(0);
    await expect(text(page)).toHaveCount(0);
    await expect(unsaved(other)).toHaveCount(0);
    expect(await canUnload()).toBe(page !== web);
    await unsaved(page).click();
    const copy = page.getByRole("dialog", { name: "Unsaved edits" });
    const name = creating ? "New pinned phrase" : "Edit pinned phrase";
    await expect(copy.getByRole("textbox")).toHaveAccessibleName(name);
    await expect(copy.getByRole("textbox")).toHaveValue(localText);
    await button(page, "Discard local copy · Unsaved edits · " + name).click();
    await expect(page.getByRole("dialog", { name: "Discard changes?" })).toContainText(
      "Unsaved edits · " + name,
    );
    await button(page, "Keep editing").click();
    await copy.getByRole("button", { name: "Close", exact: true }).click();
    await enable(other);
    await expect(phrase(other, "One")).toBeVisible();
    await expect(phrase(other, localText)).toHaveCount(0);
    await manage(page).click();
    await expect(text(page)).toHaveValue(localText);
    await text(page).fill(creating ? "" : "One");
    await expect(text(page)).toBeVisible();
    await expect(unsaved(page)).toHaveCount(0);
    expect(await canUnload()).toBe(true);
    await text(page).fill(localText);
    await button(page, creating ? "Pin phrase" : "Save phrase").click();
    await expect(button(page, "New phrase")).toBeVisible();
    await expect(unsaved(page)).toHaveCount(0);
    expect(await canUnload()).toBe(true);
    await expect(phrase(other, localText)).toHaveAttribute(
      "aria-keyshortcuts",
      creating ? "Alt+2" : "Alt+1",
    );
    await expect(phrase(other, "One")).toHaveCount(creating ? 1 : 0);
  });
}

test("discarding a new phrase after switching threads keeps the original plan comment", async ({
  page,
  workspace,
}) => {
  const desktop = await workspace.open("session-options.ts", {
    TUKI_TEST_PREVIEW: "v2-picker-plans",
  });
  await enable(desktop);
  await message(page).fill("Plan review");
  await button(page, "Send message").click();
  await button(page, "Comment on step 2").click();
  await page.getByRole("dialog").getByLabel("Comment", { exact: true }).fill("Check the trail");
  await button(page, "Add comment").click();
  await expect(button(page, "Review comments (1)")).toBeVisible();
  await button(page, "Pin a phrase").click();
  await text(page).fill("Check the trail");
  await page
    .getByRole("button", { name: /^New thread in (?!No Project)/ })
    .first()
    .click();
  await expect(text(page)).toHaveCount(0);
  await unsaved(page).click();
  const copies = page.getByRole("dialog", { name: "Unsaved edits" });
  await expect(copies.getByRole("textbox")).toHaveCount(2);
  await expect(
    copies.getByRole("textbox", { name: "Plan comments · Plan review · Copy 1" }),
  ).toHaveValue("Plan step 2\n> Update map\nCheck the trail");
  await expect(copies.getByRole("textbox", { name: "New pinned phrase", exact: true })).toHaveValue(
    "Check the trail",
  );
  await button(page, "Discard local copy · Unsaved edits · New pinned phrase").click();
  await button(page, "Discard changes").click();
  await expect(copies.getByRole("textbox")).toHaveAccessibleName("Plan comments · Plan review");
  await expect(copies.getByRole("textbox")).toHaveValue(
    "Plan step 2\n> Update map\nCheck the trail",
  );
  await button(page, "Close").click();
  await button(page, "Pin a phrase").click();
  await expect(text(page)).toHaveValue("");
  await expect(button(desktop, "Pin a phrase")).toBeVisible();
  await page.keyboard.press("Escape");
  await unsaved(page).click();
  await button(page, "Discard local copy · Unsaved edits · Plan comments · Plan review").click();
  await button(page, "Discard changes").click();
  await expect(unsaved(page)).toHaveCount(0);
});

test("a long list scrolls beside the message box and the icon picker recovers offline", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await web.setViewportSize({ width: 1280, height: 720 });
  // The full icon set is large, so opening the workspace must not download it.
  const requested: string[] = [];
  web.on("request", (request) => requested.push(request.url()));
  await web.reload();
  await expect(button(web, "Pin a phrase")).toBeVisible();
  const iconSet = () => requested.filter((url) => /\/iconSet[^/]*\.js/.test(url)).length;
  expect(iconSet()).toBe(0);
  await button(web, "Pin a phrase").click();
  await web.getByLabel("Phrase", { exact: true }).fill("Step 1");
  const catalog = Promise.withResolvers<void>();
  await web.route(/\/catalog[^/]*\.js/, async (route) => {
    await catalog.promise;
    await route.abort();
  });
  await button(web, "Icon: Message square").click();
  const picker = web.getByRole("dialog", { name: "Choose an icon" });
  const search = picker.getByRole("combobox");
  try {
    await expect(picker.getByRole("gridcell", { name: "Star" })).toBeVisible();
    await search.fill("Star");
    await expect(picker.getByRole("status")).toHaveText("Loading more icons…");
    await search.press("Enter");
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("gridcell")).toHaveCount(0);
    await expect(search).not.toHaveAttribute("aria-activedescendant");
  } finally {
    catalog.resolve();
  }
  await expect(picker.getByRole("status")).toContainText("Could not load all icons.");
  await search.clear();
  await expect(picker.getByRole("gridcell", { name: "Rocket" })).toBeVisible();
  await web.unroute(/\/catalog[^/]*\.js/);
  await button(web, "Try again").click();
  await expect(picker.getByText("Accessibility")).toBeVisible();
  expect(iconSet()).toBeGreaterThan(0);
  await web.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await button(web, "Pin phrase").click();
  await expect(button(web, "New phrase")).toBeVisible();
  await web.keyboard.press("Escape");
  for (let step = 2; step <= 9; step++) await pin(web, "Step " + step, "star", String(step));

  const box = (await web.locator(".composer").boundingBox())!;
  const manage = (await button(web, "Manage pinned phrases").boundingBox())!;
  const first = (await phrase(web, "Step 1").boundingBox())!;
  expect(first.x + first.width).toBeLessThanOrEqual(box.x);
  expect(manage.y + manage.height).toBeLessThanOrEqual(box.y + box.height + 1);
  expect(manage.y - first.y).toBeLessThan(180);
  await expect(phrase(web, "Pinned phrase 9, Step 9")).not.toBeInViewport();
  await phrase(web, "Pinned phrase 5, Step 5").hover();
  await web.mouse.wheel(0, 400);
  await expect(phrase(web, "Pinned phrase 9, Step 9")).toBeInViewport({ ratio: 1 });
  // A shortcut works while its button is scrolled out of view.
  await message(web).fill("Then ");
  await web.keyboard.press("Alt+1");
  await expect(message(web)).toHaveValue("Then Step 1");

  await web.setViewportSize({ width: 700, height: 720 });
  const narrow = (await web.locator(".composer").boundingBox())!;
  const row = (await phrase(web, "Step 1").boundingBox())!;
  expect(row.y + row.height).toBeLessThanOrEqual(narrow.y);
});

test("clicking a tool in another panel keeps the last chat as the phrase target", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await page.setViewportSize({ width: 1440, height: 900 });
  await enable(page);
  await pin(page, sentence, undefined, "2");
  await page.keyboard.press("Control+Shift+n");
  const side = page.getByRole("textbox", { name: "Side message" });
  await side.fill("Keep this draft");
  await page.getByRole("button", { name: "Tab actions" }).click();
  await page.getByRole("menuitem", { name: "Move to bottom" }).click();
  await page.keyboard.press("Control+Shift+e");
  const files = page.getByRole("tab", { name: "Files", exact: true });
  await expect(files).toBeVisible();
  await message(page).fill("Main ");
  await files.click();
  await page.keyboard.press("Alt+2");
  await expect(message(page)).toHaveValue("Main " + sentence);
  await expect(side).toHaveValue("Keep this draft");
  await expect(sent(page, sentence)).toHaveCount(0);
});

test("closing a background tab keeps shortcuts with the focused chat", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  await enable(page);
  await pin(page, sentence, undefined, "2");
  await button(page, "Files").click();
  await page.keyboard.press("Control+t");
  await expect(page.getByLabel("Browser address")).toBeFocused();
  await button(page, "Add tab").click();
  await page.getByRole("menuitem", { name: "New side chat" }).click();
  const side = page.getByRole("textbox", { name: "Side message" });
  await side.fill("Keep this draft");
  await message(page).fill("Main ");
  const files = page.getByRole("tab", { name: "Files", exact: true });
  await files.click({ button: "middle" });
  await expect(files).toHaveCount(0);
  await expect(message(page)).toBeFocused();
  const browserPage = page.locator(".panel-tab[data-page]");
  await button(page, "Close New page tab").click();
  await expect(browserPage).toHaveCount(0);
  await expect(message(page)).toBeFocused();
  await page.keyboard.press("Alt+2");
  await expect(message(page)).toHaveValue("Main " + sentence);
  await expect(side).toHaveValue("Keep this draft");
  await expect(sent(page, sentence)).toHaveCount(0);
});

test("a phrase shortcut in a side chat sends there", async ({ workspace }) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await pin(desktop, sentence, "history", "2");
  await button(desktop, "Side chats").click();
  await desktop.getByRole("menuitem", { name: "New side chat" }).click();
  const side = desktop.getByRole("textbox", { name: "Side message" });
  await side.focus();
  await desktop.keyboard.press("Alt+2");
  await expect(desktop.locator(".side-view .message.user")).toContainText(sentence);
  await expect(sent(desktop, sentence)).toHaveCount(1);

  // Clicking plain text moves focus to the page. The shortcut stays with the side chat.
  const inSide = desktop.locator(".side-view .message.user").filter({ hasText: sentence });
  await inSide.first().click();
  await expect(side).not.toBeFocused();
  await desktop.keyboard.press("Alt+2");
  await expect(sent(desktop, sentence)).toHaveCount(2);
  await expect(inSide).toHaveCount(2);

  // At phone width only the side chat is on screen, even if the main chat was used last.
  await message(desktop).focus();
  await desktop.setViewportSize({ width: 600, height: 800 });
  await expect(message(desktop)).toBeHidden();
  await desktop.keyboard.press("Alt+2");
  await expect(sent(desktop, sentence)).toHaveCount(3);
  await expect(inSide).toHaveCount(3);
});

test("Option sends a phrase in Firefox on a Mac while AltGr keeps typing elsewhere", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open(peer);
  await enable(desktop);
  await pin(desktop, sentence, "history", "1");
  await startAgent(desktop);
  // Firefox on a Mac reports Option as both modifiers.
  const press = () =>
    message(web).evaluate((field) =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "Digit1",
          altKey: true,
          modifierAltGraph: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  for (const [platform, typed] of [
    ["Win32", true],
    ["MacIntel", false],
  ] as const) {
    // The computer running this test may be a Mac itself.
    await web.addInitScript(
      (value) =>
        Object.defineProperty(navigator, "platform", { configurable: true, get: () => value }),
      platform,
    );
    await web.reload();
    await expect(phrase(web, sentence)).toBeVisible();
    expect(await press(), platform).toBe(typed);
  }
  for (const page of [desktop, web]) await expect(sent(page, sentence)).toHaveCount(1);
});

test("a paired phone uses phrases without managing them", async ({ context, pairPhone }) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 700 });
  const { desktop } = await pairPhone(phone);

  await enable(desktop);
  await pin(desktop, sentence, "history", "1");
  await expect(phrase(phone, sentence)).toBeVisible();
  await expect(button(phone, "Manage pinned phrases")).toHaveCount(0);
  const box = (await phone.locator(".composer").boundingBox())!;
  const row = (await phrase(phone, sentence).boundingBox())!;
  expect(row.y + row.height).toBeLessThanOrEqual(box.y);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await phrase(phone, sentence).click();
  await button(phone, "Send phrase").click();
  for (const page of [phone, desktop]) await expect(sent(page, sentence)).toHaveCount(1);
});

test.describe("touch review", () => {
  test.use({ hasTouch: true });
  const prefix =
    "Inspect the synthetic garden inventory and make a short checklist for tomorrow, listing the equipment needed for each plot. ";
  const north = prefix + "Review the north garden only.";
  const south = prefix + "Review the south garden only.";

  test("review matching pinned phrases on a paired phone before sending", async ({
    context,
    page: web,
    pairPhone,
  }) => {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    const { desktop } = await pairPhone(phone);

    await enable(desktop);
    await pin(desktop, north, undefined, "7");
    await pin(desktop, south, undefined, "8");
    await expect(button(phone, "Manage pinned phrases")).toHaveCount(0);
    const seventh = button(phone, "Pinned phrase 7, " + north);
    const eighth = button(phone, "Pinned phrase 8, " + south);
    await expect(seventh).toHaveText("7");
    await expect(eighth).toHaveText("8");
    const preview = phone.getByRole("dialog", { name: "Pinned phrase 8" });
    const messages = desktop.locator(".message.user");
    for (const width of [320, 390]) {
      await phone.setViewportSize({ width, height: 844 });
      await eighth.tap();
      await expect(preview.getByText(south, { exact: true })).toBeInViewport({ ratio: 1 });
      await expect(button(phone, "Send phrase")).toBeInViewport({ ratio: 1 });
      expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await button(phone, "Cancel").tap();
      await expect(preview).toHaveCount(0);
    }

    // A clear from the other viewer must not silently change Insert to Send.
    await message(desktop).fill("Keep the seed list");
    await expect(message(phone)).toHaveValue("Keep the seed list");
    await eighth.tap();
    await expect(button(phone, "Insert phrase")).toBeVisible();
    await message(desktop).fill("");
    await expect(message(phone)).toHaveValue("");
    await expect(preview).toHaveCount(0);

    await web.setViewportSize({ width: 1280, height: 850 });
    await button(web, "Side chats").click();
    await web.getByRole("menuitem", { name: "New side chat" }).click();
    const trigger = web.locator(".side-view").getByRole("button", { name: south });
    await trigger.press("Enter");
    await expect(web.getByRole("dialog").getByText(south, { exact: true })).toBeVisible();
    await web.keyboard.press("Alt+7");
    await web.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(web.locator(".side-view .message.user")).toHaveCount(0);
    await expect(messages).toHaveCount(0);

    for (const [trigger, text] of [
      [eighth, south],
      [seventh, north],
    ] as const) {
      await trigger.tap();
      await expect(phone.getByRole("dialog").getByText(text, { exact: true })).toBeVisible();
      await button(phone, "Send phrase").tap();
      await expect(desktop.getByText("Received: " + text, { exact: true })).toBeVisible();
    }
    await expect(messages).toHaveCount(2);

    await phone.locator(".composer input[type=file]").setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Garden notes"),
    });
    const remove = phone.getByRole("button", { name: /Remove.*notes.txt/ });
    await expect(remove).toBeVisible();
    await eighth.tap();
    await button(phone, "Insert phrase").tap();
    await expect(message(phone)).toHaveValue(south);
    await expect(remove).toBeVisible();

    await eighth.tap();
    await expect(preview).toBeVisible();
    await button(desktop, "Manage pinned phrases").click();
    const manager = desktop.getByRole("dialog", { name: "Pinned phrases" });
    await manager
      .getByRole("button", { name: /^Edit / })
      .last()
      .click();
    const changed = "Greenhouse\n" + "x".repeat(3900) + "\nEnd of inventory";
    await manager.getByRole("textbox", { name: "Phrase" }).fill(changed);
    await button(desktop, "Save phrase").click();
    await expect(button(phone, "Pinned phrase 8, " + changed)).toBeVisible();
    await expect(preview).toHaveCount(0);

    await button(phone, "Pinned phrase 8, " + changed).tap();
    const body = preview.locator("p");
    await expect(body).toHaveText(changed);
    await body.press("End");
    await expect
      .poll(() => body.evaluate((el) => el.scrollTop > 0 && el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect(button(phone, "Insert phrase")).toBeInViewport({ ratio: 1 });
    await manager.getByRole("button", { name: /^Delete Greenhouse/ }).click();
    await button(desktop, "Delete").click();
    await expect(phone.locator('[data-phrase="8"]')).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await button(phone, north).tap();
    await expect(phone.getByRole("dialog").getByText(north, { exact: true })).toBeVisible();
    await expect(message(phone)).toHaveValue(south);
    await expect(messages).toHaveCount(2);
  });
});

test("deleting a pinned phrase requires the revision reviewed in this viewer", async ({
  page: web,
  context,
  pairPhone,
}) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 700 });
  const { desktop } = await pairPhone(phone);
  const row = (page: Page, text: string) =>
    manager(page)
      .locator(".row")
      .filter({ has: page.getByTitle(text, { exact: true }) });
  const confirm = (page: Page) =>
    manager(page).getByRole("button", { name: "Delete", exact: true });
  const arm = async (page: Page, text: string) => {
    await row(page, text)
      .getByRole("button", { name: /^Delete / })
      .click();
    await expect(confirm(page)).toBeVisible();
    await expect(manager(page).getByRole("alert")).toHaveCount(0);
  };
  const cancelled = async (page: Page) => {
    await expect(confirm(page)).toHaveCount(0);
    await expect(manager(page).getByRole("alert")).toContainText("Deletion canceled");
  };
  const prefix = "Review the route and check all the trail markers. ".repeat(3);
  const north = prefix + "north";
  const west = prefix + "west";
  const south = prefix + "south";
  const checkPhone = async (slot: number) => {
    await phone.reload();
    await expect(phone.locator("[data-phrase]")).toHaveText([String(slot), "8"]);
    await expect(button(phone, "Pinned phrase " + slot + ", " + west)).toBeVisible();
    await expect(button(phone, "Pinned phrase 8, " + south)).toBeVisible();
  };

  await enable(desktop);
  await pin(desktop, north, undefined, "7");
  await pin(desktop, south, undefined, "8");
  for (const page of [web, desktop]) await button(page, "Manage pinned phrases").click();

  await arm(web, north);
  await row(desktop, north)
    .getByRole("button", { name: /^Edit / })
    .click();
  await text(desktop).fill(west);
  await button(desktop, "Save phrase").click();
  await expect(row(web, west)).toBeVisible();
  await cancelled(web);
  await checkPhone(7);

  // Reverse the roles and move the same phrase without changing its text.
  await arm(desktop, west);
  await row(web, west)
    .getByRole("button", { name: /^Edit / })
    .click();
  await shortcut(web).selectOption("6");
  await button(web, "Save phrase").click();
  await cancelled(desktop);
  await expect(desktop.locator("[data-phrase='6']")).toBeVisible();

  await arm(web, west);
  await arm(desktop, west);
  await confirm(desktop).click();
  await cancelled(web);
  await expect(row(desktop, west)).toHaveCount(0);
  await expect(manager(desktop).getByRole("alert")).toHaveCount(0);
  await desktop.keyboard.press("Escape");
  await pin(desktop, west, undefined, "6");
  await expect(row(web, west)).toBeVisible();
  await cancelled(web);
  await arm(web, west);
  await button(web, "Cancel").click();
  await expect(confirm(web)).toHaveCount(0);
  await checkPhone(6);
});
