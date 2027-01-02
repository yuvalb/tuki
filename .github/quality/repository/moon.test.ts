import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { posix } from "node:path";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { loadAll } from "js-yaml";
import { root, readYaml, type Workflow } from "./config.ts";

test("Moon leaves the frozen lockfile alone after installing dependencies", async () => {
  const { javascript } = await readYaml<{ javascript: { dedupeOnLockfileChange?: boolean } }>(
    ".moon/toolchains.yml",
  );
  assert.equal(javascript.dedupeOnLockfileChange, false);
  const { dependsOn } = await readYaml<{ dependsOn: { id: string; scope: string }[] }>(
    "e2e/moon.yml",
  );
  const manifest = JSON.parse(await readFile(new URL("e2e/package.json", root), "utf8"));
  for (const { id, scope } of dependsOn) {
    assert.equal(
      scope,
      "development",
      "Moon must keep test-only workspace dependencies in devDependencies",
    );
    assert.equal(manifest.devDependencies["@tuki/" + id], "workspace:*");
    assert.equal(manifest.dependencies?.["@tuki/" + id], undefined);
  }
});

test("every tracked test belongs to one runner and the ownership guide stays linked", async () => {
  const rules = await readFile(new URL("AGENTS.md", root), "utf8");
  const section = rules.split(/^## Test ownership\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(section?.includes("e2e/README.md"), "Link the test ownership guide in AGENTS.md");

  const patterns = ["e2e/**/*.spec.ts", "apps/desktop/tests/**/*.spec.ts"];
  for (const [dir, task] of [
    ["", "test-quality"],
    ["", "test-mutation-cache"],
    ["", "test-repository"],
    ["apps/push-relay/", "test"],
    ["apps/push-relay/", "test-deployment"],
    ["apps/cli/", "test-startup"],
    ["apps/cli/", "test-package"],
    ["apps/desktop/", "test"],
    ["apps/desktop/", "test-startup"],
    ["apps/web/", "test"],
    ["apps/web/", "test-startup"],
    ["apps/mobile/", "test"],
    ["libs/client/", "test"],
    ["e2e/", "test"],
    ["libs/testing/", "test"],
    ["apps/web/", "integration"],
    ["apps/mobile/", "integration"],
    ["apps/server/", "integration-agents"],
    ["apps/server/", "integration-conversations"],
    ["apps/server/", "integration-pairing"],
    ["apps/server/", "integration-projects"],
    ["apps/server/", "integration-workflows"],
    ["apps/server/", "integration-workspace"],
  ] as const) {
    const runner = (await readYaml(dir + "moon.yml")).tasks[task]!;
    let { command } = runner;
    if (command === "pnpm run " + task)
      command = JSON.parse(await readFile(new URL(dir + "package.json", root), "utf8")).scripts[
        task
      ];
    assert.match(command, /^node --test /, dir + task);
    if (task.startsWith("integration-")) {
      assert.match(command, / --test-timeout=120000 /);
      assert.equal(runner.options.outputStyle, "stream");
    }
    for (const arg of command.split(" ")) {
      const pattern = arg.replace(/^"(.+)"$/, "$1");
      if (!pattern.endsWith(".test.ts")) continue;
      if (pattern.includes("**") && runner.options?.shell !== false)
        assert.equal(
          arg,
          JSON.stringify(pattern),
          "Pass the recursive glob intact to Node: " + pattern,
        );
      patterns.push(dir + pattern);
    }
  }
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" });
  for (const path of tracked.split("\0")) {
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)) continue;
    if (path.startsWith("apps/server/tests/integration/") || path.startsWith("e2e/"))
      assert.match(
        path,
        /^(apps\/server\/tests\/integration|e2e)\/[^/]+\/[^/]+$/,
        "Group shared tests by feature: " + path,
      );
    if (path.startsWith("apps/desktop/") && path.endsWith(".spec.ts"))
      assert.match(
        path,
        /^apps\/desktop\/tests\/[^/]+\/[^/]+$/,
        "Group desktop specs by feature: " + path,
      );
    if (path.startsWith("libs/client/")) assert.match(path, /^libs\/client\/src\//);
    assert.equal(patterns.filter((pattern) => posix.matchesGlob(path, pattern)).length, 1, path);
  }
});

test("Moon builds the web page and backend independently before web startup", async () => {
  const { tasks } = await readYaml("apps/web/moon.yml");
  const start = tasks.start!;
  assert.equal(start.command, "node start.ts");
  assert.deepEqual(start.deps, ["~:build", "server:build"]);
  assert.equal(start.preset, "server");
  const server = (await readYaml("apps/server/moon.yml")).tasks;
  assert.equal(server.start!.command, "cargo run -p tuki-server -- --standalone");
  const cli = (await readYaml("apps/cli/moon.yml")).tasks;
  assert.deepEqual(cli.build!.deps ?? [], []);
  assert.equal(cli.start!.command, "cargo run -p tuki-cli -- serve");
  assert.deepEqual(cli.start!.deps, ["server:build", "web:build"]);
  assert.equal(cli.start!.preset, "server");
  assert.deepEqual(cli["test-startup"]!.deps, ["~:build", "server:build", "web:build"]);
  assert.deepEqual(cli["test-package"]!.deps, ["~:package"]);
  assert.equal(tasks.launcher, undefined);
  const skill = await readFile(new URL(".agents/skills/tuki-moon/SKILL.md", root), "utf8");
  assert.ok(skill.includes(start.command), "Keep the Moon skill aligned with web:start");
  const { deps } = (await readYaml("e2e/moon.yml")).tasks.run!;
  assert.ok(deps.includes("web:build") && deps.includes("server:build"));
  assert.ok(!deps.includes("web:launcher"));
});

test("ordinary workspace installs omit the standalone push relay and its sender SDKs", async () => {
  const { packages } = await readYaml<{ packages: string[] }>("pnpm-workspace.yaml");
  assert.ok(packages.includes("!apps/push-relay"));
  const lock = await readFile(new URL("pnpm-lock.yaml", root), "utf8");
  assert.doesNotMatch(lock, /apps\/push-relay|(?:apns2|firebase-admin)@/);
});

test("the NSIS build excludes legacy glob callers and Universal's old ASAR import", async () => {
  const lock = await readFile(new URL("pnpm-lock.yaml", root), "utf8");
  const packages = loadAll(lock).flatMap((doc) => {
    assert.ok(doc && typeof doc === "object" && "packages" in doc);
    assert.ok(doc.packages && typeof doc.packages === "object");
    return Object.keys(doc.packages);
  });
  assert.ok(packages.some((name) => name.startsWith("electron-builder@")));
  const legacy = /^(electron-winstaller@|glob@7\.|@electron\/(asar@3|universal@2)\.)/;
  assert.deepEqual(
    packages.filter((name) => legacy.test(name)),
    [],
  );
});

test("all TypeScript apps, libraries and tooling inherit the same strict checks", async () => {
  const base = new URL("tsconfig.base.json", root);
  const { compilerOptions } = JSON.parse(await readFile(base, "utf8"));
  const checks = [
    "strict",
    "noUncheckedIndexedAccess",
    "noUnusedLocals",
    "noUnusedParameters",
    "noFallthroughCasesInSwitch",
  ];
  for (const option of checks) assert.equal(compilerOptions[option], true, option);

  for (const project of [
    "apps/server",
    "apps/push-relay",
    "apps/desktop",
    "apps/mobile",
    "apps/web",
    "apps/website",
    "apps/docs",
    "libs/client",
    "e2e",
    "libs/testing",
    "apps/cli",
    "libs/packaging",
  ]) {
    const file = new URL(project + "/tsconfig.json", root);
    const config = JSON.parse(await readFile(file, "utf8"));
    // The base must come last so a framework preset cannot relax its checks.
    assert.equal(new URL([config.extends].flat().at(-1), file).href, base.href, project);
    const options = { ...compilerOptions, ...config.compilerOptions };
    for (const option of checks) assert.equal(options[option], true, project + " " + option);
  }
});

test("unit tests stand alone and the coverage runner also exercises startup and integration", async () => {
  const { tasks } = await readYaml("moon.yml");
  const desktop = (await readYaml("apps/desktop/moon.yml")).tasks;
  const client = (await readYaml("libs/client/moon.yml")).tasks;
  const web = (await readYaml("apps/web/moon.yml")).tasks;
  const shared = (await readYaml("e2e/moon.yml")).tasks;
  const coverage = await readFile(new URL(".github/quality/measure-server.ts", root), "utf8");
  const server = (await readYaml("apps/server/moon.yml")).tasks;
  assert.equal(server.integration!.options.runDepsInParallel, false);
  for (const dependency of server.integration!.deps) {
    assert.match(dependency, /^~:integration-/);
    assert.deepEqual(server[dependency.slice(2)]!.deps, ["~:build"]);
  }
  for (const task of [desktop.test!, client.test!, web.test!, shared.test!])
    assert.deepEqual(task.deps ?? [], []);
  for (const task of [desktop["test-startup"]!, web["test-startup"]!, web.integration!]) {
    assert.equal(task.options.cache, false);
    assert.ok(task.deps.includes("server:build"));
    assert.ok(task.deps.includes(task === desktop["test-startup"] ? "web:build" : "~:build"));
  }
  for (const glob of [
    "tests/*.test.ts",
    "../cli/tests/host.test.ts",
    "src/**/*.test.ts",
    "../web/host.test.ts",
    "../web/tests/*.test.ts",
    "../../libs/client/src/**/*.test.ts",
    "../server/tests/integration/*/*.test.ts",
    "../web/tests/integration/*.test.ts",
    "../mobile/tests/integration/*.test.ts",
    "../../libs/testing/*.test.ts",
    "../../e2e/fixtures/*.test.ts",
    "../../.github/quality/repository/*.test.ts",
  ])
    assert.ok(coverage.includes(JSON.stringify(glob)), "Missing coverage for " + glob);
  for (const name of ["host.ts", "start.ts"]) {
    assert.ok(tasks["coverage-server"]!.inputs.includes("apps/web/" + name));
    assert.ok(coverage.includes("--test-coverage-include=../web/" + name));
  }
  assert.ok(desktop.package!.inputs.includes("/apps/web/host.ts"));
});

test("TypeScript checks cover their own programs and the Rust browser build declares Node", async () => {
  const server = (await readYaml("apps/server/moon.yml")).tasks;
  const tooling = (await readYaml("moon.yml")).tasks.typecheck!;
  assert.ok((await readYaml("e2e/moon.yml")).tasks.typecheck!.inputs.includes("/apps/web/host.ts"));
  for (const target of ["build", "run", "start", "test", "test-browser", "lint"]) {
    for (const tool of ["rust", "node"])
      assert.ok(server[target]!.toolchains?.includes(tool), target + " requires " + tool);
  }
  for (const input of ["src/**/*.ts", "tests/**/*.ts", "tsconfig.json", "/tsconfig.base.json"])
    assert.ok(server.typecheck!.inputs.includes(input), input);
  for (const input of [
    ".github/quality/**/*.ts",
    ".agents/skills/tuki-docs/scripts/*.ts",
    "e2e/fixtures/desktop-window.ts",
    "e2e/fixtures/phone-browser.ts",
    "e2e/fixtures/scripted-workspace.ts",
    "/apps/docs/moved.ts",
    "/apps/docs/sidebar.ts",
    "/tsconfig.base.json",
  ])
    assert.ok(tooling.inputs.includes(input), input);
});

test("Electron checks build the shared client's stories before reading them", async () => {
  const client = (await readYaml("libs/client/moon.yml")).tasks;
  const desktop = (await readYaml("apps/desktop/moon.yml")).tasks;
  for (const [check, build] of [
    ["test-storybook", "build-storybook"],
    ["coverage-ui", "build-storybook-coverage"],
  ] as const) {
    assert.ok(client[build], "Missing client:" + build);
    assert.ok(desktop[check]!.deps.includes("client:" + build), check);
  }
  assert.equal(client["build-storybook-coverage"]!.options.cache, false);
});

test("mutation and coverage builds omit only debug symbols like the Quality workflow", async () => {
  const { tasks, taskOptions } = await readYaml("moon.yml");
  const { env } = await readYaml<Workflow>(".github/workflows/quality.yml");
  const symbols = { CARGO_PROFILE_DEV_DEBUG: "0", CARGO_PROFILE_TEST_DEBUG: "0" };
  for (const [key, value] of Object.entries(symbols)) assert.equal(env[key], value);
  for (const name of ["mutations", "coverage-server"]) {
    const task = tasks[name]!;
    assert.deepEqual(task.env, symbols, name);
    assert.equal(task.options?.cache ?? taskOptions.cache, false);
  }
});

test("only deterministic builds, static checks and audited units can resume", async () => {
  const { groups } = (await readYaml<Workflow>(".github/workflows/quality.yml")).jobs;
  const restore = groups.steps.find((step) => step.uses?.startsWith("actions/cache/restore@"));
  const save = groups.steps.find((step) => step.uses?.startsWith("actions/cache/save@"));
  assert.ok(restore?.if && save);
  assert.equal(restore.with.path, ".moon/cache/outputs");
  assert.equal(save.with.path, restore.with.path);
  const workspace = await readYaml<{ experiments?: { casOutputsCache?: boolean } }>(
    ".moon/workspace.yml",
  );
  assert.notEqual(
    workspace.experiments?.casOutputsCache,
    true,
    "Moon's CAS leaves the Quality workflow's archive directory empty",
  );
  assert.match(restore.if, /needs.plan.outputs.reuse == 'true'/);
  const archives = groups.steps.find((step) => step.id === "archives");
  assert.equal(
    archives?.if,
    "startsWith(matrix.name, 'verify-backend') == false && matrix.name != 'verify-integration'",
  );
  assert.match(archives.run!, /RUNNER_OS-\$RUNNER_ARCH-\$ImageVersion-\$GROUP-\$CONFIG-/);
  for (const input of ["pnpm-lock.yaml", ".moon/**/*.yml", "quality.yml", "apps/*/moon.yml"])
    assert.ok(archives.env.CONFIG!.includes(input));
  assert.equal(restore.with.key, save.with.key);
  assert.match(save.with.key, /github.run_id.*github.run_attempt/);
  assert.equal(restore.with["restore-keys"], "${{ steps.archives.outputs.prefix }}");
  const restored = groups.steps.find((step) => step.id === "restored");
  const checks = groups.steps.find((step) => step.id === "checks");
  assert.ok(restored && checks);
  const digest = "hashFiles('.moon/cache/outputs/*.tar.gz')";
  assert.ok(groups.steps.indexOf(restore) < groups.steps.indexOf(restored));
  assert.ok(groups.steps.indexOf(restored) < groups.steps.indexOf(checks));
  assert.ok(groups.steps.indexOf(checks) < groups.steps.indexOf(save));
  assert.ok(restored.run?.includes("digest=${{ " + digest + " }}"));
  assert.ok(save.if?.includes(digest + " != steps.restored.outputs.digest"));
  // One shard saves the archives they all share.
  for (const step of [save, restored])
    assert.ok(
      step.if?.includes(
        "(matrix.name == 'verify-e2e-1' || !startsWith(matrix.name, 'verify-e2e-'))",
      ),
    );
  assert.match(save.if!, /github.event_name == 'push' && success\(\)/);
  assert.match(save.if!, /!cancelled\(\)/);
  assert.match(save.if!, /github.event.pull_request.head.repo.full_name == github.repository/);
  assert.match(save.if!, /needs.plan.outputs.reuse == 'true'/);
  assert.match(save.if!, /steps.checks.outcome == 'failure'/);
  assert.match(save.if!, /matrix.name == 'verify-static' \|\| matrix.name == 'verify-node'/);
  assert.equal(
    groups.steps.find((step) => step.run?.startsWith("moon run"))!.env.MOON_FORCE,
    "${{ needs.plan.outputs.reuse != 'true' }}",
  );
  for (const dir of [
    "apps/cli/",
    "apps/server/",
    "libs/protocol/",
    "apps/docs/",
    "apps/website/",
    "",
  ]) {
    const project = await readYaml(dir + "moon.yml");
    assert.equal(project.taskOptions.cache, false);
    const eligible =
      dir === ""
        ? ["format", "lint", "typecheck"]
        : ["apps/cli/", "apps/server/"].includes(dir)
          ? ["format-ts", "lint-ts", "typecheck"]
          : [];
    assert.deepEqual(
      Object.keys(project.tasks)
        .filter((name) => project.tasks[name]!.options?.cache)
        .sort(),
      eligible,
      dir + " only static Node checks may opt in",
    );
    for (const name of eligible) {
      const task = project.tasks[name]!;
      for (const input of ["/package.json", "/pnpm-lock.yaml", "/pnpm-workspace.yaml"])
        assert.ok(task.inputs.includes(input), dir + name + " needs " + input);
      if (name === "typecheck") assert.ok(task.inputs.includes("/tsconfig.base.json"));
    }
  }
  for (const owner of ["apps/desktop", "apps/mobile", "apps/web", "libs/client"]) {
    const { tasks } = await readYaml(owner + "/moon.yml");
    assert.equal(tasks.test!.options.cache, false, owner + " tests must run fresh");
  }
  const units = execFileSync("git", ["ls-files", "-z", "libs/testing", "e2e/fixtures"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => /^(?:libs\/testing|e2e\/fixtures)\/[^/]+\.test\.ts$/.test(path));
  assert.deepEqual(
    units,
    [
      "e2e/fixtures/launch-settings.test.ts",
      "libs/testing/server-environment.test.ts",
      "libs/testing/threads.test.ts",
      "libs/testing/viewer.test.ts",
    ],
    "Review determinism and all runtime inputs before caching a new unit suite",
  );
  for (const owner of ["libs/testing", "e2e"]) {
    const tasks = (await readYaml(owner + "/moon.yml")).tasks;
    const unit = tasks.test!;
    assert.equal(unit.options.cache, false);
    assert.deepEqual(tasks["test-resume"], { extends: "test", options: { cache: true } });
    assert.ok(unit.inputs.includes("@group(unit-runtime)"));
    assert.deepEqual(unit.deps ?? [], []);
    assert.ok(!Object.hasOwn(unit, "outputs"));
  }
  const shared = (await readYaml("e2e/moon.yml")).tasks;
  assert.equal(shared.run!.options.cache, false);
  assert.ok(shared.format!.inputs.includes(".prettierrc.json"));
  assert.ok(shared.test!.inputs.includes("/libs/testing/package.json"));
  assert.ok(shared.test!.inputs.includes("/libs/testing/server-environment.ts"));
  const server = (await readYaml("apps/server/moon.yml")).tasks;
  for (const area of server.integration!.deps)
    assert.notEqual(server[area.slice(2)]!.options?.cache, true);
  for (const site of ["docs", "website"])
    assert.notEqual(
      (await readYaml("apps/" + site + "/moon.yml")).tasks.performance!.options?.cache,
      true,
    );
  const { tasks, fileGroups } = await readYaml("moon.yml");
  for (const task of ["test-repository", "coverage-server"])
    assert.ok(
      tasks[task]!.inputs.includes("@group(repository)"),
      "Missing repository inputs for root:" + task,
    );
  // The documentation test follows each redirect to its guide.
  for (const input of ["apps/docs/public/_redirects", "apps/docs/src/content/docs/**/*.mdx"])
    assert.ok(tasks["test-repository"]!.inputs.includes(input), "Missing input " + input);
  // The boundary test compares the addresses that all three pages may download.
  assert.ok(tasks["test-quality"]!.inputs.includes("apps/{mobile,web}/index.html"));
  for (const input of [
    ".github/actions/install-workspace/action.yml",
    ".github/workflows/*.{yml,yaml}",
    "apps/mobile/tsconfig.json",
    "apps/server/tsconfig.json",
    "apps/push-relay/tsconfig.json",
    "apps/website/tsconfig.json",
    "apps/docs/tsconfig.json",
    "apps/docs/moved.ts",
    "apps/docs/sidebar.ts",
    "libs/client/src/agents/registryIcons/**/*",
    "e2e/tsconfig.json",
    "e2e/moon.yml",
  ])
    assert.ok(fileGroups.repository.includes(input), "Missing repository input " + input);
  const desktop = (await readYaml("apps/desktop/moon.yml")).tasks;
  for (const task of [
    "test-storybook",
    "coverage-ui",
    "install-chromium",
    "package",
    "test-package",
  ])
    assert.equal(desktop[task]!.options.cache, false, task);
});
