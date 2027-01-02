import { expect, type Page } from "@playwright/test";
import { peer } from "@tuki/testing/paths";

import { openThreadActions } from "../fixtures/desktop.ts";
import { button, test } from "../fixtures/phone-browser.ts";

test("a pending task survives archival and blocks deletion from another window", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare notes");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare notes", { exact: true })).toBeVisible();
  const board = web.getByRole("region", { name: "Project activity" });
  const activity = web.getByRole("button", { name: /Project activity in / }).first();
  await activity.click();
  await board.getByRole("button", { name: "Task", exact: true }).click();
  await web.getByLabel("Task title").fill("Review notes");
  await web.getByRole("button", { name: "Create task" }).click();
  const card = board.getByRole("button", { name: /Review notes/ });
  await expect(card).toContainText("Pending");
  await board.getByRole("button", { name: "Task", exact: true }).click();
  await web.getByLabel("Task title").fill("Collect sources");
  await web.getByRole("button", { name: "Create task" }).click();
  const prerequisite = board.getByRole("button", { name: /^Collect sources/ });
  await prerequisite.click();
  const button = (name: string) => web.getByRole("button", { name, exact: true });
  await button("Completed").click();
  await button("Close task").click();
  await expect(prerequisite).toContainText("Completed");
  await card.click();
  const detail = web.getByRole("dialog", { name: "Review notes" });
  await button("Edit blockers").click();
  await detail.getByRole("button", { name: /Add blocker for Review notes/ }).click();
  await detail.getByLabel("Blocked by").selectOption({ index: 1 });
  await button("Add").click();
  await expect(
    detail.getByRole("button", { name: /Remove blocker Collect sources/ }),
  ).toBeVisible();
  await button("Close dependencies").click();
  const edits = detail.getByRole("button", {
    name: /^(Create draft|Rename|Delete|Edit blockers|Completed)$/,
  });
  await expect(edits).toHaveCount(5);
  await openThreadActions(desktop, "Prepare notes");
  await desktop.getByRole("menuitem", { name: "Archive" }).click();
  await expect(desktop.getByRole("dialog")).toContainText("1 unfinished");
  await desktop.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(detail.getByRole("button", { name: "Restore thread" })).toBeVisible();
  await expect(edits).toHaveCount(0);
  await detail.getByRole("button", { name: "Close task" }).click();
  await expect(board.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(card).toContainText("Pending");
  let readings = 0;
  web.on("websocket", (socket) => {
    socket.on("framesent", ({ payload }) => {
      if (typeof payload === "string" && payload.includes('"hostResources"')) readings++;
    });
  });
  await web.reload();
  await activity.click();
  await expect(card).toContainText("Pending");
  await expect(prerequisite).toHaveCount(0);
  await expect(card).toHaveAttribute("data-blocked", "false");
  await expect(card).toContainText("Depends on Collect sources");
  expect(readings).toBe(0);
  await board.getByRole("button", { name: "Restore", exact: true }).click();
  await expect.poll(() => readings).toBeGreaterThan(0);
  await expect(prerequisite).toContainText("Completed");
  await card.click();
  await expect(edits).toHaveCount(5);
  await detail.getByRole("button", { name: "Close task" }).click();
  await openThreadActions(desktop, "Prepare notes");
  await desktop.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = desktop.getByRole("dialog");
  await expect(dialog).toContainText("1 unfinished");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(card).toContainText("Pending");
});

test("the browser releases a single agent follow-up from the desktop", async ({
  workspace,
  page: web,
}) => {
  let offline = false;
  let drop = () => {};
  await web.routeWebSocket("**/client", (socket) => {
    if (offline) return void socket.close();
    socket.connectToServer();
    drop = () => void socket.close();
  });
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  async function send(text: string) {
    await expect(input).toHaveValue("");
    await input.fill(text);
    await input.press("Enter");
  }
  await send("Prepare review");
  await expect(web.getByText("Received: Prepare review", { exact: true })).toBeVisible();
  await desktop.keyboard.press("Control+Comma");
  await desktop.getByRole("button", { name: "Permissions" }).click();
  await expect(desktop.getByRole("radio", { name: "On request" })).toBeChecked();
  await desktop.keyboard.press("Escape");
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  await desktop.getByLabel("Workspace tools for this session").click();
  await expect(desktop.getByLabel("Workspace tools for this session")).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await send(
    "tuki:" +
      JSON.stringify({
        name: "tuki_thread_launch",
        arguments: { title: "Search report", message: "first" },
      }),
  );
  const receipt = desktop.locator(".message.agent").filter({ hasText: '"threadId"' }).first();
  await expect(receipt).toBeVisible();
  const threadId = (await receipt.innerText()).match(/"threadId"\s*:\s*"([^"]+)"/)?.[1];
  expect(threadId).toBeTruthy();
  await desktop.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
  const tasks = desktop.getByRole("region", { name: "Delegated tasks" });
  await expect(tasks.getByRole("button", { name: /Search report.*Completed/ })).toBeVisible();
  await send(
    "tuki:" +
      JSON.stringify({ name: "tuki_thread_send", arguments: { threadId, message: "second" } }),
  );
  const review = { name: "Review message", exact: true };
  await expect(desktop.getByRole("button", review)).toBeVisible();
  await web.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
  await web
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Search report/ })
    .first()
    .click();
  await expect(web.getByText("Received: first", { exact: true })).toBeVisible();
  await expect(web.getByRole("button", review)).toHaveCount(0);
  await expect(web.getByText("Received: second", { exact: true })).toHaveCount(0);
  await web.keyboard.press("Control+Tab");
  await web.getByRole("button", review).click();
  const dialog = web.getByRole("dialog", { name: /Send to Search report/ });
  await expect(dialog.getByText("second", { exact: true })).toBeVisible();
  await web.keyboard.down("Control");
  await web.keyboard.press("Tab");
  const preview = web.getByRole("status", { name: "Recent threads", includeHidden: true });
  await expect(preview).toBeEmpty();
  await web.keyboard.up("Control");
  const approve = dialog.getByRole("button", { name: "Send once" });
  offline = true;
  drop();
  await expect(approve).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Decline" })).toBeDisabled();
  await expect(dialog).toContainText("Wait for reconnection");
  offline = false;
  await expect(approve).toBeEnabled();
  await expect(desktop.getByRole("button", review)).toBeVisible();
  await approve.click();
  await expect(desktop.getByRole("button", review)).toHaveCount(0);
  await expect(web.getByRole("button", review)).toHaveCount(0);
  await tasks
    .getByRole("button", { name: /Search report/ })
    .first()
    .click();
  await expect(desktop.getByText("Received: second", { exact: true })).toHaveCount(1);
});

test("a delegated model and live task stay visible to the parent while another viewer answers", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer, { TUKI_TEST_WAKE_CHECKPOINT: "1" });
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare review");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare review", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  await expect(tools).toBeEnabled();
  await expect(tools).not.toBeChecked();
  await desktop.getByText("More about workspace tools").click();
  await expect(
    desktop.getByText(/agents may also ask before starting a task or wait/i),
  ).toBeVisible();
  await tools.click();
  await expect(tools).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await input.fill(
    "tuki:" +
      JSON.stringify({
        name: "delegate_task",
        arguments: { start: true, model: "other", title: "Check routes", task: "approval" },
      }),
  );
  await input.press("Enter");
  for (const page of [desktop, web]) {
    await page.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
    const tasks = page.getByRole("region", { name: "Delegated tasks" });
    await expect(
      tasks.getByRole("button", { name: /Check routes.*Needs attention.*other/ }),
    ).toBeVisible();
  }
  await expect(
    web.getByRole("button", { name: "Check routes, Needs attention", exact: true }),
  ).toBeVisible();
  await web
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Check routes/ })
    .click();
  await expect(web.getByRole("button", { name: "Select model, Claude Code, Other" })).toBeVisible();
  await expect(web.getByText("Delegated by", { exact: true })).toBeVisible();
  await web.getByRole("button", { name: "Allow once" }).click();
  await expect(
    desktop
      .getByRole("region", { name: "Delegated tasks" })
      .getByRole("button", { name: /Check routes.*Completed.*other/ }),
  ).toBeVisible();
  await expect(desktop.getByText("1 delegated task finished", { exact: true })).toBeVisible();
  await expect(
    desktop.locator("article.user").filter({ hasText: "Tuki delegation finished" }),
  ).toHaveCount(0);
  await expect(
    desktop.locator("article.agent").filter({ hasText: "Received: Tuki delegation finished" }),
  ).toBeVisible();
  await input.press("Control+f");
  const search = desktop.getByRole("searchbox", { name: "Find in thread" });
  await search.fill("Tuki delegation finished");
  await expect(desktop.locator(".thread-find output")).toHaveText("1 of 1");
  await search.press("Escape");
  await desktop.getByRole("button", { name: "Thread menu" }).click();
  await desktop.getByRole("menuitem", { name: "Conversation checkpoints" }).click();
  const checkpoints = desktop.getByRole("dialog", { name: "Conversation checkpoints" });
  await expect(checkpoints.getByText("1 delegated task finished", { exact: true })).toBeVisible();
  await expect(checkpoints).not.toContainText("Tuki delegation finished");
  await checkpoints.getByRole("button", { name: "Fork here" }).click();
  const fork = desktop.locator(".fork-origin");
  await expect(fork).toBeVisible();
  await expect(fork.locator("small")).toHaveText("At a checkpoint · 1 delegated task finished");
  await fork.getByRole("button", { name: "Forked from Prepare review" }).click();
  await expect(desktop.getByText("1 delegated task finished", { exact: true })).toBeVisible();
  const origin = web.locator(".task-origin");
  await origin.getByRole("button", { name: "Prepare review" }).click();
  await expect(web.getByText("1 delegated task finished", { exact: true })).toBeVisible();
  await web.locator(".task-wake").getByRole("button", { name: "Check routes" }).click();
  await expect(origin).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill(
    "tuki:" +
      JSON.stringify({
        name: "delegate_task",
        arguments: {
          start: true,
          title: "Read guide",
          task:
            "**Read** `guide.md` **see [reference](https://example.org/" + "a".repeat(160) + ")",
        },
      }),
  );
  await input.press("Enter");
  await expect(
    desktop
      .getByRole("region", { name: "Delegated tasks" })
      .getByText("Received: Read guide.md see reference…", { exact: true }),
  ).toBeVisible();
});

test("project dependencies follow the selected run across desktop and browser", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare release");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare release", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await desktop.getByRole("button", { name: "Open thread sidebar" }).click();
  const tools = desktop.getByLabel("Workspace tools for this session");
  await expect(tools).toBeEnabled();
  await expect(tools).not.toBeChecked();
  await tools.click();
  await expect(tools).toBeChecked();
  await desktop.getByRole("button", { name: "Close thread sidebar" }).click();
  await input.fill(
    "tuki:" +
      JSON.stringify({
        name: "delegate_tasks",
        arguments: {
          tasks: [
            { title: "Publish guide", task: "approval" },
            { title: "Verify routes", task: "approval" },
            { title: "Review links", task: "approval" },
          ],
        },
      }),
  );
  await input.press("Enter");
  const graph = (page: typeof web) => page.getByRole("dialog", { name: "Task dependencies" });
  for (const page of [desktop, web]) {
    await page.getByRole("button", { name: "Open thread sidebar", exact: true }).click();
    await page.getByRole("button", { name: "Dependencies", exact: true }).click();
    await expect(graph(page).getByText("Needs attention", { exact: false })).toHaveCount(3);
  }
  const manage = graph(desktop);
  const add = manage.getByRole("button", { name: /Add blocker for Publish guide/ });
  await add.click();
  await manage.getByRole("button", { name: "Cancel" }).click();
  await expect(manage.getByText(/Blocked by/)).toHaveCount(0);
  for (const [i, title] of ["Verify routes", "Review links"].entries()) {
    await add.click();
    const picker = manage.getByRole("combobox", { name: "Blocked by" });
    const value = await picker
      .getByRole("option", { name: new RegExp(title) })
      .getAttribute("value");
    await picker.selectOption(value!);
    await manage.getByRole("button", { name: "Add", exact: true }).click();
    await expect(graph(web).getByText("Blocked by " + (i + 1), { exact: false })).toBeVisible();
  }
  await graph(web)
    .getByRole("button", { name: /Remove blocker Verify routes/ })
    .click();
  await expect(manage.getByText(/Blocked by 1/)).toBeVisible();
  await expect(manage.getByRole("button", { name: /Remove blocker Review links/ })).toBeVisible();
  await expect(manage.getByRole("button", { name: /Remove blocker Verify routes/ })).toHaveCount(0);
  await manage.getByRole("button", { name: "Close dependencies" }).click();
  await desktop
    .getByRole("region", { name: "Delegated tasks" })
    .getByRole("button", { name: /Review links/ })
    .click();
  await desktop.getByRole("button", { name: "Allow once" }).click();
  await expect(graph(web).getByText(/Blockers cleared/)).toBeVisible();
  const open = desktop.getByRole("button", { name: "Open thread sidebar", exact: true });
  if (await open.isVisible()) await open.click();
  await desktop.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(graph(desktop).getByText(/Blockers cleared/)).toBeVisible();
});

test("task dialogs return keyboard focus to the board in each viewer", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Plan the route");
  await input.press("Enter");
  await expect(web.getByText("Received: Plan the route", { exact: true })).toBeVisible();
  const button = (page: typeof web, name: string) =>
    page.getByRole("button", { name, exact: true });
  const card = (page: typeof web) => page.getByRole("button", { name: /^Publish map/ });
  for (const page of [desktop, web]) {
    await page
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    const add = button(page, "Task");
    await expect(add).toBeEnabled();
    await add.focus();
    await page.keyboard.press("Enter");
    await expect(button(page, "Close task")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    if (page === desktop) {
      for (const title of [
        "Draw route",
        "List stops",
        "Review trail",
        "Publish map",
        "Check legend",
      ]) {
        await page.keyboard.press("Enter");
        await page.getByLabel("Task title").fill(title);
        await page.keyboard.press("Enter");
        await expect(add).toBeFocused();
        await expect(page.getByRole("button", { name: new RegExp("^" + title) })).toBeVisible();
      }
    } else {
      await web.setViewportSize({ width: 580, height: 430 });
    }
    await card(page).focus();
    await expect(card(page)).toBeInViewport();
    const board = page.locator(".project-activity");
    const scroll = await board.evaluate((el) => el.scrollTop);
    if (page === web) expect(scroll).toBeGreaterThan(0);
    await page.keyboard.press("Enter");
    await expect(button(page, "Close task")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card(page)).toBeFocused();
    await expect(card(page)).toBeInViewport();
    expect(await board.evaluate((el) => el.scrollTop)).toBe(scroll);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: /^Check legend/ })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(button(page, "Close task")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card(page)).toBeFocused();
  }

  await web.keyboard.press("Enter");
  await button(web, "Edit blockers").press("Enter");
  const blocker = web.getByRole("button", { name: /Add blocker for Publish map/ });
  await expect(blocker).toBeFocused();
  await web.keyboard.press("Enter");
  await expect(web.getByLabel("Blocked by")).toBeFocused();
  await web.keyboard.press("Tab");
  await expect(button(web, "Cancel")).toBeFocused();
  await web.keyboard.press("Enter");
  await expect(blocker).toBeFocused();
  await web.keyboard.press("Enter");
  await expect(web.getByLabel("Blocked by")).toBeFocused();
  await web.keyboard.press("Escape");
  await expect(card(web)).toBeFocused();

  await web.keyboard.press("Enter");
  await expect(button(web, "Close task")).toBeFocused();
  await card(desktop).press("Enter");
  await button(desktop, "Delete").press("Enter");
  await expect(button(desktop, "Cancel")).toBeFocused();
  await desktop.keyboard.press("Tab");
  await expect(button(desktop, "Delete task")).toBeFocused();
  await desktop.keyboard.press("Enter");
  for (const page of [desktop, web]) {
    await expect(page.locator(".pa-node").filter({ hasText: "Publish map" })).toHaveCount(0);
    await expect(button(page, "Task")).toBeFocused();
  }
});

test("board refreshes preserve live focus and replace a removed impact button", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare release");
  await input.press("Enter");
  await expect(web.getByText("Received: Prepare release", { exact: true })).toBeVisible();
  const button = (page: typeof web, name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const page of [desktop, web]) {
    await page
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
  }
  async function create(title: string) {
    await button(desktop, "Task").click();
    await desktop.getByLabel("Task title").fill(title);
    await button(desktop, "Create task").click();
    await expect(desktop.locator(".pa-node").filter({ hasText: title })).toBeVisible();
  }
  await create("Publish map");
  await web.getByRole("button", { name: /^Publish map/ }).click();
  await button(web, "Edit blockers").click();
  await web.getByRole("button", { name: /Add blocker for Publish map/ }).click();
  await expect(button(web, "Cancel")).toBeFocused();
  await web.keyboard.press("Tab");
  const parent = button(web, "Open parent thread");
  await expect(parent).toBeFocused();
  await create("Draw route");
  const picker = web.getByLabel("Blocked by");
  await expect(picker).toBeVisible();
  await expect(parent).toBeFocused();
  await picker.selectOption({ index: 1 });
  await button(web, "Add").click();
  await expect(web.getByRole("button", { name: /Remove blocker Draw route/ })).toBeVisible();
  await web.keyboard.press("Escape");
  const impact = web.locator(".pa-impact").getByRole("button", { name: /Draw route/ });
  await impact.press("Enter");
  await expect(button(web, "Close task")).toBeFocused();
  await web.keyboard.press("Escape");
  await expect(impact).toBeFocused();
  await desktop.getByRole("button", { name: /^Publish map/ }).click();
  await button(desktop, "Delete").click();
  await button(desktop, "Delete task").click();
  await expect(impact).toHaveCount(0);
  await expect(button(web, "Task")).toBeFocused();
});

test("project activity shares manual work, status and the timeline across viewers", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review notes");
  await input.press("Enter");
  await expect(web.getByText("Received: Review notes", { exact: true })).toBeVisible();
  const board = (page: typeof web) => page.getByRole("region", { name: "Project activity" });
  async function show(page: typeof web) {
    await page
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    await expect(board(page).getByRole("button", { name: "Task", exact: true })).toBeEnabled();
  }
  for (const page of [web, desktop]) await show(page);
  await board(desktop).getByRole("button", { name: "Task", exact: true }).click();
  const add = desktop.getByRole("dialog", { name: "Add task" });
  await add.getByLabel("Task title").fill("Confirm screenshots");
  await add.getByRole("button", { name: "Create task" }).click();
  const card = (page: typeof web) =>
    board(page).getByRole("button", { name: /Confirm screenshots/ });
  await expect(card(web)).toContainText("Pending");
  await card(web).click();
  await web
    .getByRole("dialog", { name: "Confirm screenshots" })
    .getByRole("button", { name: "Completed" })
    .click();
  await expect(card(desktop)).toContainText("Completed");
  await board(desktop).getByRole("button", { name: "Timeline" }).click();
  await board(desktop).getByText("Host resources").click();
  await expect(board(desktop).getByRole("img", { name: "RAM utilization" })).toBeVisible();
  await web.reload();
  await show(web);
  await expect(card(web)).toContainText("Completed");
});

test("a finished thread and its manual tasks stay useful on the board", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review notes");
  await input.press("Enter");
  await expect(page.getByText("Received: Review notes", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: /Project activity in / })
    .first()
    .click();
  const board = page.locator(".project-activity");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect.soft(board.getByText("Recently finished")).toBeVisible({ timeout: 2500 });
  await expect
    .soft(board.getByRole("button", { name: /Review notes/ }))
    .toBeVisible({ timeout: 2000 });
  const cards = board.locator(".pa-node");
  for (const title of ["Draft", "Publish"]) {
    await button("Task").click();
    await page.getByLabel("Task title").fill(title);
    await button("Create task").click();
    await expect(cards.filter({ hasText: title })).toBeVisible();
    if (title === "Draft")
      await expect
        .soft(board.locator(".pa-summary"))
        .toHaveText("1 thread · 1 task · 0 PRs", { timeout: 1000 });
  }
  const draft = cards.filter({ hasText: /^Draft/ }),
    publish = cards.filter({ hasText: "Publish" });
  await draft.click();
  await button("Running").click();
  await expect(draft).toContainText("Running");
  await button("Close task").click();
  await expect.soft(cards.first()).toContainText("Draft", { timeout: 1000 });
  await publish.click();
  await button("Edit blockers").click();
  await expect.soft(page.locator('[role="dialog"]')).toHaveCount(1, { timeout: 1000 });
  await page.getByRole("button", { name: /Add blocker for Publish/ }).click();
  await page.getByLabel("Blocked by").selectOption({ index: 1 });
  await button("Add").click();
  await expect(page.getByRole("button", { name: /Remove blocker Draft/ })).toBeVisible();
  await button("Close dependencies").click();
  await expect(button("Edit blockers")).toBeFocused();
  await button("Depends on Draft").press("Enter");
  await expect(page.getByRole("dialog", { name: "Draft", exact: true })).toBeVisible();
  await expect(button("Close task")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(publish).toBeFocused();
  await page.keyboard.press("Enter");
  await button("Completed").click();
  await expect.soft(publish.locator(".pa-state")).toHaveText("Completed", { timeout: 1500 });
  await expect(button("Close task")).toBeFocused();
  await expect.soft(publish).toHaveAttribute("data-blocked", "false", { timeout: 1000 });
  await button("Close task").click();
  await draft.click();
  await button("Edit blockers").click();
  await page.getByRole("button", { name: /Add blocker for Draft/ }).click();
  await expect(page.getByText("No other tasks available.")).toBeVisible();
  await button("Close dependencies").click();
  await button("Rename").click();
  await page.getByLabel("Task title").fill("Draft guide");
  await button("Save title").click();
  await expect(draft).toContainText("Draft guide");
  await expect(button("Rename")).toBeFocused();
  await button("Create draft").click();
  await expect(input).toHaveValue("Draft guide");
  await expect(input).toBeFocused();
  await expect(page.locator(".center .message.user")).toHaveCount(0);
  await input.press("Enter");
  await expect(page.getByText("Received: Draft guide", { exact: true })).toBeVisible();
  await page
    .getByRole("button", { name: /Project activity in / })
    .first()
    .click();
  await expect(board.locator(".pa-recent")).toContainText("Draft guide");
  await publish.click();
  await button("Delete").click();
  await button("Delete task").click();
  await expect(publish).toHaveCount(0);
  await expect(draft).toBeVisible();
});

test("a late draft reply or restore failure leaves the viewer on the blocker they opened", async ({
  workspace,
  page,
}) => {
  const held = Promise.withResolvers<() => void>();
  const restore = Promise.withResolvers<() => void>();
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const { command, id } = JSON.parse(String(message));
      if (command?.type === "draftTask") held.resolve(() => server.send(message));
      else if (command?.action?.type === "setArchived" && !command.action.archived)
        restore.resolve(() => socket.send(JSON.stringify({ id, error: "Restore refused." })));
      else server.send(message);
    });
  });
  await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Prepare release notes");
  await input.press("Enter");
  await expect(page.getByText("Received: Prepare release notes", { exact: true })).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const activity = page.getByRole("button", { name: /Project activity in / }).first();
  await activity.click();
  for (const title of ["Review notes", "Collect sources"]) {
    await button("Task").click();
    await page.getByLabel("Task title").fill(title);
    await button("Create task").click();
  }
  const card = page.locator(".pa-node").filter({ hasText: "Review notes" });
  await card.click();
  await button("Edit blockers").click();
  await page.getByRole("button", { name: /Add blocker for Review notes/ }).click();
  await page.getByLabel("Blocked by").selectOption({ index: 1 });
  await button("Add").click();
  await button("Close dependencies").click();
  await button("Create draft").click();
  const release = await held.promise;
  await button("Depends on Collect sources").click();
  await expect(page.getByRole("dialog", { name: "Collect sources" })).toBeVisible();
  release();
  await expect(button("Create draft")).toBeEnabled();
  await page.getByRole("button", { name: /Prerequisite for .*Review notes/ }).click();
  await button("Continue").click();
  await expect(input).toHaveValue("Review notes");
  await input.press("Enter");
  await expect(page.getByText("Received: Review notes", { exact: true })).toBeVisible();
  await openThreadActions(page, "Review notes");
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await button("Archive").click();
  await activity.click();
  await card.click();
  await button("Restore conversation").click();
  const reject = await restore.promise;
  await button("Depends on Collect sources").click();
  reject();
  await expect(button("Create draft")).toBeEnabled();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
});

test("Manual task titles preserve edits through the limit and create an exact unsent draft", async ({
  page: web,
  pairPhone,
  isolatedPhone: phone,
}) => {
  await phone.setViewportSize({ width: 320, height: 640 });
  const { desktop } = await pairPhone(phone);

  const message = (p: typeof web) => p.getByRole("textbox", { name: "Message", exact: true });
  await message(desktop).fill("Review release notes");
  await message(desktop).press("Enter");
  await expect(web.getByText("Received: Review release notes", { exact: true })).toBeVisible();
  for (const viewer of [desktop, web]) {
    await viewer
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    await expect(button(viewer, "Task")).toBeEnabled();
  }

  await button(desktop, "Task").click();
  const title = desktop.getByRole("textbox", { name: "Task title" });
  const prefix = "Check release notes ".repeat(8);
  for (const suffix of ["Do not publish yet", "Publish immediately"]) {
    await title.clear();
    await title.focus();
    await desktop.keyboard.insertText(prefix + suffix);
    await expect(title).toHaveValue(prefix + suffix);
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(title).toHaveAccessibleDescription(
      `${suffix.length} characters over the 160-character limit.`,
    );
    await expect(button(desktop, "Create task")).toBeDisabled();
    await title.press("Enter");
    await expect(title).toHaveValue(prefix + suffix);
  }
  const cards = web.locator(".pa-node");
  await expect(cards).toHaveCount(0);
  const boundary = "🌿".repeat(159) + "a";
  await title.clear();
  await desktop.keyboard.insertText(" " + boundary + " ");
  await expect(title).toHaveValue(" " + boundary + " ");
  await button(desktop, "Create task").click();
  await expect(cards).toHaveCount(1);
  await cards.getByText(boundary, { exact: true }).click();
  await button(web, "Rename").click();
  await web.setViewportSize({ width: 320, height: 640 });
  const rename = web.getByRole("textbox", { name: "Task title" });
  await expect(rename).toHaveValue(boundary);
  await rename.press("End");
  await rename.press("b");
  await expect(rename).toHaveValue(boundary + "b");
  await expect(rename).toHaveAttribute("aria-invalid", "true");
  await expect(rename).toHaveAccessibleDescription("1 character over the 160-character limit.");
  await expect(button(web, "Save title")).toBeDisabled();
  await rename.press("Escape");
  await cards.getByText(boundary, { exact: true }).click();
  await button(web, "Rename").click();
  await expect(rename).toHaveValue(boundary + "b");
  await expect(button(web, "Save title")).toBeDisabled();
  await rename.press("Enter");
  await expect(desktop.locator(".pa-node")).toContainText(boundary);
  const dialog = web.getByRole("dialog");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  const corrected = "🌿".repeat(77) + " Do not publish";
  await rename.clear();
  await web.keyboard.insertText(corrected);
  await expect(rename).toHaveValue(corrected);
  await expect(rename).toHaveAttribute("aria-invalid", "false");
  await expect(rename).toHaveAccessibleDescription("");
  await button(web, "Save title").click();
  await desktop.locator(".pa-node").getByText(corrected, { exact: true }).click();
  await button(desktop, "Create draft").click();
  await expect(message(desktop)).toHaveValue(corrected);
  await button(phone, "Threads").tap();
  await phone.locator(".phone-threads button").filter({ hasText: "Draft ·" }).tap();
  await expect(message(phone)).toHaveValue(corrected);
  for (const viewer of [desktop, phone]) await expect(viewer.locator(".message")).toHaveCount(0);
});

test("a manual task keeps one editable conversation across viewers and a restart", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = (p: typeof web) => p.getByRole("textbox", { name: "Message", exact: true });
  const button = (p: typeof web, name: string) => p.getByRole("button", { name, exact: true });
  const show = async (p: typeof web) => {
    await p
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    await expect(button(p, "Task")).toBeEnabled();
  };
  const title = "Review orchard map";
  const card = (p: typeof web) => p.locator(".pa-node").filter({ hasText: title });
  await input(desktop).fill("Prepare release notes");
  await input(desktop).press("Enter");
  await expect(web.getByText("Received: Prepare release notes", { exact: true })).toBeVisible();
  await Promise.all([show(desktop), show(web)]);
  await button(desktop, "Task").click();
  await desktop.getByLabel("Task title").fill(title);
  await button(desktop, "Create task").click();
  await Promise.all([card(web).click(), card(desktop).click()]);
  for (const state of ["Completed", "Cancelled"]) {
    await button(web, state).click();
    await expect(button(desktop, state)).toHaveAttribute("aria-pressed", "true");
    await expect(button(desktop, "Create draft")).toHaveCount(0);
  }
  await button(web, "Pending").click();
  await button(desktop, "Create draft").click();
  await expect(input(desktop)).toHaveValue(title);
  await input(desktop).fill("Keep these edits");
  await button(web, "Continue").click();
  await expect(input(web)).toHaveValue("Keep these edits");
  await expect(web.locator(".thread-name")).toHaveCount(2);
  await input(web).press("Enter");
  await expect(desktop.getByText("Received: Keep these edits", { exact: true })).toBeVisible();
  await show(desktop);
  await expect(card(desktop)).toContainText("Pending");
  await card(desktop).click();
  await openThreadActions(web, "Keep these edits");
  await web.getByRole("menuitem", { name: "Archive" }).click();
  await button(web, "Archive").click();
  await button(desktop, "Restore conversation").click();
  await expect(button(desktop, "Continue")).toBeEnabled();
  await expect(web.locator(".thread-name").filter({ hasText: "Keep these edits" })).toBeVisible();
  await button(desktop, "Cancelled").click();
  await expect(button(desktop, "Cancelled")).toHaveAttribute("aria-pressed", "true");
  await workspace.close();
  await workspace.open(peer);
  await show(web);
  await expect(card(web)).toContainText("Cancelled");
  await card(web).click();
  await button(web, "Continue").click();
  await expect(web.getByText("Received: Keep these edits", { exact: true })).toBeVisible();
  await expect(input(web)).toHaveValue("");
  await expect(web.locator(".thread-name")).toHaveCount(2);
});

test("blocker choices and links identify the same tasks across viewers and reordering", async ({
  workspace,
  page: web,
}) => {
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Plan the garden");
  await input.press("Enter");
  await expect(web.getByText("Received: Plan the garden", { exact: true })).toBeVisible();
  const show = async (page: typeof web) => {
    await page
      .getByRole("button", { name: /Project activity in / })
      .first()
      .click();
    await expect(page.locator(".project-activity")).toBeVisible();
  };
  const button = (page: typeof web, name: string) =>
    page.getByRole("button", { name, exact: true });
  const cards = (page: typeof web) => page.locator(".pa-node");
  await Promise.all([show(web), show(desktop)]);
  for (const [index, title] of ["Label pots", "Label pots", "Check mulch", "East plan"].entries()) {
    await button(web, "Task").click();
    await web.getByLabel("Task title").fill(title);
    await button(web, "Create task").click();
    await expect(cards(desktop)).toHaveCount(index + 1);
  }
  const east = (page: typeof web) => cards(page).filter({ hasText: /^East plan/ });
  await expect(cards(web)).toHaveCount(4);
  const ids = await cards(web).evaluateAll((nodes) => nodes.map((node) => node.dataset.run!));
  const picker = web.getByLabel("Blocked by");
  const add = button(web, "Add");
  const open = web.getByRole("button", { name: /Add blocker for East plan/ });
  const option = (id: string) => picker.locator('option[value="' + id + '"]');
  const old = ids[0]!,
    next = ids[1]!;
  await east(web).click();
  await button(web, "Edit blockers").click();
  await open.click();
  await picker.press("l");
  await expect(picker).toHaveValue(next);
  await picker.press("l");
  await expect(picker).toHaveValue(old);
  const labels = await cards(web).locator("strong").allTextContents();
  const first = labels[0]!,
    second = labels[1]!;
  expect(first).not.toBe(second);
  const names = await Promise.all([old, next].map((id) => option(id).innerText()));
  for (const [index, label] of [first, second].entries()) {
    const ref = label.match(/#\S+/)?.[0];
    expect(ref).toBeTruthy();
    expect(names[index]).toContain(ref);
  }
  await cards(desktop).first().click();
  await button(desktop, "Running").click();
  await expect(cards(web).first()).toContainText("Running");
  await button(desktop, "Close task").click();
  await expect.poll(() => picker.locator("option").nth(1).getAttribute("value")).toBe(old);
  await expect(picker).toHaveValue(old);
  await expect(option(old)).toHaveText(names[0]!);
  await expect(option(next)).toHaveText(names[1]!);
  await expect(cards(desktop).locator("strong")).toHaveText(labels);
  await cards(desktop)
    .filter({ hasText: /^Check mulch/ })
    .click();
  await button(desktop, "Running").click();
  await expect.poll(() => picker.locator("option").nth(1).getAttribute("value")).toBe(ids[2]);
  await expect(picker).toHaveValue(old);
  await expect(add).toBeEnabled();
  await button(desktop, "Close task").click();
  // A direction mark changes the saved title without changing its visible name.
  await cards(desktop).first().click();
  await button(desktop, "Rename").click();
  await desktop.getByLabel("Task title").fill("Label pots\u200e");
  await button(desktop, "Save title").click();
  await expect(picker).toHaveValue("");
  await expect(add).toBeDisabled();
  await expect(cards(web).locator("strong")).toHaveText(labels);
  await expect(option(old)).toHaveText(names[0]!);
  await button(desktop, "Close task").click();
  await picker.selectOption(old);
  for (const [i, id] of [old, next].entries()) {
    if (i) {
      await open.click();
      await picker.selectOption(id);
    }
    await add.click();
    await expect(web.locator(".task-edge")).toHaveCount(i + 1);
  }
  await open.click();
  await picker.selectOption(ids[2]!);
  await cards(desktop)
    .filter({ hasText: /^Check mulch/ })
    .click();
  await button(desktop, "Rename").click();
  await desktop.getByLabel("Task title").fill("Remove oak");
  await button(desktop, "Save title").click();
  await expect(option(ids[2]!)).toContainText("Remove oak");
  await expect(picker).toHaveValue("");
  await expect(add).toBeDisabled();
  await expect(web.getByRole("alert")).toContainText("Choose a blocker again");
  await picker.selectOption(ids[2]!);
  await expect(add).toBeEnabled();
  await button(web, "Cancel").click();
  await desktop.reload();
  await show(desktop);
  const link = (page: typeof web, title: string) => button(page, "Depends on " + title);
  for (const [title, state] of [
    [first, "Running"],
    [second, "Pending"],
  ] as const) {
    await east(desktop).click();
    await expect(desktop.getByRole("button", { name: /^Depends on / })).toHaveCount(2);
    await link(desktop, title).click();
    await expect(desktop.getByRole("dialog", { name: title, exact: true })).toBeVisible();
    await expect(button(desktop, state)).toHaveAttribute("aria-pressed", "true");
    await button(desktop, "Close task").click();
  }
  const remove = web.getByRole("button", { name: /Remove blocker Label pots/ });
  await expect(remove).toHaveCount(2);
  await remove.and(web.getByRole("button", { name: first.match(/#\S+/)![0] })).click();
  await expect(remove).toHaveCount(1);
  await web.reload();
  await show(web);
  await east(web).click();
  await expect(link(web, first)).toHaveCount(0);
  await expect(link(web, second)).toBeVisible();
  await expect(cards(web).locator("strong")).toHaveText([first, second, "Remove oak", "East plan"]);
});

function taskBoard(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = page.getByLabel("Task title");
  const card = (name: string) =>
    page.locator(".pa-node").filter({ has: page.getByText(name, { exact: true }) });
  return {
    button,
    title,
    card,
    open: () =>
      page
        .getByRole("button", { name: /Project activity in / })
        .first()
        .click(),
    async create(text: string) {
      await button("Task").click();
      await title.fill(text);
      await button("Create task").click();
      await expect(card(text)).toBeVisible();
    },
    async rename(text: string) {
      await button("Rename").click();
      await title.fill(text);
    },
  };
}

test("manual task titles survive unrelated updates, a rejected save and a competing rename", async ({
  workspace,
  page,
}) => {
  const held = Promise.withResolvers<() => void>();
  let hold = true;
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const { command } = JSON.parse(String(message));
      if (hold && command?.type === "editWork" && command.edit.action === "rename") {
        hold = false;
        held.resolve(() => server.send(message));
      } else server.send(message);
    });
  });
  const desktop = await workspace.open(peer);
  const input = desktop.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Garden plan");
  await input.press("Enter");
  await expect(page.getByText("Received: Garden plan", { exact: true })).toBeVisible();
  const web = taskBoard(page);
  const other = taskBoard(desktop);
  await web.open();
  await other.open();
  await web.create("Bed plan east");
  await web.create("Bed plan west");
  await web.card("Bed plan east").click();
  const text = "  Check the sprinklers  ";
  await web.rename(text);
  await other.card("Bed plan west").click();
  await other.button("Running").click();
  await expect(web.card("Bed plan west")).toContainText("Running");
  await expect(web.button("Save title")).toBeEnabled();
  await web.button("Save title").click();
  const release = await held.promise;
  await other.button("Completed").click();
  await expect(other.card("Bed plan west")).toContainText("Completed");
  release();
  await expect(page.getByRole("dialog")).toContainText("Tasks changed");
  await expect(web.title).toHaveValue(text);
  await expect(other.card("Bed plan east")).toBeVisible();
  await expect(web.card("Bed plan west")).toContainText("Completed");
  await other.button("Close task").click();
  await other.card("Bed plan east").click();
  await other.rename("Rotate seedlings");
  await web.button("Save title").click();
  await expect(desktop.getByRole("dialog", { name: text.trim() })).toBeVisible();
  await expect(other.title).toHaveValue("Rotate seedlings");
  await expect(other.button("Save title")).toBeDisabled();
  await other.button("Close task").click();
  await other.card(text.trim()).click();
  await other.button("Rename").click();
  await expect(other.title).toHaveValue("Rotate seedlings");
  await expect(other.button("Save title")).toBeDisabled();
  await web.button("Delete").click();
  await other.button("Keep my title").click();
  await expect(web.card(text.trim())).toBeVisible();
  await other.button("Save title").click();
  await expect(web.card("Rotate seedlings")).toBeVisible();
  await expect(web.button("Delete task")).toBeDisabled();
  await web.button("Cancel").click();
  await web.rename(text);
  await other.button("Delete").click();
  await other.button("Delete task").click();
  await expect(web.card("Rotate seedlings")).toHaveCount(0);
  await expect(web.card("Bed plan west")).toContainText("Completed");
  await web.card("Bed plan west").click();
  await web.rename(text);
  await web.button("Close task").click();
  await web.button("Unsaved edits").click();
  const copies = page.getByRole("dialog", { name: "Unsaved edits" });
  const removed = "Task title · Garden plan · Last reviewed as “Rotate seedlings”";
  const neighbor = "Task title · Garden plan · Last reviewed as “Bed plan west”";
  await expect(copies.getByRole("textbox", { name: removed })).toHaveValue(text);
  await expect(copies.getByRole("textbox", { name: neighbor })).toHaveValue(text);
  await copies
    .getByRole("button", { name: "Discard local copy · Unsaved edits · " + removed })
    .click();
  await expect(page.getByRole("dialog", { name: "Discard changes?" })).toContainText(removed);
  await web.button("Discard changes").click();
  await expect(copies.getByRole("textbox", { name: removed })).toHaveCount(0);
  await expect(copies.getByRole("textbox", { name: neighbor })).toHaveValue(text);
  await copies.getByRole("button", { name: "Close", exact: true }).click();
  await web.card("Bed plan west").click();
  await web.button("Rename").click();
  await expect(web.title).toHaveValue(text);
  await web.button("Discard edit").click();
  await web.button("Discard changes").click();
  await web.button("Close task").click();
  await expect(web.button("Unsaved edits")).toHaveCount(0);
  await expect(other.card("Bed plan west")).toContainText("Completed");
  await expect(other.card(text.trim())).toHaveCount(0);
});

test("manual task titles stay local across dismissal and blocker navigation", async ({
  workspace,
  page,
}) => {
  const held = Promise.withResolvers<() => void>();
  await page.routeWebSocket("**/client", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const { command, id } = JSON.parse(String(message));
      if (command?.type === "editWork" && command.edit.action === "rename")
        held.resolve(() => socket.send(JSON.stringify({ id, error: "Rename refused." })));
      else server.send(message);
    });
  });
  const desktop = await workspace.open(peer);
  const other = taskBoard(desktop);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Garden plan");
  await input.press("Enter");
  await expect(page.getByText("Received: Garden plan", { exact: true })).toBeVisible();
  const { open, button, title, card, create, rename } = taskBoard(page);
  const canLeave = () =>
    page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await open();
  await create("Water garden");
  await create("Connect hose");
  await button("Task").click();
  await title.fill("  New bed  ");
  await title.press("Escape");
  expect(await canLeave()).toBe(false);
  await button("Task").click();
  await expect(title).toHaveValue("  New bed  ");
  await expect(button("Create task")).toBeDisabled();
  await button("Close task").click();
  await button("Unsaved edits").click();
  const discard = page.getByRole("button", {
    name: /^Discard local copy · Unsaved edits · New task · Started in “.+”$/,
  });
  await discard.click();
  await button("Keep editing").click();
  await expect(page.getByRole("dialog").getByRole("textbox")).toHaveValue("  New bed  ");
  await discard.click();
  await button("Discard changes").click();
  await expect(button("Unsaved edits")).toHaveCount(0);
  expect(await canLeave()).toBe(true);
  await card("Water garden").click();
  await rename("  Water roses  ");
  await other.open();
  await other.card("Water garden").click();
  await other.button("Edit blockers").click();
  await desktop.getByRole("button", { name: /Add blocker for Water garden/ }).click();
  await desktop.getByLabel("Blocked by").selectOption({ index: 1 });
  await other.button("Add").click();
  await expect(button("Depends on Connect hose")).toBeVisible();
  await expect(button("Save title")).toBeEnabled();
  await expect(title).toHaveValue("  Water roses  ");
  await button("Save title").click();
  const reject = await held.promise;
  await button("Depends on Connect hose").click();
  reject();
  await expect(button("Rename")).toBeEnabled();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  await button("Rename").click();
  await expect(title).toHaveValue("Connect hose");
  await page.getByRole("button", { name: /Prerequisite for .*Water garden/ }).click();
  await button("Rename").click();
  await expect(title).toHaveValue("  Water roses  ");
  await button("Open parent thread").click();
  await open();
  await card("Water garden").click();
  await button("Rename").click();
  await expect(title).toHaveValue("  Water roses  ");
  await title.fill("Water garden");
  expect(await canLeave()).toBe(true);
  await expect(button("Save title")).toBeDisabled();
});
