import { mutationShards, mutationTool } from "./mutations.ts";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const staticTasks = ["client", "web", "desktop", "e2e", "testing", "packaging", "root"].flatMap(
  (project) => ["format", "lint", "typecheck"].map((task) => project + ":" + task),
);
const relayChecks = ["push-relay:format", "push-relay:lint", "push-relay:typecheck"];
const mobileChecks = ["mobile:format", "mobile:lint", "mobile:typecheck"];
const serverChecks = ["server:typecheck", "server:format-ts", "server:lint-ts"];

const serverIntegrations = [
  "server:integration-agents",
  "server:integration-conversations",
  "server:integration-pairing",
  "server:integration-projects",
  "server:integration-workflows",
  "server:integration-workspace",
];
const phoneSuites = [
  "server:integration-pairing",
  "server:integration-workspace",
  "web:integration",
  "mobile:integration",
];
const integrations = [...serverIntegrations, "web:integration", "mobile:integration"];

// Only narrow known feature paths. Any shared or new source keeps the build's full fan-out.
function featureSuites(path: string) {
  switch (path) {
    case "apps/server/src/runtime/automation/workflows/run.rs":
      return [
        "server:integration-agents",
        "server:integration-workflows",
        "server:integration-workspace",
      ];
    case "apps/server/src/runtime/viewers/phones/devices.rs":
      return phoneSuites;
  }
}

// Only fixed task names and shard arguments can reach the workflow command.
type HasTask = (task: string) => boolean;
function select(has: HasTask, paths?: string[], reuse = paths !== undefined, journeys: 5 | 7 = 5) {
  const groups = [];
  if (has("root:verify-backend"))
    groups.push({ name: "verify-backend", targets: "root:verify-backend" });
  const checks = [
    ...serverChecks,
    "cli:format-ts",
    "cli:lint-ts",
    "cli:typecheck",
    ...staticTasks,
    ...relayChecks,
    ...mobileChecks,
    "mobile:build",
  ].filter(has);
  if (checks.length) groups.push({ name: "verify-static", targets: checks.join(" ") });
  if (has("desktop:test-storybook"))
    groups.push({
      name: "verify-storybook",
      targets: "desktop:test-storybook",
    });
  const tests = [
    "client:test",
    "web:test",
    "web:test-startup",
    "cli:test-startup",
    "desktop:test",
    "desktop:test-startup",
    "push-relay:test",
    "push-relay:test-deployment",
    "mobile:test",
    "testing:test",
    "e2e:test",
    "web:integration",
    "mobile:integration",
  ]
    .filter(has)
    .map((task) => {
      if (paths && (task === "testing:test" || task === "e2e:test") && has(task + "-resume"))
        return task + "-resume";
      return task;
    });
  const suites = serverIntegrations.filter(has);
  tests.push(...suites.filter((_, index) => index % 2 === 0));
  const parallel = suites.filter((_, index) => index % 2 === 1);
  if (tests.length) groups.push({ name: "verify-node", targets: tests.join(" ") });
  if (parallel.length) groups.push({ name: "verify-integration", targets: parallel.join(" ") });
  if (has("e2e:run")) {
    const project = paths?.every((path) => path.endsWith(".spec.ts") && path.startsWith("e2e/"))
      ? " --project=shared"
      : paths?.every((path) => path.endsWith(".spec.ts") && path.startsWith("apps/desktop/tests/"))
        ? " --project=desktop"
        : "";
    for (let shard = 1; shard <= journeys; shard++)
      groups.push({
        name: "verify-e2e-" + shard,
        targets: "e2e:run -- --shard=" + shard + "/" + journeys + project,
      });
  }
  const server = has("root:coverage-server");
  const ui = has("desktop:coverage-ui");
  return {
    groups,
    licenses: has("root:licenses-rust") || has("root:licenses-js"),
    sites: ["docs", "website"].filter((site) => has(site + ":performance")),
    coverage: server ? (ui ? "both" : "server") : ui ? "ui" : "none",
    mutations: mutationShards(paths),
    full: paths === undefined,
    reuse,
  };
}

const readme =
  /^(?:(?:apps\/(?:cli|desktop|docs|mobile|push-relay|server|web|website)\/|libs\/(?:client|packaging|protocol|testing)\/|e2e\/)?README|DEVELOPMENT)\.md$/;
const skill =
  /^\.agents\/skills\/tuki-(?:(?:anti-patterns|client|design|docs|moon|quality|readme)\/SKILL|anti-patterns\/references\/[^/]+)\.md$/;
const guidance =
  /^(?:(?:AGENTS|CLAUDE|CODE_OF_CONDUCT|CONTRIBUTING|GOVERNANCE|SECURITY|\.github\/pull_request_template)\.md|\.github\/ISSUE_TEMPLATE\/(?:bug|config|feature)\.yml)$/;
const docsTool =
  /^\.agents\/skills\/tuki-docs\/scripts\/(?:capture|capture-apex|capture-workspace|compose-workspace)\.ts$/;
const sitePreview = /^apps\/(?:docs\/tests\/(?:preview|visuals)|website\/tests\/preview)\.ts$/;
const sharedPreview = /^\.github\/quality\/site-preview\.ts$/;
const ruleTest =
  /^\.github\/quality\/(?:boundaries|check|plan|repository\/(?:coverage|documentation|guidance|moon|workflows))\.test\.ts$/;
const cliRust = /^apps\/cli\/(?:src\/.+|tests\/arguments)\.rs$/;
const cliTest = /^apps\/cli\/tests\/(?:host\.test|journey|package\.test)\.ts$/;
const smoke = /^apps\/desktop\/packaging\/smoke\.ts$/;
const source =
  /^(?:apps\/(?:server|desktop)\/(?:src|tests)|libs\/client\/src)\/.+\.(?:rs|sql|js|mjs|cjs|tsx?|css|html|svg|png|json)$/;
const storybook = /^libs\/client\/\.storybook\/(?:.+\.tsx?|storybook\.lock)$/;
const testSource =
  /^(?:libs\/testing\/(?:peers\/)?[^/]+|e2e\/(?:.+\.spec|fixtures\/[^/]+|playwright\.config|run)|(?:libs\/client\/src\/.+|apps\/desktop\/src\/.+|apps\/web\/(?:tests\/integration\/[^/]+|tests\/launcher|host))\.test)\.ts$/;
const web = /^apps\/web\/(?:main\.tsx|(?:host|start|phone)\.ts|index\.html|public\/.+)$/;
const relay =
  /^apps\/push-relay\/(?:relay(?:\.test)?\.ts|tests\/(?:deployment\.test|receiver)\.ts|package(?:-lock)?\.json)$/;
const mobile =
  /^apps\/mobile\/(?:[^/]+\.(?:ts|css|html)|tests\/(?:integration\/)?[^/]+\.test\.ts)$/;
const native = /^apps\/mobile\/(?:android|ios)\/.+$/;
const guide =
  /^apps\/docs\/(?:(?:src|public)\/.+|astro\.config\.ts|moved\.ts|sidebar\.ts|csp\.ts|wrangler\.jsonc)$/;
const site = /^apps\/website\/(?:(?:src|public)\/.+|astro\.config\.ts|wrangler\.jsonc)$/;

// A missing edge must never silently drop a required suite.
function covered(path: string, has: HasTask) {
  const coverage = has("root:coverage-server");
  const integration = integrations.every(has) && coverage;
  const webIntegration = has("web:integration") && coverage;
  const mobileIntegration = has("mobile:integration") && coverage;
  const desktop = has("desktop:test") && coverage;
  const desktopStartup = has("desktop:test-startup") && coverage;
  const webStartup = has("web:test-startup") && coverage;
  const cliStartup = has("cli:test-startup") && coverage;
  const browser = has("e2e:run");
  const stories = has("desktop:test-storybook") && has("desktop:coverage-ui");
  const storyBuilds = has("client:build-storybook") && has("client:build-storybook-coverage");
  const tooling = ["root:format", "root:lint", "root:typecheck"].every(has);
  if (mutationTool.test(path))
    return (
      tooling &&
      coverage &&
      has("root:mutations") &&
      (!path.endsWith("/mutation-target.ts") ||
        (has("root:test-mutation-cache") && has("root:verify-backend"))) &&
      has("root:test-quality") &&
      has("root:test-repository")
    );
  if (cliRust.test(path))
    return (
      ["cli:format", "cli:lint", "cli:test", "root:verify-backend"].every(has) &&
      coverage &&
      (path.startsWith("apps/cli/tests/") || (has("cli:build") && cliStartup))
    );
  if (cliTest.test(path))
    return (
      ["cli:format-ts", "cli:lint-ts", "cli:typecheck", "cli:test-package"].every(has) && cliStartup
    );
  if (smoke.test(path))
    return ["desktop:format", "desktop:lint", "desktop:typecheck", "desktop:test-package"].every(
      has,
    );
  if (docsTool.test(path)) return tooling;
  if (sharedPreview.test(path))
    return tooling && coverage && has("docs:performance") && has("website:performance");
  if (sitePreview.test(path)) return tooling && has(path.split("/")[1] + ":performance");
  if (skill.test(path) || guidance.test(path)) {
    const quality = path === "AGENTS.md" || /tuki-(?:client|moon)\//.test(path);
    return coverage && has("root:test-repository") && (!quality || has("root:test-quality"));
  }
  if (ruleTest.test(path))
    return coverage && has("root:test-repository") && has("root:test-quality") && tooling;
  if (site.test(path))
    return has("website:check") && has("website:build") && has("website:performance");
  if (guide.test(path)) {
    if (path === "apps/docs/moved.ts" || path === "apps/docs/sidebar.ts")
      return has("docs:validate") && has("docs:performance") && has("root:typecheck") && coverage;
    if (!has("docs:validate") || !has("docs:performance")) return false;
    if (path === "apps/docs/src/content/docs/agents/tools.mdx")
      return has("server:integration-agents") && coverage;
    if (path === "apps/docs/src/content/docs/guides/workflows.mdx")
      return has("server:integration-workflows") && coverage;
    return true;
  }
  if (path.startsWith("apps/mobile/tests/integration/"))
    return mobileIntegration && mobileChecks.every(has);
  if (relay.test(path)) {
    const deployment = has("push-relay:test-deployment");
    if (path.endsWith(".json") && !has("root:licenses-js")) return false;
    if (path.endsWith("package-lock.json")) return deployment;
    if (!relayChecks.every(has)) return false;
    if (path.endsWith("relay.test.ts")) return has("push-relay:test");
    if (path.endsWith("deployment.test.ts")) return deployment;
    return (
      has("server:integration-pairing") &&
      coverage &&
      (path.endsWith("receiver.ts") || (deployment && has("push-relay:test")))
    );
  }
  if (mobile.test(path))
    return (
      mobileChecks.every(has) &&
      has("mobile:test") &&
      (path !== "apps/mobile/watch.ts" || mobileIntegration) &&
      (path.endsWith(".test.ts") || has("mobile:build"))
    );
  if (native.test(path)) return has("mobile:test");
  if (storybook.test(path))
    return (
      stories && storyBuilds && ["client:format", "client:lint", "client:typecheck"].every(has)
    );
  if (path.startsWith("e2e/") || path.startsWith("libs/testing/")) {
    const owner = path.startsWith("e2e/") ? "e2e" : "testing";
    if (!has(owner + ":typecheck")) return false;
    if (path.endsWith(".test.ts")) return has(owner + ":test") && coverage;
    if (path.endsWith(".spec.ts"))
      return browser && (!/\/(?:transcript|side-tabs)\.spec\.ts$/.test(path) || coverage);
    if (path === "e2e/playwright.config.ts" || path === "e2e/run.ts")
      return (
        has("e2e:test") && coverage && browser && (path !== "e2e/run.ts" || has("root:typecheck"))
      );
    if (path === "libs/testing/linked-hosts.ts")
      return has("server:integration-pairing") && coverage && browser;
    if (path === "libs/testing/phone-host.ts")
      return (
        phoneSuites.every(has) &&
        browser &&
        has("server:integration-conversations") &&
        coverage &&
        has("web:typecheck") &&
        has("mobile:typecheck")
      );
    if (
      path === "libs/testing/server-environment.ts" &&
      (!has("e2e:test") || !has("testing:test") || !cliStartup)
    )
      return false;
    if (/^libs\/testing\/(?:server|viewer)\.ts$/.test(path) && !browser) return false;
    if (/^libs\/testing\/(?:workspace-rpc|server|viewer|threads|workspace)\.ts$/.test(path))
      return (
        integration &&
        desktopStartup &&
        cliStartup &&
        has("web:typecheck") &&
        has("mobile:typecheck")
      );
    if (path === "libs/testing/paths.ts" || path === "libs/testing/server-environment.ts")
      return (
        integration &&
        cliStartup &&
        desktopStartup &&
        browser &&
        webStartup &&
        has("web:typecheck") &&
        has("mobile:typecheck")
      );
    if (path === "libs/testing/peers/capabilities.ts")
      return integration && desktopStartup && browser && has("root:verify-backend");
    if (path === "libs/testing/peers/session-options.ts")
      return (
        coverage &&
        browser &&
        ["agents", "projects", "workflows"].every((area) => has("server:integration-" + area))
      );
    if (path === "libs/testing/peers/own-suggestions.ts")
      return (
        coverage && has("server:integration-projects") && has("server:integration-conversations")
      );
    if (/\/peers\/(?:failures|predictions|prompt|steering|suggestions)\.ts$/.test(path))
      return (
        coverage &&
        browser &&
        has("server:integration-conversations") &&
        (!path.endsWith("/prompt.ts") ||
          (cliStartup && has("cli:test-package") && has("desktop:test-package")))
      );
    if (path === "libs/testing/peers/review.ts")
      return has("server:integration-workspace") && browser;
    if (/\/peers\/(?:agent|github)\.ts$/.test(path))
      return integration && desktopStartup && browser;
    return (
      /^e2e\/fixtures\/(?:account|display|question|browser-flow|desktop|phone-browser|scripted-workspace)\.ts$/.test(
        path,
      ) && browser
    );
  }
  if (path.startsWith("libs/client/") && testSource.test(path))
    return has("client:typecheck") && has("client:test") && coverage;
  if (path.startsWith("apps/desktop/src/") && testSource.test(path))
    return has("desktop:typecheck") && desktop;
  if (path.startsWith("apps/web/tests/integration/")) return webIntegration && has("web:typecheck");
  if (path.startsWith("apps/server/") && path.endsWith(".ts") && !serverChecks.every(has))
    return false;
  if (path.startsWith("apps/server/tests/integration/")) {
    const task = "server:integration-" + path.split("/")[4];
    return (
      (path.endsWith(".test.ts") ||
        path === "apps/server/tests/integration/conversations/prompt-harness.ts") &&
      serverIntegrations.includes(task) &&
      has(task) &&
      coverage
    );
  }
  if (path.startsWith("apps/web/") && testSource.test(path))
    return (
      has("web:typecheck") &&
      coverage &&
      (path === "apps/web/tests/launcher.test.ts" ? webStartup : has("web:test"))
    );
  if (path.startsWith("apps/server/")) {
    return (
      (!path.startsWith("apps/server/src/") || (cliStartup && webStartup)) &&
      has("root:verify-backend") &&
      coverage &&
      has("root:mutations") &&
      (/^apps\/server\/tests\/(?:.+\.rs|agent\.ts|extensions\.ts)$/.test(path) ||
        ((featureSuites(path) ?? integrations).every(has) && desktopStartup && browser))
    );
  }
  if (!staticTasks.some(has)) return false;
  if (web.test(path)) {
    if (path === "apps/web/host.ts" && (!has("web:test") || !has("e2e:typecheck"))) return false;
    return (
      desktopStartup &&
      cliStartup &&
      webIntegration &&
      browser &&
      has("web:build") &&
      has("web:typecheck") &&
      webStartup
    );
  }
  if (path.endsWith(".ts") && !has("desktop:typecheck")) return false;
  if (
    path.startsWith("libs/client/") &&
    !(has("mobile:build") && has("mobile:typecheck") && has("client:test") && webIntegration)
  )
    return false;
  if (
    /^libs\/client\/src\/(?:model\/|platform\/(?:agentRegistry|session)\.ts$)/.test(path) &&
    !(mobileIntegration && has("mobile:test"))
  )
    return false;
  if (path === "libs/client/src/phone/phoneLink.ts" && !has("mobile:test")) return false;
  if (path.startsWith("apps/desktop/src/")) return desktop && desktopStartup && browser;
  if (!path.startsWith("apps/desktop/tests/")) return desktop && browser && stories && storyBuilds;
  if (path.endsWith(".test.ts"))
    return /\/(?:packaged-startup|backup-ipc)\.test\.ts$/.test(path) ? desktopStartup : desktop;
  if (path.endsWith(".spec.ts")) return browser;
  if (/\/(?:stories|story-window)\.ts$/.test(path)) return stories;
  if (/\/story-(?:states|coverage)\.ts$/.test(path) || /\/visuals(?:\.ts|\/.+\.png)$/.test(path))
    return desktop && stories;
  return path.endsWith("/report-ui.ts") && has("desktop:coverage-ui");
}

function affectedTasks(paths: string[], cwd: string) {
  // Moon treats a populated environment input as an affected task. This query
  // compares files only. Keep the actual runtime inputs for execution and hashing.
  const env = { ...process.env };
  for (const key of [
    "CI",
    "NODE_ENV",
    "NODE_OPTIONS",
    "TZ",
    "LANG",
    "LC_ALL",
    "RUNNER_OS",
    "RUNNER_ARCH",
    "GITHUB_ACTIONS",
    "RUNNER_ENVIRONMENT",
    "TUKI_TEST_INSTALLER",
    "TUKI_CHECK_RUNTIME",
    "TUKI_MOBILE_PUSH",
    "TUKI_COVERAGE",
    "TUKI_VERSION",
    "ANDROID_HOME",
    "JAVA_HOME",
    "DEVELOPER_DIR",
  ])
    delete env[key];
  const { tasks }: { tasks: Record<string, { files?: string[] }> } = JSON.parse(
    execFileSync("moon", ["query", "affected", "--downstream", "deep"], {
      env,
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      input: paths.join("\n") + "\n",
    }),
  );
  return tasks;
}

// These modules live under src but are only compiled under #[cfg(test)].
const rustTests = new Set([
  "apps/cli/src/agents/tests.rs",
  "apps/cli/src/service/tests.rs",
  "apps/cli/src/update/tests.rs",
  "apps/server/src/runtime/agents/accounts/tests.rs",
  "apps/server/src/runtime/contexts/discovery/tests.rs",
  "apps/server/src/runtime/viewers/phones/tests.rs",
  "apps/server/src/runtime/viewers/phones/devices/tests.rs",
  "apps/server/src/runtime/conversations/profile/tests.rs",
  "apps/server/src/runtime/conversations/task/tests.rs",
  "apps/server/src/runtime/unifier/skills/tests.rs",
  "apps/server/src/storage/sqlite/backup/tests.rs",
  "apps/server/src/storage/sqlite/profile/tests.rs",
]);

function nonShippingPath(path: string) {
  return (
    readme.test(path) ||
    guidance.test(path) ||
    sitePreview.test(path) ||
    sharedPreview.test(path) ||
    guide.test(path) ||
    site.test(path) ||
    mobile.test(path) ||
    native.test(path) ||
    relay.test(path) ||
    testSource.test(path) ||
    /^apps\/(cli|desktop|server)\/tests\//.test(path) ||
    storybook.test(path) ||
    path === "libs/testing/npm-packages.json" ||
    path === "apps/desktop/packaging/smoke.ts"
  );
}

export function packageAffected(base: string, head: string, cwd: string) {
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) return true;
  const options = { cwd, encoding: "utf8", stdio: "pipe" } as const;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", base, head], options);
    const diff = execFileSync(
      "git",
      ["diff", "--name-only", "--no-renames", "-z", base, head],
      options,
    );
    if (/[\r\n]/.test(diff)) return true;
    // Source globs include Storybook stories.
    const paths = diff
      .split("\0")
      .filter(
        (path) =>
          path &&
          !rustTests.has(path) &&
          !/^libs\/client\/src\/.+\.stories\.tsx$/.test(path) &&
          !path.startsWith(".agents/skills/tuki-docs/") &&
          !skill.test(path) &&
          path !== ".github/quality/repository/config.ts" &&
          !/^\.github\/quality\/.+\.test\.ts$/.test(path),
      );
    if (!paths.length) return false;
    // A missing task edge or an unknown file must never hide a shipping change.
    if (!paths.every(nonShippingPath)) return true;
    const tasks = affectedTasks(paths, cwd);
    return Object.hasOwn(tasks, "desktop:package") || Object.hasOwn(tasks, "cli:package");
  } catch {
    console.warn("Cannot compare package inputs, building all installers");
    return true;
  }
}

export function plan(base?: string, head?: string, cwd = process.cwd(), journeys: 5 | 7 = 5) {
  function full(reason: string, reuse = false) {
    if (import.meta.main) console.log("Full suite:", reason);
    return select(() => true, undefined, reuse, journeys);
  }
  if (!base || !head || ![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha)))
    return full("no verified comparison");
  const options = { cwd, encoding: "utf8", stdio: "pipe" } as const;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", base, head], options);
    const diff = execFileSync(
      "git",
      ["diff", "--name-status", "--no-renames", "-z", base, head],
      options,
    ).split("\0");
    diff.pop();
    if (!diff.length) return full("empty comparison");
    const paths = [];
    let shared;
    for (let i = 0; i < diff.length; i += 2) {
      const path = diff[i + 1];
      if (!path || !["A", "M"].includes(diff[i] ?? "") || /[\r\n]/.test(path))
        return full("move, deletion or ambiguous path");
      // The always-on repository job already runs the README assertions.
      if (readme.test(path)) continue;
      if (
        /(^|\/)(?:package\.json|Cargo\.toml|Cargo\.lock|pnpm-lock\.yaml|pnpm-workspace\.yaml|deny\.toml)$/.test(
          path,
        )
      )
        return full("dependency or license input");
      // These inputs require all tests but cannot change untracked client
      // tooling. Check every path before permitting archive reuse.
      if (/^libs\/protocol\/(?:src\/.+\.rs|bindings\/.+\.ts)$/.test(path)) {
        shared = path;
        continue;
      }
      if (
        ![
          cliRust,
          cliTest,
          smoke,
          mutationTool,
          source,
          testSource,
          storybook,
          web,
          relay,
          mobile,
          native,
          guide,
          site,
          skill,
          guidance,
          docsTool,
          sitePreview,
          sharedPreview,
          ruleTest,
        ].some((pattern) => pattern.test(path))
      )
        return full("shared or unclassified input " + JSON.stringify(path));
      paths.push(path);
    }
    if (shared) return full("shared input " + JSON.stringify(shared), true);
    if (!paths.length) return select(() => false, []);
    // Supply the exact Git comparison, excluding inputs already covered above.
    const tasks = affectedTasks(paths, cwd);
    // A rebuild is a prerequisite for every suite. Only ignore that edge when
    // all changed server sources have explicit area inputs in Moon.
    const sources = paths.filter((path) => path.startsWith("apps/server/src/"));
    const scoped = sources.length > 0 && sources.every(featureSuites);
    const has: HasTask = (task) => {
      if (!Object.hasOwn(tasks, task)) return false;
      if (!scoped || !integrations.includes(task)) return true;
      return (
        Boolean(tasks[task]?.files?.length) ||
        (task === "web:integration" && Object.hasOwn(tasks, "web:build"))
      );
    };
    for (const path of paths) {
      // Moon can report just one matching file per task. In a mixed edit
      // one guidance file must not supply another's missing inputs.
      if (paths.length > 1 && (guidance.test(path) || skill.test(path))) {
        const individual = affectedTasks([path], cwd);
        if (!covered(path, (task) => Object.hasOwn(individual, task)))
          return full("missing guidance input " + JSON.stringify(path));
      }
      if (mutationShards([path]).length && !has("root:mutations"))
        return full("missing mutation input " + JSON.stringify(path));
      if (!covered(path, has)) return full("missing required task for " + JSON.stringify(path));
    }
    if (import.meta.main) console.log("Moon affected tasks", tasks);
    return select(has, paths, true, journeys);
  } catch {
    return full("Git or Moon comparison failed");
  }
}

// Only prune a clean, committed revision that includes the fetched target.
export function localPlan(cwd = process.cwd()) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  try {
    const base = git("rev-parse", "origin/main");
    if (!git("status", "--porcelain") && git("merge-base", base, "HEAD") === base)
      return plan(base, git("rev-parse", "HEAD"), cwd);
  } catch {
    // Missing history or a missing remote branch cannot justify skipping cases.
  }
  return plan(undefined, undefined, cwd);
}

export function localMutations(cwd = process.cwd()) {
  return localPlan(cwd).mutations;
}

export function hostedPlan(env: NodeJS.ProcessEnv) {
  if (
    env.GITHUB_EVENT_NAME === "pull_request" &&
    env.GITHUB_BASE_REF === "main" &&
    env.QUEUE_REQUIRED === "true"
  ) {
    const all = select(() => true);
    return {
      ...all,
      stage: "admission",
      full: false,
      groups: all.groups
        .filter((group) => group.name === "verify-static")
        .map((group) => ({
          ...group,
          units:
            "desktop:test client:test web:test mobile:test push-relay:test testing:test e2e:test",
        })),
      sites: [],
      coverage: "none",
      mutations: [],
    };
  }
  const selected = plan(
    env.BASE_SHA,
    env.GITHUB_SHA,
    process.cwd(),
    env.GITHUB_EVENT_NAME === "merge_group" ? 7 : 5,
  );
  const groups = selected.groups.flatMap((group) =>
    group.name === "verify-backend"
      ? [
          { name: "verify-backend", targets: "root:backend-tests" },
          { name: "verify-backend-lint", targets: "root:backend-lint" },
        ]
      : [group],
  );
  return { ...selected, groups, stage: "verification" };
}

if (import.meta.main) {
  if (!process.env.GITHUB_OUTPUT) throw new Error("Missing workflow output file");
  const selected = hostedPlan(process.env);
  console.log("Quality checks", selected);
  for (const [name, value] of Object.entries(selected))
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      name + "=" + (typeof value === "string" ? value : JSON.stringify(value)) + "\n",
    );
}
