import { type Page, expect } from "@playwright/test";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { peer } from "@tuki/testing/paths";
import { startAgent, test } from "../fixtures/scripted-workspace.ts";

test("installed Claude adapter keeps the provider name on both viewers", async ({
  workspace,
  page: web,
}) => {
  const profile = join(workspace.dir, "profile");
  await mkdir(profile);
  await writeFile(
    join(profile, "agents.json"),
    JSON.stringify({
      "registry-claude-acp": {
        name: "Claude Agent",
        version: "1.0.0",
        enabled: true,
        command: [process.execPath, peer],
      },
    }),
  );
  const desktop = await workspace.open(peer);
  for (const page of [desktop, web]) {
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Threads", exact: true }).click();
    await page.getByRole("button", { name: "Default model", exact: true }).click();
    await expect(
      page.locator('[role="option"][data-value="registry-claude-acp"]'),
    ).toHaveAccessibleName("Claude Code");
  }
});

const picker = (page: Page) => page.getByRole("button", { name: /^Select model,/ });
async function closePicker(page: Page) {
  await page.keyboard.press("Escape");
  await expect(message(page)).toBeFocused();
}

const message = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const mode = (page: Page) => page.getByRole("combobox", { name: "Access", exact: true });
const fast = (page: Page) => page.getByRole("group", { name: "Speed", exact: true });
const speed = (page: Page, name: string) => fast(page).getByRole("button", { name, exact: true });
async function review(page: Page, confirm: boolean, full = false) {
  const action = full ? "Allow full access" : "Change approvals";
  const dialog = page.getByRole("dialog", { name: action + "?" });
  if (full) await expect(dialog).toContainText("outside your project");
  else await expect(dialog).toContainText("review");
  await dialog.getByRole("button", { name: confirm ? action : "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test("ACP v1 keeps legacy approvals and current settings across both pickers", async ({
  page: web,
  workspace,
}) => {
  const desktop = await workspace.open("session-options.ts", { TUKI_TEST_PREVIEW: "v1-legacy" });
  await startAgent(desktop);
  for (const viewer of [desktop, web]) {
    await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Basic");
    await picker(viewer).click();
    await expect(mode(viewer).locator("option:checked")).toHaveText("plan");
  }
  await speed(web, "Fast").click();
  await expect(speed(desktop, "Fast")).toHaveAttribute("aria-pressed", "true");
  await expect(mode(desktop).locator("option:checked")).toHaveText("plan");
  await mode(desktop).selectOption({ label: "project-review" });
  await review(desktop, true);
  await expect(mode(web).locator("option:checked")).toHaveText("project-review");
  await expect(speed(web, "Fast")).toHaveAttribute("aria-pressed", "true");
  await web.reload();
  await picker(web).click();
  await expect(mode(web).locator("option:checked")).toHaveText("project-review");
  await expect(speed(web, "Fast")).toHaveAttribute("aria-pressed", "true");
  await mode(web).selectOption({ label: "Full access" });
  await review(web, true, true);
  await expect(mode(desktop).locator("option:checked")).toHaveText("Full access");
  await closePicker(web);
  const message = web.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("Update options");
  await message.press("Enter");
  await expect(picker(desktop)).toHaveAccessibleName("Select model, Claude Code, Plus");
  await expect(mode(desktop).locator("option:checked")).toHaveText("plan");
  await expect(speed(desktop, "Fast")).toHaveAttribute("aria-pressed", "true");
});

for (const version of ["v1", "v2"]) {
  test(`ACP ${version} defers model and effort until the next message`, async ({
    page: web,
    workspace,
  }) => {
    const desktop = await workspace.open("session-options.ts", {
      TUKI_TEST_PREVIEW: version + "-queued",
    });
    const [editor, other] = version === "v1" ? [desktop, web] : [web, desktop];
    await startAgent(editor);
    await expect(picker(editor)).toHaveAccessibleName("Select model, Claude Code, Basic Low");
    const hold = join(workspace.dir, "hold");
    const writes = async () =>
      (await readFile(join(workspace.dir, "requests.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .slice(1)
        .map(({ method, params }) => [
          method,
          params.configId ?? params.prompt[0].text,
          params.value ?? null,
        ]);
    await writeFile(hold, "");
    try {
      await message(editor).fill("Current");
      await message(editor).press("Enter");
      await expect.poll(writes).toEqual([["session/prompt", "Current", null]]);
      await picker(editor).click();
      await editor.getByRole("option", { name: "Plus" }).click();
      await expect(picker(other)).toHaveAccessibleName(/Next Plus$/);
      await editor.getByRole("button", { name: "High", exact: true }).click();
      await expect(picker(other)).toHaveAccessibleName(/Next Plus High$/);
      await editor.getByRole("button", { name: "Done", exact: true }).click();
      await expect(message(editor)).toBeFocused();
      await message(editor).fill("Next");
      await message(editor).press("Enter");
      await expect(other.getByRole("region", { name: "Queued messages" })).toContainText(
        "Plus \u00b7 High",
      );
      expect(await writes()).toEqual([["session/prompt", "Current", null]]);
    } finally {
      await unlink(hold);
    }
    await expect.poll(writes).toEqual([
      ["session/prompt", "Current", null],
      ["session/set_config_option", "model", "plus"],
      ["session/set_config_option", "reasoning_effort", "high"],
      ["session/prompt", "Next", null],
    ]);
    for (const viewer of [editor, other]) {
      await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Plus High");
      await expect(viewer.getByRole("region", { name: "Queued messages" })).toHaveCount(0);
    }
  });

  for (const client of ["Electron", "web"]) {
    test(`ACP ${version} confirms custom modes and applies live settings from ${client}`, async ({
      page: web,
      workspace,
    }) => {
      const log = join(workspace.dir, "requests.jsonl");
      const desktop = await workspace.open("session-options.ts", {
        TUKI_TEST_PREVIEW: version + "-live",
      });
      const [page, observer] = client === "Electron" ? [desktop, web] : [web, desktop];
      const writes = async () =>
        (await readFile(log, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.method !== "session/new");
      const write = (configId: string, value: string | boolean) => ({
        method: "session/set_config_option",
        params: {
          sessionId: "fixture",
          configId,
          value,
          ...(typeof value === "boolean"
            ? { type: "boolean" }
            : version === "v2" && { type: "id" }),
        },
      });

      await startAgent(page);
      for (const viewer of [page, observer]) {
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Basic");
        await picker(viewer).click();
        await expect(mode(viewer).locator("option:checked")).toHaveText("Plan");

        await expect(mode(viewer).getByRole("option", { name: "Bypass review" })).toHaveCount(0);
        await expect(speed(viewer, "Standard")).toHaveAttribute("aria-pressed", "true");
      }
      await mode(page).selectOption({ label: "Project review" });
      await review(page, false);
      await mode(page).selectOption({ label: "Full access" });
      await review(page, false, true);
      await expect(mode(page).locator("option:checked")).toHaveText("Plan");
      // Use the next acknowledged write as a barrier for the cancelled change.
      await speed(page, "Fast").click();
      await expect(speed(observer, "Fast")).toHaveAttribute("aria-pressed", "true");
      await expect(mode(observer).locator("option:checked")).toHaveText("Plan");
      expect(await writes()).toEqual([write("fast", true)]);

      const hold = join(workspace.dir, "hold");
      await writeFile(hold, "");
      try {
        await mode(page).selectOption({ label: "Project review" });
        await review(page, true);
        await expect.poll(writes).toEqual([write("fast", true), write("mode", "custom-review")]);
        for (const viewer of [page, observer]) {
          await expect(mode(viewer).locator("option:checked")).toHaveText("Plan");
        }
      } finally {
        await unlink(hold);
      }
      for (const viewer of [page, observer]) {
        await expect(mode(viewer).locator("option:checked")).toHaveText("Project review");

        await expect(speed(viewer, "Fast")).toHaveAttribute("aria-pressed", "true");
      }
      await observer.reload();
      await expect(picker(observer)).toHaveAccessibleName("Select model, Claude Code, Basic");
      await picker(observer).click();
      await expect(mode(observer).locator("option:checked")).toHaveText("Project review");

      await expect(speed(observer, "Fast")).toHaveAttribute("aria-pressed", "true");
      await mode(page).selectOption({ label: "Full access" });
      await review(page, true, true);
      for (const viewer of [page, observer]) {
        await expect(mode(viewer).locator("option:checked")).toHaveText("Full access");
        await expect(picker(viewer)).toHaveAccessibleName(/Full access$/);
        await expect(picker(viewer).locator(".agent-icon")).toBeVisible();
        await expect(picker(viewer)).toHaveText("Basic");
        await expect(mode(viewer)).toHaveClass(/full-access/);
      }
      await mode(page).selectOption({ label: "Plan" });
      await expect(mode(observer).locator("option:checked")).toHaveText("Plan");
      await expect(picker(observer)).not.toHaveAccessibleName(/Full access/);

      // A picker left open must lose its live controls when the other window starts work.
      const throughPrompt = [
        write("fast", true),
        write("mode", "custom-review"),
        write("mode", "bypassPermissions"),
        write("mode", "plan"),
        {
          method: "session/prompt",
          params: {
            sessionId: "fixture",
            prompt: [{ type: "text", text: "Review the draft" }],
            ...(version === "v2" && { idempotencyKey: expect.any(String) }),
          },
        },
      ];
      await writeFile(hold, "");
      try {
        await closePicker(observer);
        const input = observer.getByRole("textbox", { name: "Message", exact: true });
        await input.fill("Review the draft");
        await input.press("Enter");
        await expect.poll(writes).toHaveLength(throughPrompt.length);
        expect(await writes()).toEqual(throughPrompt);
        await expect(picker(page)).toBeEnabled();
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
        await expect(page.getByText("Next message", { exact: true })).toHaveCount(0);
        await expect(picker(page)).toHaveAttribute("aria-expanded", "true");
        await expect(mode(page)).toHaveCount(0);
        await expect(fast(page)).toHaveCount(0);
      } finally {
        await unlink(hold);
      }
      await expect(mode(page)).toBeEnabled();
      await expect(mode(page).locator("option:checked")).toHaveText("Plan");
      await expect(fast(page)).toBeEnabled();
      await expect(speed(page, "Fast")).toHaveAttribute("aria-pressed", "true");
      await mode(page).selectOption({ label: "Default" });
      for (const viewer of [page, observer]) {
        await expect(
          viewer.getByText(
            "The agent ran into a problem and stopped (error -32602). Send a message to start it again.",
            { exact: true },
          ),
        ).toBeVisible();
        // The last confirmed label survives the disconnect. Live controls do not.
        await expect(picker(viewer)).toHaveAccessibleName("Select model, Claude Code, Basic");
        if (viewer === observer) await picker(viewer).click();
        await expect(viewer.getByRole("option", { name: /Start session$/ })).toBeVisible();
        await expect(mode(viewer)).toHaveCount(0);
        await expect(fast(viewer)).toHaveCount(0);
        await expect(viewer.getByText(/private setting rejection|private diagnostic/)).toHaveCount(
          0,
        );
      }
      expect(await writes()).toEqual([...throughPrompt, write("mode", "default")]);
    });
  }
}
