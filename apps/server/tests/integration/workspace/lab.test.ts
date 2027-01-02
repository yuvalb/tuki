import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  useServer,
  connect,
  createRpcProfile,
  primary,
  profileDir,
  requestRaw,
  request,
  restartAfter,
  upgradeFromBeforeLab,
} from "@tuki/testing/workspace-rpc";

useServer();

const disabled = {
  labContexts: false,
  labWorkflows: false,
  labScheduledTasks: false,
  labThreadProfiler: false,
  labPinnedPhrases: false,
  labHome: false,
};
const allEnabled = {
  labContexts: true,
  labWorkflows: true,
  labScheduledTasks: true,
  labThreadProfiler: true,
  labPinnedPhrases: true,
  labHome: true,
};
function checkLab(enabled: Partial<typeof disabled> = {}) {
  const { preferences } = primary.views[0];
  const lab = Object.entries(preferences).filter(([key]) => key.startsWith("lab"));
  assert.deepEqual(Object.fromEntries(lab), { ...disabled, ...enabled });
}

async function createAutomations() {
  const { root } = await request({ type: "projects" });
  await request({ type: "preferences", changes: allEnabled });
  const timing = { type: "interval" as const, minutes: 90 };
  const task = await request({
    type: "createSchedule",
    spec: { name: "Review", provider: "claude", prompt: "review", root, timing },
  });
  const flow = await request({
    type: "createWorkflow",
    root,
    definition: {
      name: "Review",
      trigger: { type: "schedule", timing },
      steps: [{ id: "check", run: { type: "approval", question: "Continue?" } }],
    },
  });
  return { task, target: { root, id: flow.id, revision: flow.revision } };
}

test("Lab upgrades preserve only enabled automation and approvals, then respect explicit choices", async (t) => {
  checkLab();
  const { root } = await request({ type: "projects" });
  await request({
    type: "importPreferences",
    value: {
      fontSize: 17,
      agentMessages: "automatic",
      projectTitles: { [root]: "Garden planner" },
      projectIcons: { [root]: "GP" },
      ...allEnabled,
    },
  });
  await restartAfter(0, {}, () => {
    using db = new DatabaseSync(join(profileDir(), "tuki.sqlite3"));
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='apps'").get(), undefined);
    db.exec(`
      UPDATE preferences SET data=json_set(data,'$.labApps',json('true'));
      CREATE TABLE apps(id TEXT PRIMARY KEY);
      INSERT INTO apps VALUES('notes');
      CREATE TABLE app_sources(due INTEGER);
      INSERT INTO app_sources VALUES(1);
    `);
  });
  checkLab();
  assert.equal("appsRevision" in primary.views[0], false);
  await assert.rejects(
    requestRaw({ type: "apps", action: { type: "list", after: null } }),
    /Invalid workspace command/,
  );
  await assert.rejects(
    requestRaw({ type: "preferences", changes: { labApps: true } }),
    /Invalid workspace command/,
  );
  assert.ok((await request({ type: "projects" })).root);
  assert.equal(primary.views[0].preferences.fontSize, 17);
  assert.equal(primary.views[0].preferences.projectIcons[root], "GP");
  assert.equal(primary.views[0].preferences.projectAppearances[root]?.suggestedIcon, "sprout");
  assert.equal(primary.views[0].preferences.agentMessages, "onRequest");
  const { task, target } = await createAutomations();
  await upgradeFromBeforeLab();
  checkLab({ labScheduledTasks: true });
  assert.equal(primary.views[0].schedules[0]?.id, task.id);
  assert.equal(primary.views[0].workflows.length, 0);
  await request({ type: "preferences", changes: { labScheduledTasks: false, labWorkflows: true } });
  await request({ type: "setWorkflowEnabled", target, enabled: true });
  await upgradeFromBeforeLab();
  checkLab({ labWorkflows: true });
  const enabled = primary.views[0].workflows[0]!;
  assert.equal(enabled.enabled, true);
  const paused = await request({
    type: "setWorkflowEnabled",
    target: { ...target, revision: enabled.revision },
    enabled: false,
  });
  await request({ type: "runWorkflow", target: { ...target, revision: paused.revision } });
  await t.waitFor(
    () =>
      assert.equal(
        primary.views.findLast((v) => v.workflows)?.workflows?.[0]?.runs[0]?.status,
        "waiting",
      ),
    { timeout: 15000 },
  );
  await upgradeFromBeforeLab();
  checkLab({ labWorkflows: true });
  const waiting = primary.views[0].workflows[0]!;
  assert.equal(waiting.runs[0]?.status, "waiting");
  await assert.rejects(request({ type: "resetPreferences" }), /workflow/i);
  await request({
    type: "cancelWorkflow",
    target: { ...target, revision: waiting.revision },
    runId: waiting.runs[0]!.id,
  });
  await restartAfter(0);
  checkLab({ labWorkflows: true });
  await upgradeFromBeforeLab();
  checkLab();
  await request({ type: "preferences", changes: { labScheduledTasks: true, labWorkflows: true } });
  const reopened = (await connect()).views[0];
  assert.equal(reopened.schedules[0]?.enabled, false);
  assert.equal(reopened.workflows[0]?.runs[0]?.status, "cancelled");
});

test("reset pauses triggers and tasks together, even across a failed write and restart", async (t) => {
  const profile = createRpcProfile();
  t.after(async () => {
    await restartAfter(0);
    profile.remove();
  });
  const restart = () => restartAfter(0, { dataDir: profile.path });
  await restart();
  const { task, target } = await createAutomations();
  const flow = await request({ type: "setWorkflowEnabled", target, enabled: true });
  using db = new DatabaseSync(join(profile.path, "tuki.sqlite3"), { timeout: 5000 });
  db.exec(
    "CREATE TRIGGER reject_change BEFORE UPDATE ON workflows BEGIN SELECT RAISE(ABORT,'rejected'); END",
  );
  await assert.rejects(request({ type: "resetPreferences" }));
  db.exec("DROP TRIGGER reject_change");
  const beforeRestart = (await connect()).views[0];
  await restart();
  for (const snapshot of [beforeRestart, primary.views[0]]) {
    assert.equal(snapshot.preferences.labContexts, true);
    assert.equal(snapshot.preferences.labThreadProfiler, true);
    assert.deepEqual(snapshot.schedules, [task]);
    assert.deepEqual(snapshot.workflows, [flow]);
  }
  await request({ type: "resetPreferences" });
  await restart();
  checkLab();
  await request({ type: "preferences", changes: { labScheduledTasks: true, labWorkflows: true } });
  const after = (await connect()).views[0];
  assert.equal(after.workflows[0]?.enabled, false);
  assert.equal(after.schedules[0]?.enabled, false);
  assert.notEqual(after.workflows[0]?.revision, flow.revision);
  assert.notEqual(after.schedules[0]?.revision, task.revision);
});
