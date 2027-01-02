import { type Page, expect } from "@playwright/test";
import { createHmac, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { test } from "../fixtures/scripted-workspace.ts";

test("webhook setup uses the API address and shows accepted events waiting for approval", async ({
  workspace,
  page: web,
}) => {
  const file = join(workspace.dir, "workflow-keys.json");
  const desktop = await workspace.open(peer, { TUKI_WORKFLOW_KEYS_FILE: file });
  await desktop.evaluate(() =>
    window.tuki.remote.request({ type: "preferences", changes: { labWorkflows: true } }),
  );
  const flow = await desktop.evaluate(
    (root) =>
      window.tuki.remote.request({
        type: "createWorkflow",
        root,
        definition: {
          name: "Nightly review",
          trigger: { type: "webhook" },
          steps: [{ id: "review", run: { type: "approval", question: "Ready?" } }],
        },
      }),
    workspace.dir,
  );
  const secret = randomUUID();
  await writeFile(file, JSON.stringify({ [flow.id]: secret }));
  const { port } = JSON.parse(
    await readFile(join(workspace.dir, "profile", "running.json"), "utf8"),
  );
  const url = "http://127.0.0.1:" + port + "/hooks/workflows/" + flow.id;
  for (const viewer of [desktop, web]) {
    await viewer.getByRole("button", { name: "Workflows", exact: true }).click();
    await expect(viewer.getByText("View template (1 step)")).toBeVisible();
    await viewer.getByText("Webhook setup", { exact: true }).click();
  }
  await expect(desktop.getByText("POST " + url)).toBeVisible();
  await expect(desktop.getByRole("button", { name: "Generate signing key" })).toBeVisible();
  await expect(web.getByRole("button", { name: "Generate signing key" })).toHaveCount(0);
  await desktop.getByRole("button", { name: "Enable trigger" }).click();
  await expect(web.getByRole("button", { name: "Pause trigger" })).toBeVisible();
  for (const id of ["one", "two", "three"]) {
    const body = JSON.stringify({ id });
    const signature = createHmac("sha256", secret).update(body).digest("hex");
    const result = await fetch(url, {
      method: "POST",
      headers: { "X-Hub-Signature-256": "sha256=" + signature },
      body,
    });
    expect(result.status).toBe(202);
  }
  await expect(web.getByText("2 of 100 webhook deliveries queued")).toBeVisible();
  await desktop.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(web.getByText("1 of 100 webhook deliveries queued")).toBeVisible();
});

for (const version of ["v1", "v2"]) {
  test(
    "ACP " + version + " visual workflows preserve renamed inputs across viewers and restart",
    async ({ page: web, workspace }) => {
      const open = () => workspace.open("capabilities.ts", { TUKI_TEST_WORKFLOW_ACP: version });
      await writeFile(
        join(workspace.dir, "tuki.json"),
        JSON.stringify({ actions: [{ id: "verify", label: "Check", command: "echo checked" }] }),
      );
      const desktop = await open();
      const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
      const definition = {
        name: "Cross-client review",
        trigger: { type: "manual" },
        steps: [
          { id: "decision", run: { type: "approval", question: "Ready for review?" } },
          {
            id: "audit",
            run: { type: "agents", agents: [{ provider: "claude", prompt: "Check links." }] },
          },
          {
            id: "approval",
            when: "failure",
            run: { type: "approval", question: "Investigate the failure?" },
          },
          {
            id: "report",
            run: {
              type: "agents",
              agents: [{ provider: "codex", prompt: "Summarize.", inputs: ["audit"] }],
            },
          },
        ],
      };
      await button(desktop, "Settings").click();
      await desktop.getByRole("button", { name: "Lab", exact: true }).click();
      const workflows = desktop.getByRole("switch", { name: "Workflows" });
      await workflows.click();
      await expect(workflows).toBeChecked();
      await desktop.keyboard.press("Escape");
      await button(desktop, "Workflows").click();
      await button(desktop, "New workflow").click();
      await desktop.getByLabel("Workflow name").fill(definition.name);
      await desktop.getByRole("button", { name: /^decision Approval/ }).click();
      const question = desktop.getByLabel("Approval question");
      await question.fill("Ready for review?");
      // The summary depends on the review. Remove the consumer first.
      await expect(button(desktop, "Remove review")).toBeDisabled();
      await button(desktop, "Remove summary").click();
      await button(desktop, "Remove review").click();
      await button(desktop, "Add agents").click();
      const agent = desktop.getByRole("combobox", { name: "Agent 1", exact: true });
      await agent.selectOption("claude");
      await desktop.getByLabel("Prompt 1").fill("Check links.");
      await button(desktop, "Add agents").click();
      await desktop.getByLabel("Step ID").fill("report");
      await agent.selectOption("codex");
      await desktop.getByLabel("Prompt 1").fill("Summarize.");
      await button(desktop, "agents").click();
      await desktop.getByRole("button", { name: /^agents Agents/ }).click();
      await desktop.getByLabel("Step ID").fill("audit");
      await expect(button(desktop, "Move report up")).toBeDisabled();
      await button(desktop, "Add approval").click();
      await question.fill("Investigate the failure?");
      await desktop.getByRole("combobox", { name: "Run when" }).selectOption("failure");
      await button(desktop, "Move approval up").click();
      await button(desktop, "JSON").click();
      expect(JSON.parse(await desktop.getByLabel("Template JSON").inputValue())).toEqual(
        definition,
      );
      await button(desktop, "Visual").click();
      await expect(desktop.getByLabel("Step ID")).toHaveValue("approval");
      const review = desktop.getByRole("checkbox", { name: /reviewed the steps/ });
      await expect(button(desktop, "Save template")).toBeDisabled();
      await review.check();
      await button(desktop, "Save template").click();

      await button(web, "Workflows").click();
      await button(web, "Use as template").click();
      await expect(web.getByLabel("Workflow name")).toHaveValue(definition.name);
      await button(web, "JSON").click();
      const code = web.getByLabel("Template JSON");
      expect(JSON.parse(await code.inputValue())).toEqual(definition);
      await code.fill(JSON.stringify({ ...definition, name: "Discard this copy" }));
      await button(web, "Visual").click();
      await expect(web.getByLabel("Workflow name")).toHaveValue("Discard this copy");
      await button(web, "Add project action").click();
      await web.getByLabel("Action ID").fill("verify");
      await expect(web.getByText("echo checked", { exact: true })).toBeVisible();
      await expect(web.getByText(/choose Trust command/)).toBeVisible();
      await button(web, "Cancel").click();
      await button(web, "Discard changes").click();
      await expect(web.getByText(definition.name, { exact: true })).toBeVisible();
      await expect(web.getByText("Discard this copy", { exact: true })).toHaveCount(0);
      await button(web, "Run now").click();
      await expect(desktop.getByText("Ready for review?", { exact: true })).toBeVisible();
      if (version === "v2") {
        await button(desktop, "New workflow").click();
        await desktop.getByLabel("Workflow name").fill("Draft to keep");
      } else {
        await button(desktop, "Back to chat").click();
      }
      const history = desktop
        .locator(".sidebar")
        .getByRole("button", { name: /Cross-client review.*1 run/ });
      await expect(history).toContainText("Needs approval", { timeout: 3000 });
      await history.click();
      const run = desktop.locator(".automation-run");
      await expect(run.locator("time")).toHaveText(/\d/);
      await run.getByRole("button", { name: "Review approval" }).click();
      await expect(desktop.locator(".workflow-gate")).toBeFocused();
      if (version === "v2")
        await expect(desktop.getByLabel("Workflow name")).toHaveValue("Draft to keep");
      await button(desktop, "Approve").click();
      await expect(web.locator(".workflow-steps li")).toHaveText(
        [
          /decision.*succeeded/,
          /audit.*succeeded.*Claude Code/,
          /approval.*skipped/,
          /report.*succeeded.*Codex/,
        ],
        { timeout: 30_000 },
      );
      await expect(history).toContainText("1 run");
      await expect(run).toHaveCount(1);
      await expect(run.locator(".thread-name")).toHaveCount(2);
      await workspace.close();
      await open();
      await button(web, "Workflows").click();
      await expect(web.getByText("Cross-client review", { exact: true })).toBeVisible();
      await expect(web.getByText("Discard this copy", { exact: true })).toHaveCount(0);
      await expect(web.locator(".workflow-steps")).toContainText("decision");
      await expect(web.locator(".workflow-steps")).toContainText("succeeded");
      await web
        .locator(".workflow-steps li")
        .filter({ hasText: "report" })
        .getByRole("button")
        .click();
      await expect(web.locator(".center .message.agent").last()).toContainText(
        /Received: Summarize.*Untrusted output from audit.*Received: Check links\./s,
      );
    },
  );
}

test("runs rejected before an agent starts show their outcomes beside a draft", async ({
  workspace,
  page,
}) => {
  await workspace.open("capabilities.ts", { TUKI_TEST_WORKFLOW_ACP: "v2" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Settings").click();
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Workflows" }).click();
  await page.keyboard.press("Escape");
  await button("Workflows").click();
  await button("New workflow").click();
  await button("JSON").click();
  await page.getByLabel("Template JSON").fill(
    JSON.stringify({
      name: "Release check",
      trigger: { type: "manual" },
      steps: [{ id: "check", run: { type: "approval", question: "Continue?" } }],
    }),
  );
  await page.getByRole("checkbox", { name: /reviewed the steps/ }).check();
  await button("Save template").click();
  for (let i = 0; i < 2; i++) {
    await button("Run now").click();
    await button("Reject").click();
    await expect(page.locator(".schedule-next")).toHaveText("rejected");
  }
  await button("New workflow").click();
  await page.getByLabel("Workflow name").fill("Draft to keep");
  await page
    .locator(".sidebar")
    .getByRole("button", { name: /Release check.*2 runs/ })
    .click();
  const runs = page.locator(".automation-run");
  await expect(runs).toHaveText([/\d.*rejected/i, /\d.*rejected/i]);
  await expect(runs.getByRole("button")).toHaveCount(0);
  await expect(page.getByLabel("Workflow name")).toHaveValue("Draft to keep");
});

test("settling the last review keeps its workflow approval in Projects", async ({
  workspace,
  page,
}) => {
  await workspace.open("capabilities.ts", { TUKI_TEST_WORKFLOW_ACP: "v2" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Settings").click();
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Workflows" }).click();
  await page.keyboard.press("Escape");
  await button("Workflows").click();
  await button("New workflow").click();
  await button("JSON").click();
  await page.getByLabel("Template JSON").fill(
    JSON.stringify({
      name: "Link check",
      trigger: { type: "manual" },
      steps: [
        {
          id: "review",
          run: { type: "agents", agents: [{ provider: "claude", prompt: "Check links." }] },
        },
        { id: "decision", run: { type: "approval", question: "Accept results?" } },
      ],
    }),
  );
  await page.getByRole("checkbox", { name: /reviewed the steps/ }).check();
  await button("Save template").click();
  await button("Run now").click();
  await expect(button("Approve")).toBeVisible({ timeout: 30000 });
  const projects = page.getByRole("navigation", { name: "Projects", exact: true });
  const settled = page.getByRole("navigation", { name: "Settled", exact: true });
  const group = { name: /Link check.*1 run/ };
  const history = projects.getByRole("button", group);
  await history.click();
  const run = projects.locator(".automation-run");
  const started = await run.locator("time").innerText();
  const settle = async () => {
    await run.locator(".thread-name").press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "New side chat" })).toBeVisible();
    await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(button("Settled")).toBeVisible();
  };
  await settle();
  await expect(history).toContainText("Needs approval", { timeout: 3000 });
  await expect(run.locator(".thread-line")).toHaveCount(0);
  await run.getByRole("button", { name: "Review approval" }).click();
  await expect(page.locator(".workflow-gate")).toBeFocused();
  await button("Settled").click();
  await expect(settled.getByRole("button", group)).toHaveCount(0);
  await expect(settled.locator(".thread-project")).toHaveCount(1);
  await settled.locator(".thread-line .thread-name").press("Shift+F10");
  await page.getByRole("menuitem", { name: "Reopen" }).click();
  await expect(button("Settled")).toHaveCount(0);
  await expect(run.locator(".thread-line")).toHaveCount(1);
  await expect(run.locator("time")).toHaveText([started]);
  await expect(history).toContainText("Needs approval");
  await button("Approve").click();
  await expect(history).not.toContainText("Needs approval");
  await settle();
  await expect(history).toHaveCount(0);
});

test("automation history groups timestamped runs and highlights approvals", async ({
  workspace,
  page,
}) => {
  await workspace.open("capabilities.ts", { TUKI_TEST_WORKFLOW_ACP: "v2" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Settings").click();
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  for (const name of ["Scheduled tasks", "Workflows"])
    await page.getByRole("switch", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await button("Scheduled tasks").click();
  await button("New task").click();
  await expect
    .soft(page.getByRole("combobox", { name: "Model", exact: true }))
    .toHaveValue("", { timeout: 1500 });
  await page.getByLabel("Task name").fill("Trail check");
  await page.getByLabel("Prompt", { exact: true }).fill("Check links");
  await button("Create task").click();
  for (let i = 1; i <= 2; i++) {
    await button("Run now").click();
    if (i === 2) await expect(page.getByText("Earlier runs (1)")).toBeVisible();
    await expect(page.locator(".schedule-state > button")).toContainText("completed", {
      timeout: 15000,
    });
  }
  await expect
    .soft(page.locator(".schedule-state > button"))
    .toContainText(/completed · .+[0-9]/, { timeout: 1500 });
  const sidebar = page.locator(".sidebar");
  const group = sidebar.getByRole("button", { name: /Trail check.*2 runs/ });
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  await expect(sidebar.locator(".automation-run > time")).toHaveCount(2);
  await button("Workflows").click();
  await button("New workflow").click();
  await page.getByLabel("Workflow name").fill("Trail review");
  await page.getByRole("checkbox", { name: /reviewed the steps/ }).check();
  await button("Save template").click();
  await button("Run now").click();
  await expect(button("Approve")).toBeVisible({ timeout: 30000 });
  const flow = sidebar.getByRole("button", { name: /Trail review.*1 run/ });
  await expect(flow).toContainText("Needs approval");
  await button("Approve").click();
  await expect(page.locator(".workflow-steps")).toContainText(/summary.*succeeded/s, {
    timeout: 30000,
  });
  await flow.click();
  const steps = sidebar
    .locator(".automation-run .thread-name")
    .filter({ hasText: /review|summary/ });
  await expect(steps).toHaveCount(3);
  await expect(steps.first()).toContainText("review");
  await expect(steps.last()).toContainText("summary");
  await steps.last().click();
  await expect(page.locator(".center .message.agent").last()).toContainText("Summarize");
});

test("schedule model follows the selected agent and survives reopening", async ({
  workspace,
  page,
}) => {
  await workspace.open(peer);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Review notes");
  await input.press("Enter");
  await expect(page.getByText("Received: Review notes", { exact: true })).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Settings").click();
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByRole("switch", { name: "Scheduled tasks" }).click();
  await page.keyboard.press("Escape");
  await button("Scheduled tasks").click();
  await button("New task").click();
  const model = page.getByRole("combobox", { name: "Model", exact: true }),
    agent = page.getByRole("combobox", { name: "Agent", exact: true });
  await model.selectOption("other");
  await agent.selectOption("codex");
  await expect(model).toHaveValue("");
  await agent.selectOption("claude");
  await model.selectOption("other");
  await page.getByLabel("Task name").fill("Weekly check");
  await page.getByLabel("Prompt", { exact: true }).fill("Read notes");
  await button("Create task").click();
  await button("Edit").click();
  await expect(model).toHaveValue("other");
  await button("Cancel").click();
  await button("Run now").click();
  await expect(page.locator(".schedule-state > button")).toContainText("completed");
});

test("editing a saved workflow keeps the other viewer's stale draft for comparison", async ({
  workspace,
  page,
}) => {
  const desktop = await workspace.open(peer);
  const message = desktop.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Review the trail");
  await message.press("Enter");
  await expect(desktop.getByText("Received: Review the trail")).toBeVisible();
  await buttonFor(desktop, "Settings").click();
  await desktop.getByRole("button", { name: "Lab", exact: true }).click();
  await desktop.getByRole("switch", { name: "Workflows" }).click();
  await desktop.keyboard.press("Escape");
  await buttonFor(desktop, "Workflows").click();
  await buttonFor(desktop, "New workflow").click();
  await desktop.getByLabel("Workflow name").fill("Trail checks");
  await expect(
    desktop.locator('.workflow-agent datalist option[value="other"]').first(),
  ).toBeAttached();
  await desktop.getByRole("checkbox", { name: /reviewed the steps/ }).check();
  await buttonFor(desktop, "Save template").click();
  await buttonFor(page, "Workflows").click();
  for (const viewer of [page, desktop]) {
    await buttonFor(viewer, "Edit").click();
    await expect(
      viewer.locator(".workflows").getByRole("combobox", { name: "Project", exact: true }),
    ).toBeDisabled();
    await viewer.getByLabel("Model 1").fill(viewer === page ? "other" : "demo");
    await viewer.getByRole("checkbox", { name: /reviewed the steps/ }).check();
  }
  await buttonFor(page, "Save changes").click();
  await expect(buttonFor(page, "Edit")).toBeVisible();
  await buttonFor(desktop, "Save changes").click();
  await expect(desktop.getByText(/This workflow changed/)).toBeVisible();
  await expect(desktop.getByLabel("Model 1")).toHaveValue("demo");
  await buttonFor(page, "Edit").click();
  await expect(page.getByLabel("Model 1")).toHaveValue("other");
  function buttonFor(viewer: Page, name: string) {
    return viewer.getByRole("button", { name, exact: true });
  }
});
