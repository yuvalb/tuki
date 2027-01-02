import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { mutationSuites } from "./mutations.ts";
import { hostedPlan, plan, localMutations, localPlan, packageAffected } from "./plan.ts";
import { shouldPublish } from "./nightly.ts";
import { isParentMoonSetting } from "./repository/config.ts";

const e2e = ["verify-e2e-1", "verify-e2e-2", "verify-e2e-3", "verify-e2e-4", "verify-e2e-5"];
const frontend = ["verify-static", "verify-storybook"];
const clientShards = [
  "agent-tools context-unifier project-context",
  "accounts phones-workspace project-actions",
  "steering phones",
  "prompt checkpoints merge predictions",
  "delegation worktrees session-options",
  "hosts boards failures session-actions phrases",
  "workflows home reply-suggestions",
  "queue projects diff-comments github",
];
const rustShards = [
  "status providers " + clientShards[0],
  "sessions",
  clientShards[1]!,
  "browser-security " + clientShards[2],
  ...clientShards.slice(3),
];
const all = [
  "draft diagrams diff-progress scores whiteboard speech stories web-host watch " + rustShards[0],
  ...rustShards.slice(1),
];
const full = {
  groups: ["verify-backend", ...frontend, "verify-node", "verify-integration", ...e2e],
  sites: ["docs", "website"],
  coverage: "both",
  mutations: all,
  licenses: true,
  full: true,
  reuse: false,
};

function workspace(root: string) {
  for (const key of Object.keys(process.env)) if (isParentMoonSetting(key)) delete process.env[key];
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: root,
      encoding: "utf8",
    }).trim();
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const file = (path: string) => {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    return dest;
  };
  git("init", "-q", "-b", "main");
  const projects = [
    "apps/cli",
    "apps/desktop",
    "apps/docs",
    "apps/mobile",
    "apps/server",
    "apps/push-relay",
    "apps/web",
    "apps/website",
    "libs/client",
    "libs/packaging",
    "libs/protocol",
    "libs/testing",
    "e2e",
  ];
  for (const path of [
    ".gitignore",
    ".moon/workspace.yml",
    ".moon/tasks/quality.yml",
    ".moon/toolchains.yml",
    "moon.yml",
    ...projects.map((p) => p + "/moon.yml"),
  ]) {
    copyFileSync(new URL("../../" + path, import.meta.url), file(path));
  }
  const initial = commit();
  git("switch", "-qc", "feature");
  return { git, file, commit, initial };
}

test("nightlies compare the entire package against the last published preview", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "nightly-plan-"));
  const { git, file, commit, initial } = workspace(repo.path);
  const release = (target: string, day: number) => ({
    draft: false,
    prerelease: true,
    tag_name: "v0.1.0-nightly.20260101." + day,
    published_at: new Date(day * 86400000).toISOString(),
    target_commitish: target,
  });
  const build = (base: string, head: string) =>
    shouldPublish(
      head,
      () =>
        JSON.stringify([
          [release(initial, 1), { ...release(head, 3), draft: true }],
          [release(base, 2)],
        ]),
      repo.path,
    );
  const change = (path: string) => {
    writeFileSync(file(path), "change\n");
    return commit();
  };
  const app = change("apps/web/main.tsx");
  const docs = change("apps/docs/src/content/docs/nightly.mdx");
  assert.equal(build(app, docs), false, "a guide alone needs no installers");
  assert.equal(build(initial, docs), true, "an unpublished web change still needs a build");
  assert.equal(build("f".repeat(40), docs), true, "missing history");
  assert.equal(build("main", docs), true, "ambiguous release target");
  change("apps/server/src/runtime/conversations/profile/tests.rs");
  change("apps/server/src/storage/sqlite/profile/tests.rs");
  const rustTests = change("apps/server/src/runtime/conversations/task/tests.rs");
  assert.equal(build(docs, rustTests), false, "Rust test module inside the source tree");
  const contributing = change("CONTRIBUTING.md");
  assert.equal(build(rustTests, contributing), false, "contributor documentation");
  const development = change("DEVELOPMENT.md");
  assert.equal(build(contributing, development), false, "development guide");
  const design = change(".agents/skills/tuki-design/SKILL.md");
  assert.equal(build(development, design), false, "shared design guidance");
  const moon = change(".agents/skills/tuki-moon/SKILL.md");
  assert.equal(build(design, moon), false, "shared Moon guidance");
  const quality = change(".agents/skills/tuki-quality/SKILL.md");
  assert.equal(build(moon, quality), false, "shared quality guidance");
  for (const path of [
    "apps/docs/tests/preview.ts",
    "apps/docs/tests/visuals.ts",
    "apps/website/tests/preview.ts",
    ".github/quality/site-preview.ts",
    "apps/website/src/pages/index.astro",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".agents/skills/tuki-anti-patterns/SKILL.md",
    ".agents/skills/tuki-anti-patterns/references/design.md",
    ".agents/skills/tuki-client/SKILL.md",
    "apps/mobile/README.md",
    "libs/packaging/README.md",
    "apps/mobile/tests/mobile.test.ts",
    "apps/mobile/main.ts",
    "apps/mobile/android/app/build.gradle",
    "apps/mobile/ios/App/App/App.swift",
    "apps/push-relay/relay.ts",
    "apps/push-relay/relay.test.ts",
    "apps/push-relay/tests/deployment.test.ts",
    "apps/push-relay/tests/receiver.ts",
    "apps/push-relay/package-lock.json",
    "apps/push-relay/README.md",
    "apps/server/src/runtime/viewers/phones/tests.rs",
    "apps/server/src/runtime/viewers/phones/devices/tests.rs",
    "README.md",
    "libs/client/src/automation/workflows/workflowDraft.test.ts",
    "libs/client/src/chat/planComments.test.ts",
    "libs/client/src/chat/diagram.test.ts",
    "libs/client/src/contexts/Contexts.stories.tsx",
    "libs/client/.storybook/preview.ts",
    "libs/client/.storybook/workspace.tsx",
    "libs/client/.storybook/storybook.lock",
    ".github/quality/plan.test.ts",
    ".github/quality/repository/moon.test.ts",
    ".github/quality/repository/config.ts",
    "apps/cli/src/agents/tests.rs",
    "libs/testing/npm-packages.json",
    "apps/cli/src/service/tests.rs",
    "apps/cli/src/update/tests.rs",
    "apps/cli/tests/arguments.rs",
    "apps/cli/tests/journey.ts",
    "apps/desktop/packaging/smoke.ts",
    "apps/desktop/tests/browser/stream.spec.ts",
    "apps/desktop/tests/story-states.ts",
    "apps/desktop/tests/story-states.test.ts",
    "apps/web/tests/launcher.test.ts",
    "apps/web/host.test.ts",
    "e2e/conversations/references.spec.ts",
    "apps/server/tests/integration/conversations/prompt.test.ts",
    "libs/testing/peers/agent.ts",
    "e2e/playwright.config.ts",
    "libs/testing/peers/prompt.ts",
  ])
    change(path);
  assert.equal(
    build(app, git("rev-parse", "HEAD")),
    false,
    "no desktop inputs in the docs, site, mobile shell, standalone relay or tests",
  );
  for (const path of [
    "apps/desktop/src/main/index.ts",
    "apps/web/host.ts",
    "apps/web/start.ts",
    "libs/client/src/app/App.tsx",
    "apps/server/src/main.rs",
    "apps/server/src/browser/documents.rs",
    "apps/server/src/browser/dialogs.rs",
    "apps/server/src/browser/socket.rs",
    "apps/server/src/browser/mod.rs",
    "apps/server/src/runtime/viewers/phones/devices.rs",
    "apps/server/src/new-module/tests.rs",
    "libs/protocol/src/workspace.rs",
    ".github/quality/repository/unknown.ts",
    "pnpm-lock.yaml",
    "apps/desktop/packaging/build.ts",
    "apps/cli/src/main.rs",
    "apps/cli/package.ts",
    "libs/packaging/index.ts",
    "apps/desktop/tests/package.json",
    "unknown/input",
  ]) {
    const base = git("rev-parse", "HEAD");
    assert.equal(build(base, change(path)), true, path);
  }
  const before = git("rev-parse", "HEAD");
  git("mv", "apps/web/main.tsx", file("apps/docs/src/removed.tsx"));
  assert.equal(build(before, commit()), true, "moving source into docs removes a package input");
  git("mv", "apps/docs/src/removed.tsx", "apps/web/main.tsx");
  assert.equal(build(before, commit()), false, "reverted changes leave the same tree");

  // A guide becomes a shipping input if a future package starts bundling it.
  const config = file("apps/desktop/moon.yml");
  const guide = "apps/docs/src/content/docs/bundled.mdx";
  const yaml = readFileSync(config, "utf8");
  writeFileSync(config, yaml.replace('"packaging/build.ts"', '"/' + guide + '"'));
  const bundled = commit();
  assert.equal(build(bundled, change(guide)), true, "Moon package inputs override the skip");
  writeFileSync(config, "tasks: [");
  assert.equal(build(app, docs), true, "a broken task graph cannot justify skipping");
});

test("relay upgrades check the standalone install and fail closed without pairing inputs", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "relay-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  const manifest = "apps/push-relay/package.json";
  copyFileSync(new URL("../../" + manifest, import.meta.url), file(manifest));
  const upgrade = commit();
  assert.deepEqual(plan(initial, upgrade, repo.path), plan());
  assert.equal(packageAffected(initial, upgrade, repo.path), false);
  const config = file("apps/server/moon.yml");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace("/apps/push-relay/relay.ts", "missing.ts"),
  );
  const missing = commit();
  writeFileSync(file("apps/push-relay/relay.ts"), "export {}");
  assert.deepEqual(plan(missing, commit(), repo.path), plan());
});

test("documentation tooling and contributor guidance keep their checks in mixed PRs", (t) => {
  t.mock.property(process, "env", { ...process.env, TUKI_MOBILE_PUSH: "1", TUKI_COVERAGE: "1" });
  using repo = mkdtempDisposableSync(join(tmpdir(), "docs-plan-"));
  const { git, file, commit, initial } = workspace(repo.path);
  let base = initial;
  function change(...paths: string[]) {
    git("update-ref", "refs/remotes/origin/main", base);
    for (const path of paths) writeFileSync(file(path), "change after " + base + "\n");
    const head = commit();
    const result = plan(base, head, repo.path);
    base = head;
    return result;
  }
  const scripts = ".agents/skills/tuki-docs/scripts/";
  const preview = ".github/quality/site-preview.ts";
  const capture = scripts + "capture.ts";
  const staticOnly = {
    groups: [{ name: "verify-static", targets: "root:format root:lint root:typecheck" }],
    sites: [],
    coverage: "none",
    mutations: [],
    full: false,
    licenses: false,
    reuse: true,
  };
  for (const name of ["capture", "capture-workspace", "compose-workspace"])
    assert.deepEqual(change(scripts + name + ".ts"), staticOnly);
  const sites = ["docs", "website"];
  for (const site of sites)
    assert.deepEqual(change("apps/" + site + "/tests/preview.ts"), {
      ...staticOnly,
      sites: [site],
    });
  assert.deepEqual(change("apps/docs/tests/visuals.ts"), { ...staticOnly, sites: ["docs"] });
  assert.deepEqual(change(preview), { ...staticOnly, sites, coverage: "server" });
  for (const path of [
    ".agents/skills/tuki-anti-patterns/SKILL.md",
    ".agents/skills/tuki-anti-patterns/references/design.md",
    "AGENTS.md",
    "CLAUDE.md",
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "SECURITY.md",
    "GOVERNANCE.md",
    ".github/pull_request_template.md",
    ".github/ISSUE_TEMPLATE/config.yml",
    ".github/ISSUE_TEMPLATE/bug.yml",
    ".github/ISSUE_TEMPLATE/feature.yml",
  ])
    assert.deepEqual(change(path), { ...staticOnly, groups: [], coverage: "server" }, path);
  const mixed = change(
    capture,
    preview,
    "AGENTS.md",
    ".github/ISSUE_TEMPLATE/config.yml",
    "apps/desktop/tests/story-states.ts",
    "libs/client/src/app/App.tsx",
    "apps/docs/public/images/example.png",
  );
  assert.deepEqual(localPlan(repo.path), mixed);
  assert.deepEqual(
    { ...mixed, groups: mixed.groups.map((group) => group.name) },
    {
      ...staticOnly,
      groups: [...frontend, "verify-node", ...e2e],
      sites,
      coverage: "both",
      mutations: ["stories"],
    },
  );
  for (const path of [
    scripts + "unknown.ts",
    ".agents/skills/tuki-anti-patterns/references/unknown.ts",
    "apps/docs/tests/unknown.ts",
    "OTHER.md",
    ".github/ISSUE_TEMPLATE/unknown.yml",
    "tsconfig.base.json",
  ])
    assert.deepEqual(change(capture, path), plan());
  const config = file("apps/website/moon.yml");
  writeFileSync(config, readFileSync(config, "utf8").replace("/" + preview, "/missing.ts"));
  base = commit();
  assert.deepEqual(change(preview), plan());
  writeFileSync(config, readFileSync(config, "utf8").replace("tests/**/*.ts", "missing.ts"));
  base = commit();
  assert.deepEqual(change("apps/website/tests/preview.ts"), plan());
  const root = file("moon.yml");
  writeFileSync(
    root,
    readFileSync(root, "utf8")
      .replace(scripts + '*.ts"', 'missing.ts"')
      .replace("CONTRIBUTING.md", "missing.md"),
  );
  base = commit();
  assert.deepEqual(change(capture), plan());
  assert.deepEqual(change("CONTRIBUTING.md"), plan());
  assert.deepEqual(change("CONTRIBUTING.md", ".github/ISSUE_TEMPLATE/bug.yml"), plan());
  writeFileSync(
    root,
    readFileSync(root, "utf8").replace(".github/ISSUE_TEMPLATE/*.yml", "missing.yml"),
  );
  base = commit();
  assert.deepEqual(change(".github/ISSUE_TEMPLATE/bug.yml"), plan());
  assert.deepEqual(change(".github/ISSUE_TEMPLATE/bug.yml", "AGENTS.md"), plan());
});

test("main includes intervening unverified pushes and rejects an unrelated baseline", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "main-plan-"));
  const { file, commit, git, initial } = workspace(repo.path);
  writeFileSync(file("apps/cli/src/host.rs"), "first");
  const cancelled = commit();
  writeFileSync(file("apps/docs/src/content/docs/guides/backups.mdx"), "second");
  const head = commit();
  assert.deepEqual(plan(cancelled, head, repo.path).groups, []);
  const cumulative = plan(initial, head, repo.path);
  assert.deepEqual(
    cumulative.groups.map((group) => group.name),
    ["verify-backend", "verify-node"],
  );
  assert.deepEqual(cumulative.sites, ["docs"]);
  git("switch", "-qc", "other", initial);
  writeFileSync(file("apps/cli/src/host.rs"), "different");
  const unrelated = commit();
  assert.deepEqual(plan(unrelated, head, repo.path), plan());
  assert.deepEqual(plan(undefined, head, repo.path), plan());
});

test("dependency and policy changes keep both license checks", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "license-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  let base = initial;
  for (const path of [
    "deny.toml",
    "Cargo.lock",
    "apps/desktop/package.json",
    "pnpm-lock.yaml",
    ".github/quality/licenses.ts",
    "apps/mobile/android/package.json",
  ]) {
    writeFileSync(file(path), "{}\n");
    const head = commit();
    assert.deepEqual(plan(base, head, repo.path), plan(), path);
    base = head;
  }
});

test("Moon selects the required checks from the actual PR diff", (t) => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "quality-plan-"));
  const { git, file, commit, initial } = workspace(repo.path);
  let base = initial;
  function selection(...paths: string[]) {
    for (const path of paths) writeFileSync(file(path), "change after " + base + "\n");
    const head = commit();
    const result = plan(base, head, repo.path);
    base = head;
    return result;
  }
  function change(...paths: string[]) {
    const result = selection(...paths);
    return { ...result, groups: result.groups.map((group) => group.name) };
  }

  const docs = {
    groups: [],
    sites: ["docs"],
    coverage: "none",
    mutations: [],
    full: false,
    licenses: false,
    reuse: true,
  };
  const cliSelection = { ...docs, sites: [], coverage: "server" };
  assert.deepEqual(change("apps/cli/src/host.rs"), {
    ...cliSelection,
    groups: ["verify-backend", "verify-node"],
  });
  assert.deepEqual(change("apps/cli/tests/arguments.rs"), {
    ...cliSelection,
    groups: ["verify-backend"],
  });
  for (const file of ["host.test.ts", "journey.ts", "package.test.ts"])
    assert.deepEqual(change("apps/cli/tests/" + file), {
      ...cliSelection,
      groups: ["verify-static", "verify-node"],
    });
  assert.deepEqual(change("apps/cli/tests/unknown.ts"), full);
  assert.deepEqual(change("apps/docs/src/content/docs/guides/backups.mdx"), docs);
  const site = { ...docs, sites: ["website"] };
  assert.deepEqual(change("apps/docs/src/styles/home.css", "apps/website/src/pages/index.astro"), {
    ...docs,
    sites: ["docs", "website"],
  });
  assert.deepEqual(change("apps/website/src/pages/index.astro"), site);
  assert.deepEqual(change("apps/website/public/_headers", "apps/website/wrangler.jsonc"), site);
  assert.deepEqual(change("apps/docs/public/images/workspace-review.png"), docs);
  assert.deepEqual(change("apps/website/src/assets/board.png"), site);
  // The website draws the same birds as the client.
  assert.deepEqual(change("libs/client/src/parrot/parrot.ts").sites, ["website"]);
  assert.deepEqual(change("libs/client/src/parrot/parrot-scene.css").sites, []);
  assert.deepEqual(
    change("apps/docs/sidebar.ts", "apps/docs/src/content/docs/guides/another.mdx"),
    { ...docs, groups: ["verify-static"], coverage: "server" },
  );
  assert.deepEqual(change("apps/docs/moved.ts"), {
    ...docs,
    groups: ["verify-static"],
    coverage: "server",
  });
  assert.deepEqual(change("apps/docs/csp.ts", "apps/docs/public/_headers"), docs);
  assert.deepEqual(change("apps/docs/astro.config.ts", "apps/docs/wrangler.jsonc"), docs);
  for (const path of ["agents/tools.mdx", "guides/workflows.mdx"]) {
    assert.deepEqual(change("apps/docs/src/content/docs/" + path), {
      ...docs,
      groups: ["verify-node"],
      coverage: "server",
    });
  }
  const ui = {
    groups: [...frontend, "verify-node", ...e2e],
    sites: [],
    coverage: "both",
    mutations: [],
    full: false,
    licenses: false,
    reuse: true,
  };
  const node = {
    ...ui,
    groups: ["verify-static", "verify-node"],
    coverage: "server",
  };
  const browser = {
    ...ui,
    groups: ["verify-static", ...e2e],
    coverage: "none",
  };
  const stories = { ...ui, groups: frontend, coverage: "ui" };
  const shell = { ...node, groups: [...node.groups, ...e2e] };
  const mobileTest = { name: "verify-node", targets: "mobile:test" };
  const mobile = {
    ...browser,
    groups: [
      {
        name: "verify-static",
        targets: "mobile:format mobile:lint mobile:typecheck mobile:build",
      },
      mobileTest,
    ],
  };
  for (const file of ["main.ts", "index.html", "mobile.css", "native.ts"])
    assert.deepEqual(selection("apps/mobile/" + file), mobile, file);
  assert.deepEqual(selection("apps/mobile/tests/mobile.test.ts"), {
    ...mobile,
    groups: [
      {
        name: "verify-static",
        targets: "mobile:format mobile:lint mobile:typecheck",
      },
      mobileTest,
    ],
  });
  for (const file of ["android/app/src/main/AndroidManifest.xml", "ios/App/App/Info.plist"])
    assert.deepEqual(selection("apps/mobile/" + file), {
      ...mobile,
      groups: [mobileTest],
    });
  for (const [path, owner, task] of [
    ["apps/desktop/src/main/registry.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/src/main/launcher.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/src/renderer/startup.test.ts", "desktop", "desktop:test"],
    ["apps/desktop/tests/packaged-startup.test.ts", "desktop", "desktop:test-startup"],
    ["apps/desktop/tests/backup-ipc.test.ts", "desktop", "desktop:test-startup"],
    ["apps/web/tests/launcher.test.ts", "web", "web:test-startup"],
    ["apps/web/host.test.ts", "web", "web:test"],
    ["libs/client/src/platform/browser.test.ts", "client", "client:test"],
    ["libs/client/src/chat/modelReleases.test.ts", "client", "client:test"],
    [
      "apps/server/tests/integration/agents/provider-guard.test.ts",
      "server",
      "server:integration-agents",
    ],
    ["apps/web/tests/integration/pairing.test.ts", "web", "web:integration"],
    ["apps/mobile/tests/integration/watch.test.ts", "mobile", "mobile:integration"],
    ["libs/testing/server-environment.test.ts", "testing", "testing:test-resume"],
    ["e2e/fixtures/launch-settings.test.ts", "e2e", "e2e:test-resume"],
  ] as const) {
    assert.deepEqual(
      selection(path),
      {
        ...node,
        mutations: path === "apps/web/host.test.ts" ? ["web-host"] : [],
        groups: [
          {
            name: "verify-static",
            targets:
              owner === "server"
                ? "server:typecheck server:format-ts server:lint-ts"
                : owner + ":format " + owner + ":lint " + owner + ":typecheck",
          },
          { name: "verify-node", targets: task },
        ],
      },
      path,
    );
  }
  assert.deepEqual(change("apps/desktop/tests/browser/stream.spec.ts"), browser);
  assert.deepEqual(change("e2e/fixtures/desktop.ts"), browser);
  assert.deepEqual(change("e2e/conversations/references.spec.ts"), browser);
  assert.deepEqual(change("e2e/pairing/phone.spec.ts"), browser);
  assert.deepEqual(change("e2e/pairing/phone-background.spec.ts"), browser);
  const sharedSpec = "e2e/pairing/phone.spec.ts";
  const desktopSpec = "apps/desktop/tests/browser/stream.spec.ts";
  for (const [paths, filter] of [
    [[sharedSpec], " --project=shared"],
    [[desktopSpec], " --project=desktop"],
    [[desktopSpec, sharedSpec], ""],
    [[sharedSpec, "e2e/fixtures/desktop.ts"], ""],
    [[desktopSpec, "apps/web/main.tsx"], ""],
  ] as const) {
    const before = base;
    const ordinary = selection(...paths);
    for (const count of [5, 7] as const) {
      const selected = count === 5 ? ordinary : plan(before, base, repo.path, count);
      assert.deepEqual(
        selected.groups
          .filter(({ name }) => name.startsWith("verify-e2e-"))
          .map(({ targets }) => targets),
        Array.from(
          { length: count },
          (_, i) => "e2e:run -- --shard=" + (i + 1) + "/" + count + filter,
        ),
      );
    }
  }
  for (const name of ["transcript", "side-tabs"])
    assert.deepEqual(change("e2e/conversations/" + name + ".spec.ts"), {
      ...browser,
      coverage: "server",
    });
  assert.deepEqual(change("e2e/playwright.config.ts"), shell);
  assert.deepEqual(change("e2e/run.ts"), shell);
  // Boundary tests and documentation captures import these files into the root program.
  for (const file of ["run", "fixtures/scripted-workspace", "fixtures/phone-browser"])
    assert.match(
      selection("e2e/" + file + ".ts").groups.find(({ name }) => name === "verify-static")!.targets,
      /e2e:typecheck.*root:typecheck/,
    );
  const guidance = { ...docs, sites: [], coverage: "server" };
  const tooling = { ...guidance, groups: ["verify-static"] };
  const skill = ".agents/skills/tuki-client/SKILL.md";
  const boundary = ".github/quality/boundaries.test.ts";
  assert.deepEqual(change(skill), guidance);
  assert.deepEqual(change(".agents/skills/tuki-moon/SKILL.md"), guidance);
  assert.deepEqual(change(boundary), tooling);
  assert.deepEqual(change(".github/quality/repository/moon.test.ts"), tooling);
  assert.deepEqual(selection(skill, boundary).groups, [
    { name: "verify-static", targets: "root:format root:lint root:typecheck" },
  ]);
  assert.deepEqual(change(skill, boundary, "apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change(skill, ".github/quality/unknown.test.ts"), full);
  assert.deepEqual(change(".agents/skills/tuki-unknown/SKILL.md", boundary), full);
  assert.deepEqual(change("apps/server/tests/integration/pairing/remote.test.ts"), node);
  assert.deepEqual(change("apps/server/tests/integration/pairing/phone-history.test.ts"), node);
  assert.deepEqual(change("apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/mobile/watch.test.ts"), {
    ...mobile,
    groups: ["verify-static", "verify-node"],
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/server/tests/integration/pairing/phone-push.test.ts"), node);
  assert.deepEqual(change("libs/testing/phone-host.ts"), {
    ...node,
    groups: [...node.groups, "verify-integration", ...e2e],
    mutations: [
      "phones-workspace",
      "steering phones",
      "hosts boards phrases",
      "home reply-suggestions",
      "diff-comments",
    ],
  });
  assert.deepEqual(change("libs/testing/linked-hosts.ts"), {
    ...shell,
    mutations: ["hosts boards"],
  });
  assert.deepEqual(change("e2e/pairing/hosts.spec.ts"), browser);
  const relay = { ...node, coverage: "none" };
  assert.deepEqual(change("apps/push-relay/relay.test.ts"), relay);
  assert.deepEqual(change("apps/push-relay/tests/deployment.test.ts"), relay);
  assert.deepEqual(change("apps/push-relay/tests/receiver.ts"), node);
  assert.deepEqual(change("apps/push-relay/package-lock.json"), {
    ...relay,
    licenses: true,
    groups: ["verify-node"],
  });
  assert.deepEqual(selection("apps/push-relay/relay.ts").groups, [
    { name: "verify-static", targets: "push-relay:format push-relay:lint push-relay:typecheck" },
    {
      name: "verify-node",
      targets: "push-relay:test push-relay:test-deployment server:integration-pairing",
    },
  ]);
  assert.deepEqual(change("apps/push-relay/relay.ts", "apps/mobile/watch.ts"), {
    ...node,
    mutations: ["watch"],
  });
  assert.deepEqual(change("apps/push-relay/unknown.ts"), full);
  assert.deepEqual(change("apps/web/public/manifest.webmanifest"), shell);
  assert.deepEqual(change("apps/web/public/sw.js"), shell);
  assert.deepEqual(change("apps/web/public/icon-192.png"), shell);
  for (const file of ["host.ts", "start.ts", "phone.ts", "main.tsx"]) {
    const web = selection("apps/web/" + file);
    assert.deepEqual(
      { ...web, groups: web.groups.map((group) => group.name) },
      file === "host.ts" ? { ...shell, mutations: ["web-host"] } : shell,
      file,
    );
    const targets = web.groups.flatMap(({ targets }) => targets.split(" "));
    for (const task of [
      "web:test-startup",
      "cli:test-startup",
      "desktop:test-startup",
      "web:integration",
      "e2e:run",
    ])
      assert.ok(targets.includes(task), file + " must select " + task);
    if (file === "host.ts") {
      assert.ok(targets.includes("web:test"));
      assert.ok(targets.includes("e2e:typecheck"));
    }
  }
  const launcher = selection("apps/desktop/src/main/launcher.ts");
  assert.deepEqual({ ...launcher, groups: launcher.groups.map((group) => group.name) }, shell);
  assert.equal(
    launcher.groups.find((group) => group.name === "verify-node")?.targets,
    "desktop:test desktop:test-startup",
  );
  assert.deepEqual(change("e2e/fixtures/scripted-workspace.ts"), browser);
  assert.deepEqual(change("apps/desktop/tests/stories.ts"), stories);
  assert.deepEqual(change("apps/desktop/tests/story-coverage.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-states.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
    mutations: ["stories"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-states.test.ts"), {
    ...node,
    mutations: ["stories"],
  });
  assert.deepEqual(change("apps/desktop/tests/story-coverage.test.ts"), node);
  for (const file of ["main.ts", "preview.ts", "manager.ts", "workspace.tsx", "storybook.lock"])
    assert.deepEqual(selection("libs/client/.storybook/" + file), {
      ...stories,
      groups: [
        {
          name: "verify-static",
          targets: "client:format client:lint client:typecheck",
        },
        { name: "verify-storybook", targets: "desktop:test-storybook" },
      ],
    });
  assert.deepEqual(change("libs/client/src/contexts/Contexts.stories.tsx"), ui);
  assert.deepEqual(change("libs/client/src/browser/BrowserPanel.stories.tsx"), ui);
  assert.deepEqual(change("apps/desktop/tests/report-ui.ts"), {
    ...stories,
    groups: ["verify-static"],
  });
  assert.deepEqual(
    change(
      "README.md",
      "apps/desktop/README.md",
      "apps/mobile/README.md",
      "apps/push-relay/README.md",
      "e2e/README.md",
    ),
    {
      ...docs,
      sites: [],
    },
  );
  assert.deepEqual(change("DEVELOPMENT.md"), { ...docs, sites: [] });
  assert.deepEqual(change("README.md", "e2e/conversations/references.spec.ts"), browser);
  assert.deepEqual(change("libs/client/src/chat/Message.tsx"), ui);
  for (const name of ["attention", "automationHistory", "chatLabels", "home"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard"],
    });
  for (const name of ["activity", "model"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard watch"],
    });
  for (const name of ["projects", "snapshots", "state", "transcript"])
    assert.deepEqual(change("libs/client/src/model/" + name + ".ts"), {
      ...ui,
      mutations: ["watch"],
    });
  assert.deepEqual(change("libs/client/src/platform/agentRegistry.ts").mutations, ["watch"]);
  assert.deepEqual(
    change(
      "libs/client/src/model/state.ts",
      "apps/server/tests/integration/conversations/phrases.test.ts",
    ).mutations,
    ["watch", "phrases"],
  );
  const phone = selection("libs/client/src/phone/phoneLink.ts");
  assert.equal(phone.full, false);
  assert.deepEqual(
    phone.groups
      .flatMap(({ targets }) => targets.split(" "))
      .filter((t) => t.startsWith("mobile:")),
    ["mobile:typecheck", "mobile:build", "mobile:test"],
  );
  assert.deepEqual(change("apps/server/tests/integration/projects/project-actions.test.ts"), {
    ...node,
    mutations: ["project-actions"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/terminal.rs").mutations, rustShards);
  assert.deepEqual(
    change("apps/server/src/runtime/projects/project_actions/verification.rs").mutations,
    ["project-actions"],
  );
  for (const file of [
    "build.ts",
    "installer.nsh",
    "upgrade-deb.sh",
    "speech-notices/NOTICES.txt",
  ]) {
    assert.deepEqual(change("apps/desktop/packaging/" + file), full, file);
  }
  assert.deepEqual(change("apps/desktop/packaging/smoke.ts"), {
    ...docs,
    groups: ["verify-static"],
    sites: [],
  });
  assert.deepEqual(change("apps/desktop/tests/visuals.ts"), {
    ...ui,
    groups: [...frontend, "verify-node"],
  });
  for (const image of [
    "session-setup.png",
    "darwin/session-setup.png",
    "linux/session-setup.png",
  ]) {
    assert.deepEqual(change("apps/desktop/tests/visuals/" + image), {
      ...ui,
      groups: [...frontend, "verify-node"],
    });
  }
  for (const name of ["dictation", "live-preview", "speech-engine", "speech-models"]) {
    assert.deepEqual(
      change("apps/desktop/src/main/" + name + ".test.ts"),
      { ...node, mutations: ["speech"] },
      name,
    );
  }
  for (const name of ["dictationKey", "spokenWords", "tidySpeech"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".test.ts"), {
      ...node,
      mutations: ["speech"],
    });
  assert.deepEqual(change("libs/client/src/workspace/diffProgress.test.ts"), {
    ...node,
    mutations: ["diff-progress"],
  });
  assert.deepEqual(change("libs/client/src/chat/codingScores.test.ts"), {
    ...node,
    mutations: ["scores"],
  });
  assert.deepEqual(change("libs/client/src/automation/workflows/workflowDraft.test.ts"), {
    ...node,
    mutations: ["draft"],
  });
  for (const name of ["shared", "sketches"])
    assert.deepEqual(change("libs/client/src/whiteboard/" + name + ".test.ts"), {
      ...node,
      mutations: ["whiteboard"],
    });
  assert.deepEqual(change("libs/client/src/chat/diagram.test.ts"), {
    ...node,
    mutations: ["diagrams"],
  });
  assert.deepEqual(change("libs/client/src/chat/planComments.test.ts"), {
    ...node,
    mutations: ["draft"],
  });
  for (const name of clientShards.join(" ").split(" ")) {
    const specs = new Set(mutationSuites.find((s) => s.name === name)!.client!.map((c) => c.spec));
    for (const spec of specs) assert.deepEqual(change(spec), { ...node, mutations: [name] }, spec);
  }
  for (const [file, mutations] of [
    ["conversations/prompt-recovery.test.ts", ["prompt"]],
    ["conversations/prompt-rewind.test.ts", ["prompt"]],
    ["conversations/prompt-harness.ts", ["prompt", "failures"]],
    ["workflows/schedules.test.ts", ["workflows"]],
    ["workflows/capacity.test.ts", ["workflows"]],
    ["workflows/workflow-actions.test.ts", ["workflows"]],
  ] as const) {
    assert.deepEqual(change("apps/server/tests/integration/" + file), { ...node, mutations }, file);
  }
  const reviewPeer = selection("libs/testing/peers/review.ts");
  assert.ok(
    reviewPeer.groups.some((group) => group.targets.includes("server:integration-workspace")),
  );
  for (const name of e2e) assert.ok(reviewPeer.groups.some((group) => group.name === name));
  const rpc = ["workspace-rpc", "server", "viewer", "threads", "workspace"];
  for (const name of [...rpc, "paths", "server-environment", "peers/agent", "peers/github"]) {
    const result = selection("libs/testing/" + name + ".ts");
    const web = name === "paths" || name === "server-environment";
    const browserFixture = !rpc.includes(name) || name === "server" || name === "viewer";
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      {
        ...node,
        groups: [...node.groups, "verify-integration", ...(browserFixture ? e2e : [])],
        mutations: clientShards,
      },
      name,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-node")?.targets,
      [
        ...(web ? ["web:test-startup"] : []),
        ...(web || rpc.includes(name) ? ["cli:test-startup"] : []),
        "desktop:test-startup",
        ...(name === "viewer" || name === "threads" ? ["testing:test-resume"] : []),
        ...(name === "server-environment" ? ["testing:test-resume", "e2e:test-resume"] : []),
        "web:integration mobile:integration server:integration-agents server:integration-pairing server:integration-workflows",
      ].join(" "),
      name,
    );
    assert.equal(
      result.groups.some(({ targets }) => targets.split(" ").includes("web:typecheck")),
      web || rpc.includes(name),
      name,
    );
  }
  assert.deepEqual(change("e2e/fixtures/browser-flow.ts"), browser);
  assert.deepEqual(change("e2e/fixtures/phone-browser.ts"), browser);
  for (const name of ["audio", "dictation", "live-preview", "speech-engine", "speech-models"]) {
    assert.deepEqual(
      change("apps/desktop/src/main/" + name + ".ts"),
      { ...shell, mutations: ["speech"] },
      name,
    );
  }
  assert.deepEqual(change("apps/desktop/tests/new-helper.ts"), full);
  assert.deepEqual(change("e2e/fixtures/new-helper.ts"), full);
  assert.deepEqual(change("libs/testing/peers/account.ts"), full);
  for (const name of ["dictationKey", "spokenWords", "tidySpeech"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".ts"), {
      ...ui,
      mutations: ["speech"],
    });
  assert.deepEqual(change("libs/client/src/workspace/diffProgress.ts"), {
    ...ui,
    mutations: ["diff-progress"],
  });
  for (const name of ["codingScores", "modelChoices", "publicCatalog"])
    assert.deepEqual(change("libs/client/src/chat/" + name + ".ts"), {
      ...ui,
      mutations: ["scores"],
    });
  assert.deepEqual(change("libs/client/src/automation/workflows/workflowDraft.ts"), {
    ...ui,
    mutations: ["draft"],
  });
  for (const name of ["shapes", "shared", "sketches"])
    assert.deepEqual(change("libs/client/src/whiteboard/" + name + ".ts"), {
      ...ui,
      mutations: ["whiteboard"],
    });
  assert.deepEqual(change("libs/client/src/platform/session.ts").mutations, [
    "draft whiteboard watch",
  ]);
  assert.deepEqual(change("libs/client/src/chat/diagram.ts"), {
    ...ui,
    mutations: ["diagrams"],
  });
  assert.deepEqual(change("libs/client/src/chat/planComments.ts"), {
    ...ui,
    mutations: ["draft"],
  });
  for (const file of [
    "run-mutations",
    "mutations",
    "mutation-target",
    "mutation-case",
    "mutations/watch",
  ])
    assert.deepEqual(change(".github/quality/" + file + ".ts"), {
      ...node,
      groups: file === "mutation-target" ? ["verify-backend", "verify-static"] : ["verify-static"],
      mutations: all,
    });
  assert.deepEqual(
    change(".github/quality/run-mutations.ts", "libs/client/src/chat/planComments.ts"),
    { ...ui, mutations: all },
  );
  assert.deepEqual(change(".github/quality/mutations/unknown.json"), full);
  const backend = {
    ...ui,
    groups: ["verify-backend", "verify-node", "verify-integration", ...e2e],
    coverage: "server",
    mutations: rustShards,
  };
  assert.deepEqual(change("apps/server/src/main.rs"), backend);
  for (const file of ["documents.rs", "dialogs.rs", "events.rs", "socket.rs", "mod.rs"]) {
    assert.deepEqual(change("apps/server/src/browser/" + file).mutations, ["browser-security"]);
  }
  assert.deepEqual(change("apps/server/src/session/commands.rs"), backend);
  assert.deepEqual(change("apps/server/src/runtime/projects/worktrees.rs"), backend);
  assert.deepEqual(change("apps/server/src/runtime/projects/removal.rs").mutations, [
    "delegation worktrees",
    "projects",
  ]);
  assert.deepEqual(change("apps/server/src/standalone.rs"), backend);
  const serverTs = {
    ...backend,
    groups: ["verify-backend", "verify-static", "verify-node", "verify-integration", ...e2e],
  };
  for (const fixture of ["account", "display", "question"])
    assert.deepEqual(change("e2e/fixtures/" + fixture + ".ts"), browser);
  for (const [peer, mutations] of Object.entries({
    prompt: ["prompt", "failures"],
    failures: ["failures"],
    predictions: ["predictions"],
    steering: ["steering"],
    suggestions: ["prompt"],
  })) {
    const result = selection("libs/testing/peers/" + peer + ".ts");
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      { ...shell, mutations },
      peer,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-node")?.targets,
      (peer === "prompt" ? "cli:test-startup " : "") + "server:integration-conversations",
      peer,
    );
  }
  assert.deepEqual(change("libs/testing/peers/own-suggestions.ts"), {
    ...node,
    groups: [...node.groups, "verify-integration"],
    mutations: ["predictions", "delegation", "projects"],
  });
  for (const [path, groups, checks] of [
    [
      "apps/server/src/browser/page.ts",
      serverTs.groups,
      "server:typecheck server:format-ts server:lint-ts",
    ],
    [
      "apps/server/tests/agent.ts",
      ["verify-backend", "verify-static"],
      "server:typecheck server:format-ts server:lint-ts",
    ],
    [
      "libs/testing/peers/capabilities.ts",
      serverTs.groups,
      "desktop:typecheck testing:format testing:lint testing:typecheck",
    ],
  ] as const) {
    const result = selection(path);
    assert.deepEqual(
      { ...result, groups: result.groups.map((group) => group.name) },
      { ...serverTs, groups },
      path,
    );
    assert.equal(
      result.groups.find((group) => group.name === "verify-static")?.targets,
      checks,
      path,
    );
  }
  for (const path of ["libs/testing/peers/prompt.ts", "apps/server/src/runtime/viewers/admin.rs"]) {
    const result = selection(path);
    assert.equal(result.full, false, path);
    assert.ok(
      result.groups.some(({ targets }) => targets.split(" ").includes("cli:test-startup")),
      path,
    );
  }
  for (const file of [
    "runtime/conversations/queue.rs",
    "runtime/conversations/queue/attachments.rs",
    "runtime/conversations/queue/dispatch.rs",
    "runtime/conversations/queue/drafts.rs",
    "runtime/conversations/queue/recovery.rs",
    "runtime/conversations/queue/review.rs",
    "runtime/conversations/queue/submit.rs",
    "runtime/conversations/queue/suggestions.rs",
    "runtime/conversations/mod.rs",
    "runtime/conversations/events.rs",
    "runtime/agents/agent_tools.rs",
    "runtime/viewers/commands.rs",
    "runtime/viewers/connection.rs",
    "agent/setup.rs",
    "agent/preview.rs",
    "runtime/preferences.rs",
  ])
    assert.deepEqual(change("apps/server/src/" + file), backend, file);
  assert.deepEqual(change("apps/server/src/runtime/conversations/suggestions.rs").mutations, [
    "reply-suggestions",
  ]);
  assert.deepEqual(change("apps/server/tests/integration/conversations/stash.test.ts").mutations, [
    "queue",
  ]);
  for (const suite of ["manual-drafts", "thread-actions"]) {
    assert.deepEqual(
      change(`apps/server/tests/integration/conversations/${suite}.test.ts`).mutations,
      ["delegation"],
    );
  }
  assert.deepEqual(change("apps/server/src/runtime/conversations/new_thread.rs").mutations, [
    "agent-tools",
    "delegation",
    "home",
    "projects",
  ]);
  for (const file of ["task/graph.rs", "work.rs"]) {
    assert.deepEqual(change("apps/server/src/runtime/conversations/" + file).mutations, [
      "delegation",
    ]);
  }
  assert.deepEqual(change("libs/testing/peers/session-options.ts").mutations, [
    "delegation session-options",
    "session-actions",
    "workflows",
  ]);
  assert.deepEqual(change("apps/server/src/runtime/conversations/next_model.rs").mutations, [
    "prompt",
    "delegation session-options",
  ]);
  for (const file of [
    "runtime/conversations/quota.rs",
    "runtime/conversations/profile.rs",
    "runtime/conversations/profile/page.rs",
    "storage/sqlite/profile.rs",
  ])
    assert.deepEqual(change("apps/server/src/" + file).mutations, ["prompt"]);
  assert.deepEqual(change("apps/server/src/agent/work.rs").mutations, ["status", "prompt"]);
  assert.deepEqual(change("apps/server/src/agent/steering.rs").mutations, ["steering"]);
  assert.deepEqual(change("apps/server/src/suggestions.rs"), {
    ...backend,
    mutations: ["prompt"],
  });
  assert.deepEqual(change("apps/server/src/runtime/automation/workflows/run.rs"), {
    ...backend,
    mutations: ["workflows"],
  });
  assert.deepEqual(change("apps/server/src/runtime/boards.rs").mutations, [
    "agent-tools",
    "boards",
  ]);
  assert.deepEqual(change("apps/server/tests/integration/pairing/boards.test.ts").mutations, [
    "boards",
  ]);
  assert.deepEqual(change("apps/server/src/runtime/viewers/phones/devices/web_push.rs"), {
    ...backend,
    mutations: ["phones-workspace"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/phones/devices.rs"), {
    ...backend,
    mutations: ["phones-workspace", "phones", "hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/hosts/outgoing.rs"), {
    ...backend,
    mutations: ["hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/viewers/hosts/relay.rs"), {
    ...backend,
    mutations: ["hosts"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/document.rs"), {
    ...backend,
    mutations: ["phones-workspace", "checkpoints"],
  });
  assert.deepEqual(change("apps/server/src/runtime/workspace/checkpoints.rs").mutations, [
    "checkpoints",
  ]);
  for (const path of [
    "apps/server/src/runtime/workspace/repository.rs",
    "apps/server/src/runtime/workspace/repository/conflicts.rs",
    "apps/server/src/runtime/workspace/repository/resolution.rs",
    "apps/server/src/runtime/workspace/staging.rs",
    "apps/server/tests/integration/workspace/workspace.test.ts",
  ])
    assert.deepEqual(change(path).mutations, ["merge"]);
  for (const module of ["draft", "lines", "read", "reviews", "search", "trends", "write"])
    assert.deepEqual(change(`apps/server/src/runtime/workspace/github/${module}.rs`).mutations, [
      "github",
    ]);
  assert.deepEqual(change("apps/server/tests/websocket/providers.rs").mutations, ["providers"]);
  assert.deepEqual(change("apps/server/tests/browser.rs").mutations, []);
  git("update-ref", "refs/remotes/origin/main", base);
  const combination = change(
    "apps/server/tests/integration/conversations/prompt.test.ts",
    "apps/desktop/src/main/speech-models.test.ts",
    "apps/server/src/runtime/viewers/phones/devices.rs",
    "libs/testing/phone-host.ts",
  );
  assert.deepEqual(combination.mutations, [
    "speech",
    "phones-workspace",
    "steering phones",
    "prompt",
    "hosts boards phrases",
    "home reply-suggestions",
    "diff-comments",
  ]);
  assert.deepEqual(localMutations(repo.path), combination.mutations);
  const local = localPlan(repo.path);
  assert.deepEqual({ ...local, groups: local.groups.map((group) => group.name) }, combination);
  writeFileSync(file("uncommitted.txt"), "unknown");
  assert.deepEqual(localMutations(repo.path), all);
  assert.equal(localPlan(repo.path).full, true);
  assert.deepEqual(change("apps/web/main.tsx"), full);
  assert.deepEqual(change("apps/web/main.tsx"), shell);
  assert.deepEqual(change("apps/desktop/src/index.ts", "apps/docs/src/content/docs/index.mdx"), {
    ...shell,
    sites: ["docs"],
  });
  git("mv", "apps/server/src/main.rs", "apps/docs/src/content/docs/moved.mdx");
  const moved = plan(base, commit(), repo.path);
  const fallback = { ...full, groups: moved.groups };
  assert.deepEqual(
    moved.groups.map((group) => group.name),
    full.groups,
  );
  assert.deepEqual(
    moved.groups.map((group) => group.targets),
    [
      "root:verify-backend",
      "server:typecheck server:format-ts server:lint-ts cli:format-ts cli:lint-ts cli:typecheck client:format client:lint client:typecheck web:format web:lint web:typecheck desktop:format desktop:lint desktop:typecheck e2e:format e2e:lint e2e:typecheck testing:format testing:lint testing:typecheck packaging:format packaging:lint packaging:typecheck root:format root:lint root:typecheck push-relay:format push-relay:lint push-relay:typecheck mobile:format mobile:lint mobile:typecheck mobile:build",
      "desktop:test-storybook",
      "client:test web:test web:test-startup cli:test-startup desktop:test desktop:test-startup push-relay:test push-relay:test-deployment mobile:test testing:test e2e:test web:integration mobile:integration server:integration-agents server:integration-pairing server:integration-workflows",
      "server:integration-conversations server:integration-projects server:integration-workspace",
      "e2e:run -- --shard=1/5",
      "e2e:run -- --shard=2/5",
      "e2e:run -- --shard=3/5",
      "e2e:run -- --shard=4/5",
      "e2e:run -- --shard=5/5",
    ],
  );
  assert.deepEqual(moved, fallback);

  // Break edges in the base configuration, then change each input on its own.
  const cli = file("apps/cli/moon.yml");
  const cliYaml = readFileSync(cli, "utf8");
  const cliInputs = [
    "libs/testing/server-environment.ts",
    "libs/testing/peers/prompt.ts",
    "libs/testing/paths.ts",
  ];
  writeFileSync(
    cli,
    cliInputs.reduce((text, path) => text.replace(path, "missing.ts"), cliYaml),
  );
  base = commit();
  for (const path of cliInputs) assert.deepEqual(change(path), full, path);
  writeFileSync(cli, cliYaml);
  const config = file("moon.yml");
  const yaml = readFileSync(config, "utf8");
  writeFileSync(
    config,
    yaml.replace("{projects,snapshots,state,transcript}", "{projects,snapshots,transcript}"),
  );
  base = commit();
  assert.deepEqual(change("libs/client/src/model/state.ts"), full);
  const missing = [
    skill,
    "e2e/conversations/transcript.spec.ts",
    "e2e/conversations/side-tabs.spec.ts",
    "libs/testing/phone-host.ts",
    "libs/testing/linked-hosts.ts",
    "apps/server/tests/integration/pairing/hosts.test.ts",
    "apps/server/tests/integration/pairing/boards.test.ts",
    "apps/server/tests/integration/conversations/diff-comments.test.ts",
    "apps/server/tests/integration/conversations/reply-suggestions.test.ts",
    "apps/server/tests/integration/pairing/phones.test.ts",
    "apps/mobile/watch.ts",
    "apps/mobile/watch.test.ts",
    "apps/mobile/status.ts",
    "apps/server/tests/integration/pairing/phones-workspace.test.ts",
    "apps/server/tests/integration/workspace/workspace.test.ts",
    "libs/client/src/automation/workflows/workflowDraft.test.ts",
    "libs/client/src/chat/codingScores.test.ts",
    "libs/client/src/workspace/diffProgress.test.ts",
    "apps/desktop/tests/story-states.ts",
    "libs/client/src/chat/planComments.test.ts",
    "libs/client/src/chat/diagram.test.ts",
    "apps/desktop/tests/story-states.test.ts",
    "apps/desktop/src/main/speech-models.ts",
    "apps/desktop/src/main/speech-models.test.ts",
    "apps/web/host.ts",
    "apps/web/host.test.ts",
  ];
  writeFileSync(
    config,
    missing.reduce((text, path) => text.replaceAll(path, "missing.ts"), yaml),
  );
  base = commit();
  for (const path of missing) assert.deepEqual(change(path), full, path);
  assert.deepEqual(change("apps/docs/src/content/docs/another.mdx"), docs);

  t.mock.property(process, "env", {
    ...process.env,
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    TUKI_TEST_INSTALLER: "1",
  });
  const suiteInputs = [
    ["apps/desktop", "/libs/testing/peers/prompt.ts", "libs/testing/peers/prompt.ts"],
    [
      "apps/cli",
      "/libs/testing/{workspace-rpc,server,viewer,threads,workspace}.ts",
      "libs/testing/viewer.ts",
    ],
    ["apps/web", "tests/integration/*.test.ts", "apps/web/tests/integration/pairing.test.ts"],
    ["apps/mobile", "tests/integration/*.test.ts", "apps/mobile/tests/integration/watch.test.ts"],
    [
      "apps/server",
      "src/runtime/viewers/phones/devices.rs",
      "apps/server/src/runtime/viewers/phones/devices.rs",
    ],
    [
      "apps/server",
      "tests/integration/agents/*.test.ts",
      "apps/server/tests/integration/agents/provider-guard.test.ts",
    ],
    ["e2e", "**/*.spec.ts", "e2e/pairing/phone.spec.ts"],
    ["e2e", "/libs/testing/linked-hosts.ts", "libs/testing/linked-hosts.ts"],
    ["e2e", "/libs/testing/phone-host.ts", "libs/testing/phone-host.ts"],
    ["e2e", "/apps/desktop/tests/**/*.spec.ts", "apps/desktop/tests/browser/stream.spec.ts"],
    ["libs/client", "src/**/*", "libs/client/src/chat/modelReleases.test.ts"],
    ["apps/server", "src/**/*.ts", "apps/server/src/browser/page.ts"],
    ["apps/server", "**/*.ts", "apps/server/tests/agent.ts"],
    ["apps/web", "tests/launcher.test.ts", "apps/web/tests/launcher.test.ts"],
    ["apps/web", "host.test.ts", "apps/web/host.test.ts"],
    ["apps/web", "/libs/testing/paths.ts", "libs/testing/paths.ts"],
    ["apps/web", "/libs/testing/server-environment.ts", "libs/testing/server-environment.ts"],
  ] as const;
  for (const [owner, input] of suiteInputs) {
    const path = file(owner + "/moon.yml");
    const text = readFileSync(path, "utf8");
    assert.ok(text.includes('"' + input + '"'), input);
    writeFileSync(path, text.replace('"' + input + '"', '"missing.ts"'));
  }
  base = commit();
  for (const [, , path] of suiteInputs) assert.deepEqual(change(path), full, path);
  assert.deepEqual(change("e2e/fixtures/browser-flow.ts"), browser);

  const app = file("apps/mobile/moon.yml");
  const mobileYaml = readFileSync(app, "utf8");
  writeFileSync(app, mobileYaml.replaceAll('"tests/**/*.ts"', '"missing.ts"'));
  base = commit();
  assert.deepEqual(change("apps/mobile/tests/mobile.test.ts"), full);
  writeFileSync(app, mobileYaml.replace("/libs/client/src/**/*", "/missing/**/*"));
  base = commit();
  assert.deepEqual(change("libs/client/src/phone/phone.ts"), full);
  writeFileSync(app, mobileYaml.replace("/libs/client/src/phone/phoneLink.ts", "/missing.ts"));
  base = commit();
  assert.deepEqual(change("libs/client/src/phone/phoneLink.ts"), full);
  writeFileSync(app, mobileYaml.replaceAll("/libs/client/src/model/**/*", "/missing.ts"));
  base = commit();
  assert.deepEqual(change("libs/client/src/model/activity.ts"), full);
  writeFileSync(app, mobileYaml.replaceAll("/platform/{agentRegistry,session}.ts", "/missing.ts"));
  base = commit();
  assert.deepEqual(change("libs/client/src/platform/session.ts"), full);
  assert.deepEqual(selection("apps/mobile/main.ts"), mobile);

  const client = file("libs/client/moon.yml");
  const clientYaml = readFileSync(client, "utf8");
  writeFileSync(client, clientYaml.replaceAll(".storybook/**/*", "missing/**/*"));
  base = commit();
  assert.deepEqual(change("libs/client/.storybook/preview.ts"), full);

  for (const path of [
    ".github/actions/setup-node/action.yml",
    ".github/actions/setup-quality/action.yml",
    ".github/workflows/quality.yml",
    ".github/quality/site-performance.ts",
    "pnpm-lock.yaml",
    "rust-toolchain.toml",
    "apps/web/.prettierignore",
    "apps/mobile/package.json",
    "apps/mobile/tsconfig.json",
    "apps/mobile/moon.yml",
    "libs/client/.oxlintrc.json",
    "apps/server/Cargo.toml",
    "apps/server/build.rs",
    ".agents/skills/tuki-docs/scripts/new-preview.ts",
    "apps/website/package.json",
    "apps/website/tsconfig.json",
    "apps/website/moon.yml",
    "apps/docs/package.json",
    "apps/docs/tsconfig.json",
    "apps/docs/moon.yml",
    "new-project/file.ts",
  ]) {
    assert.deepEqual(change(path, "apps/docs/src/content/docs/extra-" + base + ".mdx"), full, path);
  }
  assert.deepEqual(change("libs/protocol/src/workspace.rs"), {
    ...full,
    reuse: true,
  });
  assert.deepEqual(change("libs/protocol/src/workspace.rs", "libs/client/.oxlintrc.json"), full);
  assert.deepEqual(plan(base, base, repo.path), fallback);
  assert.deepEqual(plan(undefined, base, repo.path), fallback);
  assert.deepEqual(plan("f".repeat(40), base, repo.path), fallback);
});

test("integration selection separates binary prerequisites from the affected areas", () => {
  using repo = mkdtempDisposableSync(join(tmpdir(), "integration-plan-"));
  const { file, commit, initial } = workspace(repo.path);
  let base = initial;
  function selected(...paths: string[]) {
    for (const path of paths) writeFileSync(file(path), "change after " + base + "\n");
    const head = commit();
    const result = plan(base, head, repo.path);
    base = head;
    assert.equal(result.full, false, paths.join(", "));
    return result.groups
      .flatMap(({ targets }) => targets.split(" "))
      .filter((target) => target.includes(":integration"))
      .sort();
  }
  const agents = "server:integration-agents";
  const conversations = "server:integration-conversations";
  const pairing = "server:integration-pairing";
  const projects = "server:integration-projects";
  const workflows = "server:integration-workflows";
  const workspaceTests = "server:integration-workspace";
  const web = "web:integration";
  const mobile = "mobile:integration";
  const all = [mobile, agents, conversations, pairing, projects, workflows, workspaceTests, web];
  const queue = "apps/server/src/runtime/conversations/queue.rs";
  const run = "apps/server/src/runtime/automation/workflows/run.rs";
  assert.deepEqual(selected("libs/client/src/chat/Composer.tsx"), [web]);
  assert.deepEqual(selected("apps/server/tests/integration/conversations/queue.test.ts"), [
    conversations,
  ]);
  assert.deepEqual(selected("apps/web/tests/integration/pairing.test.ts"), [web]);
  assert.deepEqual(selected("apps/mobile/tests/integration/watch.test.ts"), [mobile]);
  assert.deepEqual(selected("apps/mobile/watch.ts"), [mobile]);
  assert.deepEqual(selected("libs/client/src/model/activity.ts"), [mobile, web]);
  assert.deepEqual(selected("libs/client/src/platform/agentRegistry.ts"), [mobile, web]);
  assert.deepEqual(selected("libs/testing/phone-host.ts"), [
    mobile,
    conversations,
    pairing,
    workspaceTests,
    web,
  ]);
  assert.deepEqual(selected("libs/testing/linked-hosts.ts"), [pairing]);
  const devices = "apps/server/src/runtime/viewers/phones/devices.rs";
  assert.deepEqual(selected(devices), [mobile, pairing, workspaceTests, web]);
  assert.deepEqual(selected(run, "apps/web/phone.ts"), [agents, workflows, workspaceTests, web]);
  assert.deepEqual(selected(queue), all);
  assert.deepEqual(selected("apps/server/src/runtime/conversations/queue/submit.rs"), all);
  assert.deepEqual(selected(run), [agents, workflows, workspaceTests]);
  assert.deepEqual(
    selected(devices, run, "apps/server/tests/integration/projects/github.test.ts"),
    [mobile, agents, pairing, projects, workflows, workspaceTests, web],
  );
  assert.deepEqual(selected(run, "apps/server/src/storage/sqlite.rs"), all);
  assert.deepEqual(selected("apps/server/src/new.rs"), all);
  assert.deepEqual(selected("libs/testing/workspace-rpc.ts"), all);
  assert.deepEqual(selected("libs/testing/peers/capabilities.ts"), all);
  assert.deepEqual(selected("libs/testing/peers/session-options.ts"), [
    agents,
    projects,
    workflows,
  ]);
  assert.deepEqual(selected("libs/testing/peers/own-suggestions.ts"), [conversations, projects]);
  assert.deepEqual(selected("libs/testing/peers/prompt.ts", devices), [
    mobile,
    conversations,
    pairing,
    workspaceTests,
    web,
  ]);
  assert.deepEqual(selected("libs/client/src/transport/transport.test.ts"), []);
});

test("only a confirmed queue on a main PR defers verification", () => {
  const env = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_BASE_REF: "main",
    QUEUE_REQUIRED: "true",
  };
  const admission = hostedPlan(env);
  assert.equal(admission.stage, "admission");
  assert.deepEqual(
    admission.groups.map((g) => g.name),
    ["verify-static"],
  );
  const staticChecks = plan(undefined, undefined).groups.find((g) => g.name === "verify-static")!;
  assert.deepEqual(admission.groups, [
    {
      ...staticChecks,
      units: "desktop:test client:test web:test mobile:test push-relay:test testing:test e2e:test",
    },
  ]);
  assert.equal(admission.licenses, true);
  assert.equal(admission.coverage, "none");
  assert.deepEqual(admission.mutations, []);
  for (const override of [
    { GITHUB_BASE_REF: "other" },
    { QUEUE_REQUIRED: "" },
    ...["push", "schedule", "workflow_dispatch", "release"].map((GITHUB_EVENT_NAME) => ({
      GITHUB_EVENT_NAME,
    })),
  ]) {
    const selected = hostedPlan({ ...env, ...override });
    const local = plan(undefined, undefined);
    assert.deepEqual(selected, {
      ...local,
      stage: "verification",
      groups: [
        { name: "verify-backend", targets: "root:backend-tests" },
        { name: "verify-backend-lint", targets: "root:backend-lint" },
        ...local.groups.slice(1),
      ],
    });
  }
});

test("merge groups run the full verification plan with seven journey shards", () => {
  const queue = hostedPlan({ GITHUB_EVENT_NAME: "merge_group", QUEUE_REQUIRED: "true" });
  const push = hostedPlan({ GITHUB_EVENT_NAME: "push" });
  const rest = push.groups.filter((g) => !g.name.startsWith("verify-e2e-"));
  assert.deepEqual(queue, {
    ...push,
    groups: [
      ...rest,
      ...Array.from({ length: 7 }, (_, i) => ({
        name: "verify-e2e-" + (i + 1),
        targets: "e2e:run -- --shard=" + (i + 1) + "/7",
      })),
    ],
  });
});
