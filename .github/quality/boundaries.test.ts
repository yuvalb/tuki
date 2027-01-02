import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { estimatedSeconds, playwrightRuns } from "../../e2e/run.ts";
import { isParentMoonSetting } from "./repository/config.ts";

const root = new URL("../../", import.meta.url);
const oxlint = fileURLToPath(new URL("bin/oxlint", import.meta.resolve("oxlint/package.json")));
const read = (file: string) => readFileSync(new URL(file, root), "utf8");
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "apps", "libs", "e2e"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter((path) => path && existsSync(new URL(path, root)));
const project = (path: string) => path.split("/").slice(0, 2).join("/");
const packages = files.filter((file) => /^(apps|libs)\/[^/]+\/moon\.yml$/.test(file)).map(project);
const apps = new Set(packages.filter((dir) => dir.startsWith("apps/")));

function resolveImport(owner: string, name: string) {
  return name.startsWith(".")
    ? posix.normalize(posix.join(posix.dirname(owner), name))
    : name.replace(/^@tuki\/([^/]+)/, (_, id: string) =>
        apps.has("apps/" + id) ? "apps/" + id : "libs/" + id,
      );
}

function checkDependency(owner: string, name: string) {
  assert.doesNotMatch(name, /^@tuki\/e2e(?:\/|$)/, owner + " imports Playwright automation");
  const target = resolveImport(owner, name);
  if (/^libs\/client\/src\/(?:model|platform)\//.test(owner)) {
    assert.doesNotMatch(name, /^react(?:-dom)?(?:\/|$)/, owner + " imports React");
    if (project(target) === "libs/client")
      assert.match(
        target,
        /^libs\/client\/src\/(?:model|platform)\//,
        owner + " imports a UI module",
      );
  }
  // Keep the pixel generator independent of UI and platform code.
  const generator = /^libs\/client\/src\/parrot\/parrot(?:Pixels)?\.ts$/;
  if (generator.test(owner)) assert.match(target, generator, owner + " imports the app");
  if (project(target) === project(owner)) return;
  assert.notEqual(project(target), "libs/testing", owner + " depends on a test helper");
  assert.ok(!target.startsWith("e2e/"), owner + " imports a Playwright fixture");
  assert.ok(!target.startsWith("apps/"), owner + " depends on another application via " + name);
  if (owner.startsWith("libs/protocol/"))
    assert.ok(!target.startsWith("libs/"), "Protocol depends on " + name);
  if (owner.startsWith("libs/client/")) {
    assert.ok(
      !isBuiltin(name) && !/^(?:electron(?:$|\/)|@(?:capacitor|capgo)\/)/.test(name),
      owner + " imports a platform API via " + name,
    );
  }
  if (project(target) === "libs/protocol")
    assert.match(name, /^@tuki\/protocol(?:\/constants)?$/, "Use a protocol export in " + owner);
  if (project(target) === "libs/client") {
    assert.ok(!owner.startsWith("apps/server/"), "Server imports the UI");
    assert.ok(!owner.startsWith("apps/website/"), "Website must build without the client");
    if (owner.endsWith("/package.json") && name === "@tuki/client") return;
    // Runs while bundling an app. It must never reach the app itself.
    if (name === "@tuki/client/build" && /\/(?:electron\.)?vite\.config\.ts$/.test(owner)) return;
    assert.match(
      name,
      /^@tuki\/client\/(?:workspace|phone|phone-link|(?:shared|core)\/[^/]+)$/,
      "Use a client export in " + owner,
    );
  }
}

const imports = /\b(?:from\s*|(?:import|require)\s*(?:\(\s*)?)["'`]([^"'`\r\n]+)["'`]/g;

test("Oxlint rejects React imports in model and platform code but allows UI imports", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "client-imports-"));
  writeFileSync(join(dir.path, ".oxlintrc.json"), read("libs/client/.oxlintrc.json"));
  for (const [folder, source] of [
    ["model", 'import /* comment */ "react"'],
    ["platform", 'export { createRoot } from "react-dom/client"'],
    ["chat", 'import "react"'],
  ] as const) {
    mkdirSync(join(dir.path, "src", folder), { recursive: true });
    writeFileSync(join(dir.path, "src", folder, "view.ts"), source);
  }
  const result = spawnSync(process.execPath, [oxlint, "--format=json", "src"], {
    cwd: dir.path,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  const { diagnostics }: { diagnostics: { code: string; filename: string }[] } = JSON.parse(
    result.stdout,
  );
  for (const diagnostic of diagnostics)
    assert.equal(diagnostic.code, "eslint(no-restricted-imports)");
  assert.deepEqual(diagnostics.map((d) => d.filename.replaceAll("\\", "/")).sort(), [
    "src/model/view.ts",
    "src/platform/view.ts",
  ]);
});

test("Playwright specs are independent entry points, never shared fixtures", () => {
  function check(file: string, source: string) {
    for (const [, name] of source.matchAll(imports))
      assert.doesNotMatch(name!, /\.spec(?:\.[cm]?[jt]s)?$/, file + " imports a spec");
  }
  assert.throws(() => check("fixture.ts", 'import "./other.spec.ts"'), /imports a spec/);
  for (const file of files)
    if (/^(?:e2e|apps\/desktop\/tests|libs\/testing)\/.+\.ts$/.test(file)) check(file, read(file));
});

test("shortcut labels come from the shared helper, so a Mac never shows Ctrl", () => {
  // Only these two list shortcuts in the helper's own form and pass them on.
  const tables = /^libs\/client\/src\/app\/(?:commands\.ts|SidePanel\.tsx)$/;
  function check(file: string, source: string) {
    let rest = source
      .replace(/\/\*[\s\S]*?\*\/|(?:^|\s)\/\/.*$/gm, "")
      .replace(/\b(?:keyLabel|menuKeys|ariaKeys)\(\s*"[^"]*"/g, "");
    if (tables.test(file)) rest = rest.replace(/"Ctrl\+[^" ]+"/g, "");
    const fixed = /navigator\.platform|\bCtrl\b|\bAlt ?[+\d]|[⌃⌥⇧⌘]|aria-keyshortcuts="|<kbd>\{/;
    assert.ok(!fixed.test(rest), file + " writes its own shortcut label");
  }
  for (const sample of [
    "<kbd>Ctrl N</kbd>",
    '<kbd>{"Ctrl+N"}</kbd>',
    '<kbd>{menuKeys("Ctrl+N")}</kbd>',
    "<small>Release Ctrl to open</small>",
    'title="Find in file (Ctrl+F)"',
    'const shortcut = "Ctrl+Shift+D";',
    'aria-keyshortcuts="Control+Shift+D"',
    '"Send them with Alt+1"',
    'navigator.platform.includes("Mac") ? "⌘" : "Control"',
  ])
    assert.throws(() => check("libs/client/src/app/Example.tsx", sample), /its own shortcut label/);
  assert.throws(() => check("libs/client/src/app/commands.ts", '"Ctrl Shift N"'));
  check("libs/client/src/app/commands.ts", 'add("Usage", icon, run, "Ctrl+U");');
  check("libs/client/src/app/Example.tsx", 'menuKeys("Ctrl+N") // It\'s ⌘N on a Mac.');
  for (const file of files)
    if (
      /^libs\/client\/src\/.*\.tsx?$/.test(file) &&
      !/\.(?:test|stories)\.tsx?$/.test(file) &&
      file !== "libs/client/src/platform/keys.ts" &&
      file !== "libs/client/src/ShortcutLabel.tsx"
    )
      check(file, read(file));
});
test("Playwright uses the platform shortcut for Select All", () => {
  const fixedModifier = /\.press\(\s*["'`](?:Control|Meta)\+a["'`]/i;
  assert.match('await page.keyboard.press("Control+a")', fixedModifier);
  assert.doesNotMatch('await page.keyboard.press("ControlOrMeta+a")', fixedModifier);
  for (const file of files)
    if (/^(?:e2e|apps\/desktop\/tests)\/.+\.spec\.ts$/.test(file))
      assert.ok(!fixedModifier.test(read(file)), file + " needs ControlOrMeta+a");
});

test("Playwright specs wait for rows instead of counting them once", () => {
  const once = /expect\(\s*await [^;]*?\.count\(\),?\s*\)\.toBeGreaterThan/;
  assert.match('expect(await page.locator("li").count()).toBeGreaterThanOrEqual(3);', once);
  assert.doesNotMatch("await expect.poll(() => rows.count()).toBeGreaterThan(3);", once);
  for (const file of files.filter((file) => file.endsWith(".spec.ts")))
    assert.doesNotMatch(read(file), once, file + " must poll until the rows arrive");
});

test("generated tests await fast-check, so a failure belongs to its test", () => {
  // These return promises even when the property itself is synchronous.
  const loose = /(?<!\b(?:await|return)\s+)\bfc\s*\.\s*(?:assert|check|sample|statistics)\s*\(/;
  for (const sample of ["fc.assert(property);", "void fc.check(property);", "() => fc.sample(url)"])
    assert.match(sample, loose);
  for (const sample of ["await fc.assert(property);", "return fc.check(property);", "fc.string()"])
    assert.doesNotMatch(sample, loose);
  const generated = files.filter(
    (file) => /\.test\.tsx?$/.test(file) && /from "fast-check"/.test(read(file)),
  );
  assert.ok(generated.length, "Expected generated tests");
  for (const file of generated) assert.ok(!loose.test(read(file)), file + " must await fast-check");
});

test("Playwright shard estimates name existing specs", () => {
  for (const path of Object.keys(estimatedSeconds))
    assert.ok(files.includes(path + ".spec.ts"), "Remove stale timing for " + path);
});

test("Playwright specs that depend on timing or host load run without a second worker", () => {
  // Frame and latency budgets, limits below two seconds and jobs that wait for a quiet host.
  const measures =
    /\bperformance\.(?:now|mark|measure)\b|\brequestAnimationFrame\b|\btimeout: ?(?:\d{1,3}|1_?\d{3})\b|resource: "performance"/;
  for (const code of ["{ timeout: 700 }", "{ timeout: 1_500 }", "performance.now()"])
    assert.match(code, measures);
  for (const code of ["{ timeout: 2000 }", "{ timeout: 15000 }", "{ timeout: 10_000 }"])
    assert.doesNotMatch(code, measures);
  const timed = new RegExp(playwrightRuns([], 6, false)[0]!.at(-1)!);
  const specs = files.filter((file) => /^(?:e2e|apps\/desktop\/tests)\/.+\.spec\.ts$/.test(file));
  assert.deepEqual(
    specs.filter((file) => timed.test(file)),
    specs.filter((file) => measures.test(read(file))),
    "Update the timed filter in e2e/run.ts",
  );
});

// Integration tests and server peers may start another app but never import its source.
function checkApplication(file: string, source: string) {
  for (const [, name] of source.matchAll(imports)) {
    const target = resolveImport(file, name!);
    assert.ok(
      !target.startsWith("apps/") || project(target) === project(file),
      file + " depends on another application via " + name,
    );
  }
}

// Shells, plus features of this device or of the server this client signed in to.
const localHostOwners = new Set([
  "host/host.ts",
  "main.tsx",
  "workspaceClient.ts",
  "phone/phone.ts",
  "transport/transport.ts",
  "WebLink.tsx",
  "browser/BrowserPanel.tsx",
  "browser/client.ts",
  "chat/DictationButton.tsx",
  "preferences/DictationSettings.tsx",
  "preferences/store.ts",
]);

function checkSource(file: string, source: string) {
  if (file.startsWith("libs/client/src/automation/workflows/"))
    assert.doesNotMatch(
      source,
      /from ["'][^"']*schedules\/Schedules["']/,
      "Use shared timing controls",
    );
  if (file.startsWith("libs/client/src/")) {
    // Both would silently act on this computer when the thread belongs to another host.
    assert.doesNotMatch(
      source,
      /\buse(?:Chats|Preferences|Agents|ModelPreviews)\s*\.\s*\w/,
      "Read a store through its host in " + file,
    );
    if (!/\/(?:host\/host|phone\/phone)\.ts$/.test(file))
      assert.doesNotMatch(source, /\bwindow\.tuki\b/, "Use the host's platform in " + file);
    if (!localHostOwners.has(file.slice("libs/client/src/".length)))
      assert.doesNotMatch(source, /\blocalHost\b/, "Use the surrounding host in " + file);
    if (!/\/(?:main\.tsx|phone\/phone\.ts|workspaceClient\.ts)$/.test(file))
      assert.doesNotMatch(
        source,
        /\bimport\s*\{[^}]*\breport\b[^}]*\}\s*from\s*["'][^"']*\/host\/host(?:\.ts)?["']/,
        "Report errors to the initiating host in " + file,
      );
  }
  if (file.startsWith("libs/client/src/transport/"))
    assert.doesNotMatch(source, /\bnative\.install\(/, "Install providers in agents/installation");
  if (file.startsWith("apps/server/src/runtime/")) {
    assert.doesNotMatch(
      source,
      /^use (?:super|crate::runtime)::\*;/m,
      "Name runtime dependencies explicitly",
    );
    assert.doesNotMatch(
      source,
      /\.receive\([^;]*json!\(event\)/,
      "Route agent events as ServerMessage",
    );
    assert.doesNotMatch(
      source,
      /(?:ServerMessage|Event)::\w+\s*\{[^}]*\}\s*=\s*serde_json::from_value/,
      "Match the original event",
    );
  }
  if (file.startsWith("apps/server/src/runtime/agents/")) {
    assert.doesNotMatch(source, /\bviewers::thread_commands\b/, "Share actions on Thread");
  }
  if (file.endsWith("/viewers/thread_commands.rs")) {
    assert.doesNotMatch(
      source,
      /\bt\.(?:outbox_mut\(\)|chat\.permissions|chat\.pending_session_changes\.insert|chat\.paused\s*=)/,
      "Dispatch conversation edits to Thread",
    );
  }
  if (file.startsWith("apps/server/src/storage/")) {
    assert.doesNotMatch(
      source,
      /\bcrate::(?:runtime|viewers|backups)\b|\b(?:println!|std::env::args)\(/,
      "Storage must not dispatch viewer or backup commands",
    );
  }
  if (file.endsWith("/viewers/commands.rs")) {
    assert.doesNotMatch(
      source,
      /\.(?:used_as_blocker|edit_work|compose_thread|reopen_project|board_readers)\(/,
      "Keep task, conversation and project decisions in their runtime modules",
    );
  }
  if (file.startsWith("libs/protocol/src/")) {
    assert.doesNotMatch(
      source,
      /#\[ts\([^\]]*\bexport\b/,
      "Keep protocol generation in bindings.rs so only one writer publishes the module",
    );
  }
  if (
    file === "libs/protocol/src/workspace.rs" ||
    file.startsWith("libs/protocol/src/workspace/")
  ) {
    assert.doesNotMatch(
      source,
      /\b(?:query|action|command):\s*(?:serde_json::)?Value\b/,
      "Generate typed payloads for workspace commands",
    );
  }
  for (const [, specifier] of source.matchAll(imports)) checkDependency(file, specifier!);
  if (file.endsWith(".rs")) {
    for (const [, path] of source.matchAll(
      /(?:include(?:_str|_bytes)?!\s*\(|#\[\s*path\s*=)\s*(?:r#*)?"([^"]+)"/g,
    ))
      checkDependency(file, "./" + path!.replaceAll("\\", "/"));
  }
  if (file.startsWith("apps/server/src/runtime/") || file.startsWith("libs/protocol/src/")) {
    // The live thread summaries and the selected conversation cover every display.
    for (const [, name] of source.matchAll(
      /(?:(?:^|[{,])\s*(?:pub\s+)?|\b(?:enum|struct|fn|mod)\s+|::)(\w+)(?=\s*[{(,;:])/gm,
    ))
      assert.doesNotMatch(
        name!,
        /companion|widget|(?:watch|wear)_?os|watch_?(?:send|stop)|(?:for|from)_?watch/i,
        file + " defines a device-specific operation or view: " + name,
      );
    assert.doesNotMatch(
      source,
      /\b(?:PreviewThreads|preview_threads)\b/,
      file + " duplicates live thread summaries",
    );
  }
  if (file.startsWith("apps/server/")) {
    assert.doesNotMatch(
      source,
      /(?:--web\b|TUKI_WEB_DIST|(?:apps|\.\.)\/web\/|web_(?:routes|dist|root)\b|index\.html|manifest\.webmanifest|\bServe(?:Dir|File)\b)/,
      file + " owns browser assets",
    );
  }
  if (file.startsWith("libs/client/")) {
    assert.doesNotMatch(
      source,
      /(?:window\.tuki\??\.phone\b|\b(?:ELECTRON_RUN_AS_NODE|TUKI_SERVER_BIN)\b|importDesktop\()/,
      file + " contains shell policy",
    );
  }
}

test("applications consume libraries through their public entry points and own their runtimes", () => {
  const sources = files.filter(
    (f) =>
      /^(?:apps\/(?:cli\/src|desktop\/src|docs|website|web|mobile|push-relay|server\/src)|libs\/(?:client\/src|packaging|testing|protocol\/src))\/.+\.(?:[mc][jt]s|[jt]sx?|rs|astro)$/.test(
        f,
      ) && !/\.(?:test|stories)\.[jt]sx?$|\/tests(?:\/|\.rs$)/.test(f),
  );
  for (const dir of packages)
    assert.ok(
      sources.some((f) => project(f) === dir),
      "Must check " + dir,
    );
  for (const f of [...sources, "apps/server/build.rs"]) checkSource(f, read(f));
  const tests = files.filter((f) =>
    /^apps\/(?:server\/tests|[^/]+\/tests\/integration)\/.+\.ts$/.test(f),
  );
  assert.ok(tests.some((path) => path.includes("/tests/integration/")));
  assert.ok(
    tests.some((path) => path.startsWith("apps/server/tests/") && !path.includes("/integration/")),
  );
  for (const f of tests) checkApplication(f, read(f));
  for (const f of files.filter((f) => /^(apps|libs)\/[^/]+\/package\.json$/.test(f))) {
    const pkg = JSON.parse(read(f));
    for (const dep of Object.keys({
      ...pkg.dependencies,
      ...pkg.devDependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    }))
      if (
        dep !== "@tuki/testing" ||
        pkg.dependencies?.[dep] ||
        pkg.optionalDependencies?.[dep] ||
        pkg.peerDependencies?.[dep]
      )
        checkDependency(f, dep);
  }
});

type MoonTask = {
  command: string;
  args: string[];
  inputGlobs: Record<string, unknown>;
  inputs: (string | { file?: string })[];
  options: { cache: boolean; runInCI: boolean; shell: boolean };
  deps?: { target: string }[];
};

type MoonProject = {
  id: string;
  source: string;
  layer: string;
  dependencies?: { id: string; source: string; scope: string }[];
  tasks?: Record<string, MoonTask>;
};

function moonProjects(cwd: string | URL): MoonProject[] {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !isParentMoonSetting(key)),
  );
  return JSON.parse(
    execFileSync("moon", ["query", "projects"], {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
      maxBuffer: 16 * 1024 * 1024,
    }),
  ).projects;
}

test("every client may download exactly the public files the model picker reads", () => {
  const url = /^ +(?:url|table): "(https:[^"]+)"/m;
  const expected = ["modelReleases", "codingScores"].map((name) => {
    const found = url.exec(read("libs/client/src/chat/" + name + ".ts"))?.[1];
    assert.ok(found, "Expected a literal address in " + name);
    return found;
  });
  for (const page of [
    "apps/desktop/src/renderer/index.html",
    "apps/web/index.html",
    "apps/mobile/index.html",
  ]) {
    const allowed = /connect-src ([^;"]+)/.exec(read(page))?.[1]?.split(" ") ?? [];
    // A blocked download looks like being offline, so the scores would quietly stop updating.
    assert.deepEqual(
      allowed.filter((source) => source.startsWith("https:")),
      expected,
      page,
    );
  }
});

test("Moon classifies every project by its role", () => {
  const expected = new Map([
    [".", "tool"],
    ["e2e", "automation"],
  ]);
  for (const dir of packages) expected.set(dir, apps.has(dir) ? "application" : "library");
  const projects = moonProjects(root);
  assert.deepEqual(new Map(projects.map(({ source, layer }) => [source, layer])), expected);
  checkPrerequisites(projects);
  checkLocalCommands(projects);
  for (const { id, tasks } of projects) {
    for (const [name, task] of Object.entries(tasks ?? {})) {
      for (const { target } of task.deps ?? []) {
        if (/^(cli|desktop):(?:package|test-package|ffmpeg-source)$/.test(target)) {
          assert.equal(name, "test-package", id + ":" + name + " would build release packages");
          assert.equal(target, id + ":package");
        }
      }
    }
  }
});

function checkLocalCommands(projects: MoonProject[]) {
  const lint = projects.find((p) => p.id === "client")!.tasks!.lint!;
  assert.ok(
    lint.inputs.some((input) => typeof input === "object" && input.file === ".oxlintrc.json"),
  );
  const server = projects.find((p) => p.id === "server")!.tasks!;
  const scripts = files.filter((path) => path.startsWith("apps/server/") && path.endsWith(".ts"));
  assert.ok(scripts.includes("apps/server/src/browser/page.ts"));
  const args = server["lint-ts"]!.args;
  assert.deepEqual(args.slice(0, 3), ["--workspace-root", "exec", "oxlint"]);
  const linted = execFileSync(process.execPath, [oxlint, "--debug=files", ...args.slice(3)], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .replaceAll("\\", "/")
    .split(/\r?\n/);
  assert.deepEqual(linted.filter((path) => path.endsWith(".ts")).sort(), scripts.sort());
  for (const name of ["format-ts", "format-ts-fix", "lint-ts"]) {
    const task = server[name]!;
    if (name !== "lint-ts") assert.equal(task.options.shell, false, name);
    for (const path of scripts) {
      if (name !== "lint-ts")
        assert.ok(posix.matchesGlob(path, task.args.at(-1)!), name + " skips " + path);
      assert.ok(
        Object.keys(task.inputGlobs).some((glob) => posix.matchesGlob(path, glob)),
        name + " misses changes to " + path,
      );
    }
  }
  const local = (project: string, name: string) => {
    const task = projects.find((p) => p.id === project)?.tasks?.[name];
    assert.ok(task, project + ":" + name);
    assert.equal(task.options.cache, false, name);
    assert.equal(task.options.runInCI, false, name);
    return task;
  };
  for (const { id, tasks } of projects) {
    assert.ok(tasks, id);
    for (const name of ["format", "format-ts"]) {
      const check: MoonTask | undefined = tasks[name];
      if (!check) continue;
      const fix = local(id, name + "-fix");
      const command: string =
        id === "desktop"
          ? (JSON.parse(read("apps/desktop/package.json")).scripts.format as string)
          : [check.command, ...check.args].join(" ");
      assert.equal(
        [fix.command, ...fix.args].join(" "),
        command.replace(" --check", check.command === "cargo" ? "" : " --write"),
        id,
      );
      if (name === "format-ts")
        assert.deepEqual(
          tasks["format-fix"]!.deps?.map((d) => d.target),
          [id + ":format-ts-fix"],
        );
    }
  }
  for (const [task, file] of [
    ["test-boundaries", "boundaries.test.ts"],
    ["test-privacy", "public-tree.test.ts"],
  ] as const)
    assert.deepEqual(local("root", task).args, ["--test", ".github/quality/" + file]);
  assert.deepEqual(local("root", "capture-apex").args, [
    ".agents/skills/tuki-docs/scripts/capture-apex.ts",
  ]);
  const capture = local("root", "capture-workspace");
  for (const path of [
    "apps/docs/package.json",
    "apps/docs/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  ])
    assert.ok(
      capture.inputs.some((input) => typeof input === "object" && input.file === path),
      path,
    );
  assert.deepEqual(local("root", "plan").args, [".github/quality/check.ts", "plan"]);
  for (const [name, source] of [
    ["capture-docs", "--stories"],
    ["capture-website", "--website"],
  ] as const)
    assert.deepEqual(local("root", name).args, [
      ".agents/skills/tuki-docs/scripts/capture.ts",
      source,
    ]);
  for (const [owner, name, deps] of [
    ["root", "capture-docs", ["client:build-storybook"]],
    ["root", "capture-apex", []],
    ["root", "capture-website", ["website:build"]],
    ["root", "capture-workspace", ["desktop:build", "web:build", "server:build"]],
    ["website", "preview-check", ["website:build"]],
    ["docs", "preview-check", ["docs:build"]],
  ] as const)
    assert.deepEqual(local(owner, name).deps?.map((d) => d.target) ?? [], deps);
}

// Moon checks layer relationships in the same stack. Cross-stack dependencies
// and task prerequisites still need Tuki's independent build rules.
const integratedTasks = new Set([
  "cli:package",
  "cli:test-package",
  "cli:start",
  "cli:test-startup",
  "desktop:dev",
  "desktop:package",
  "desktop:test-package",
  "desktop:start",
  "desktop:test-startup",
  "desktop:test-providers",
  "mobile:integration",
  "web:start",
  "web:integration",
  "web:test-startup",
]);
function checkPrerequisites(projects: MoonProject[]) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  for (const { id: owner, layer, dependencies, tasks } of projects) {
    if (owner === "root" || owner === "e2e") continue;
    const backend = owner === "server" || owner === "protocol";
    function check(id: string) {
      const target = byId.get(id);
      assert.ok(target, "Unknown project " + id);
      assert.ok(
        target.layer !== "application" &&
          target.layer !== "automation" &&
          !(backend && id === "client"),
        owner + " depends on " + id,
      );
    }
    // Task edges are checked from each entry point so startup can combine builds.
    for (const dep of dependencies ?? [])
      if (dep.source !== "implicit" || dep.scope !== "build") check(dep.id);
    const seen = new Set<string>();
    function visit(target: string) {
      if (seen.has(target)) return;
      seen.add(target);
      const [id, name] = target.split(":");
      assert.ok(id && name, "Expected a resolved task in " + target);
      if (id !== owner) check(id);
      const task = byId.get(id)?.tasks?.[name];
      assert.ok(task, "Unknown prerequisite " + target);
      for (const dep of task.deps ?? []) visit(dep.target);
    }
    for (const task of Object.keys(tasks ?? {})) {
      if (!backend && layer === "application" && integratedTasks.has(owner + ":" + task)) continue;
      visit(owner + ":" + task);
    }
  }
}

test("Moon rejects same-stack app dependencies and Tuki catches cross-stack and task edges", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "tuki-boundaries-"));
  const write = (file: string, text: string) => writeFileSync(join(dir.path, file), text);
  execFileSync("git", ["init", "-q"], { cwd: dir.path });
  for (const folder of [".moon", "apps/web", "apps/server", "libs/client", "e2e"])
    mkdirSync(join(dir.path, folder), { recursive: true });
  write(".moon/workspace.yml", read(".moon/workspace.yml"));
  write("moon.yml", "layer: tool");
  write("e2e/moon.yml", "layer: automation");
  write("libs/client/moon.yml", "layer: library");
  const server = "layer: application\nstack: backend\ntasks:\n  build:\n    command: echo server\n";
  write("apps/server/moon.yml", server);
  write("apps/web/moon.yml", "layer: application\nstack: backend\ndependsOn: [server]");
  assert.throws(() => moonProjects(dir.path), /invalid_layer_relationship/);
  const web = "layer: application\nstack: frontend\n";
  write("apps/web/moon.yml", web + "dependsOn: [server]");
  assert.throws(() => checkPrerequisites(moonProjects(dir.path)), /web depends on server/);
  for (const task of ["lint", "format", "new-check"]) {
    write(
      "apps/web/moon.yml",
      web + "tasks:\n  " + task + ":\n    command: echo check\n    deps: [server:build]",
    );
    assert.throws(() => checkPrerequisites(moonProjects(dir.path)), /web depends on server/);
  }
  const tasks = "tasks:\n  integration:\n    command: echo integration\n    deps: [server:build]\n";
  write(
    "apps/web/moon.yml",
    web + tasks + "  build:\n    command: echo web\n    deps: ['~:integration']",
  );
  assert.throws(() => checkPrerequisites(moonProjects(dir.path)), /web depends on server/);
  write("apps/web/moon.yml", web + tasks);
  checkPrerequisites(moonProjects(dir.path));
  write("apps/server/moon.yml", server + "dependsOn: [client]");
  assert.throws(() => checkPrerequisites(moonProjects(dir.path)), /server depends on client/);
});

test("Rust packages and contributor guidance preserve application boundaries", () => {
  for (const f of ["libs/protocol/Cargo.toml", "apps/server/Cargo.toml", "apps/cli/Cargo.toml"])
    assert.doesNotMatch(
      read(f),
      /(?:path\s*=\s*"[^"]*(?:apps\/|\.\.\/(?:web|mobile|desktop|client|cli|server))|tuki-(?:desktop|web|mobile|client|cli|server)\s*[.=])/,
      f,
    );
  for (const f of [
    "AGENTS.md",
    ".agents/skills/tuki-moon/SKILL.md",
    ".agents/skills/tuki-client/SKILL.md",
  ])
    assert.ok(
      read(f).includes(".github/quality/boundaries.test.ts"),
      f + " must name the boundary check",
    );
});

test("thread operations stay independent of the display that requested them", () => {
  const protocol = "libs/protocol/src/workspace.rs";
  const server = "apps/server/src/runtime/viewers/thread_commands.rs";
  // A moved folder must not take these files out of the check.
  for (const file of [protocol, server]) assert.ok(files.includes(file), file);
  for (const [file, code] of [
    [protocol, "enum WorkspaceCommand { CompanionSend { thread_id: String, text: String } }"],
    [protocol, "pub struct WidgetSnapshot { pub count: usize }"],
    [server, "Cmd::WatchStop { thread_id } => thread.stop()?,"],
    [server, "fn companion_snapshot(&self) {}"],
    [server, "struct Viewer { companion: Option<Review> }"],
  ] as const)
    assert.throws(() => checkSource(file, code), /device-specific/, code);
  assert.throws(
    () => checkSource(protocol, "enum WorkspaceCommand { PreviewThreads { limit: u16 } }"),
    /duplicates live thread summaries/,
  );
  checkSource(server, "Cmd::Phones { action } => self.phones(action),");
  checkSource("apps/mobile/watch.ts", "export function watchStop() {}");
});

test("the boundary check rejects platform code, private imports and client-aware server code", () => {
  const failures = [
    ["libs/client/src/model/state.ts", 'import { useChats } from "../chat/store"'],
    ["libs/client/src/platform/view.ts", 'import type { ReactNode } from "react"'],
    ["libs/client/src/model/view.ts", 'const ui = require("react")'],
    ["libs/client/src/platform/view.ts", "void import(`react-dom/client`)"],
    ["libs/protocol/src/example.ts", 'import "@tuki/client/workspace"'],
    ["apps/server/src/example.ts", 'import "@tuki/client/workspace"'],
    ["libs/client/src/example.ts", 'import { spawn } from "node:child_process"'],
    ["libs/client/src/example.ts", 'void import("@capacitor/app")'],
    ["apps/web/main.tsx", 'import { whiteboardAssets } from "@tuki/client/build"'],
    ["libs/client/src/example.ts", 'export * from "../../../apps/desktop/src/main/server"'],
    ["apps/mobile/main.ts", 'import { report } from "@tuki/client/src/chat/store"'],
    ["apps/mobile/main.ts", 'export { mount } from "../../libs/client/src/main"'],
    ["apps/desktop/src/main.ts", "void import(`@tuki/mobile/pairing`)"],
    ["apps/push-relay/relay.ts", 'import "../server/src/browser/helper.ts"'],
    ["apps/web/main.tsx", 'import "@tuki/testing/paths"'],
    ["libs/client/src/main.ts", 'import "../../testing/paths.ts"'],
    ["apps/web/main.tsx", 'import "../../e2e/fixtures/desktop.ts"'],
    ["apps/web/main.tsx", 'import "@tuki/e2e/fixtures/desktop"'],
    ["apps/docs/src/components/Example.astro", 'import "../../../website/src/layouts/Base.astro"'],
    ["apps/website/src/pages/index.astro", 'import { parrot } from "@tuki/client/parrot"'],
    ["apps/website/src/pages/index.astro", 'import "../../../../libs/client/src/main"'],
    ["apps/mobile/main.ts", 'import { parrot } from "@tuki/client/parrot"'],
    ["libs/client/src/parrot/parrot.ts", 'import { useChats } from "../chat/store"'],
    ["libs/client/src/parrot/parrot.ts", 'import { ParrotScene } from "./ParrotScene.tsx"'],
    ["libs/client/src/parrot/parrot.ts", 'import { grass } from "./grass.ts"'],
    ["libs/client/src/parrot/parrotPixels.ts", 'import { useMemo } from "react"'],
    ["libs/testing/example.ts", 'import "../../apps/web/host.ts"'],
    ["libs/packaging/index.ts", 'import "../../apps/desktop/packaging/build.ts"'],
    ["libs/client/src/example.ts", 'export * from "../../protocol/bindings/constants"'],
    ["apps/web/main.tsx", 'const app = require("../mobile/main")'],
    ["apps/server/src/main.rs", 'let root = "../web/dist";'],
    ["libs/protocol/src/example.rs", 'include_str!("../../../apps/web/package.json")'],
    ["apps/server/src/example.rs", 'include_bytes!("../../../libs/client/src/main.ts")'],
    ["libs/protocol/src/example.rs", '#[path = "../../../apps/server/src/lib.rs"]'],
    ["apps/cli/src/main.rs", 'include_str!("../../web/host.ts");'],
    ["apps/server/src/runtime/viewers/commands.rs", "use super::*;"],
    [
      "apps/server/src/runtime/agents/agent_tools/threads.rs",
      "viewers::thread_commands::answer(t);",
    ],
    ["apps/server/src/runtime/viewers/thread_commands.rs", "t.chat.paused = false;"],
    [
      "apps/server/src/runtime/conversations/lifecycle.rs",
      "hub.receive(&id, generation, json!(event)).await?;",
    ],
    [
      "apps/server/src/runtime/conversations/events.rs",
      "let ServerMessage::Suggestions { .. } = serde_json::from_value(m)?;",
    ],
    ["apps/server/src/storage/sqlite/backup.rs", "use crate::runtime::preferences;"],
    ["apps/server/src/storage/sqlite/backup.rs", 'println!("done");'],
    [
      "libs/client/src/automation/workflows/editor.ts",
      'import { TimingFields } from "../schedules/Schedules"',
    ],
    ["libs/client/src/transport/socket.ts", "await native.install(agent)"],
    ["libs/client/src/chat/Composer.tsx", "const { threads } = useChats.getState();"],
    ["libs/client/src/transport/transport.ts", "usePreferences.setState(preferences)"],
    ["libs/client/src/workspace/DiffReview.tsx", "const all = usePreferences\n  .getState();"],
    ["libs/client/src/chat/Composer.tsx", "void chatActions(localHost).stop(id)"],
    ["libs/client/src/app/SidePanel.tsx", 'import { report } from "../host/host"'],
    ["libs/client/src/chat/Composer.tsx", "void window.tuki.remote.request(command)"],
    ["libs/protocol/src/workspace.rs", "Terminal { command: Value }"],
    ["libs/protocol/src/lib.rs", '#[ts(export, export_to = "protocol.ts")]'],
    ["libs/protocol/src/workspace/thread.rs", "Thread { action: serde_json::Value }"],
    ["apps/server/src/runtime/viewers/commands.rs", "if data.used_as_blocker(task_id) {}"],
    ["apps/server/build.rs", 'let page = include_str!("index.html");'],
    ["apps/server/src/main.rs", "router.fallback_service(ServeDir::new(path));"],
  ] as const;
  for (const [file, code] of failures)
    assert.throws(() => checkSource(file, code), assert.AssertionError);
  assert.throws(
    () => checkApplication("apps/server/tests/peer.ts", 'import "../../web/host.ts"'),
    /another application/,
  );
  assert.throws(
    () =>
      checkApplication(
        "apps/server/tests/integration/pairing/example.test.ts",
        'import { watchSession } from "../../../../mobile/watch.ts"',
      ),
    /another application/,
  );
  checkSource("apps/web/main.tsx", 'import { platform } from "@tuki/client/workspace"');
  checkSource("apps/web/vite.config.ts", 'import { whiteboardAssets } from "@tuki/client/build"');
  checkSource("libs/client/src/chat/Composer.tsx", "host.platform.remote.request(command)");
  checkDependency("apps/mobile/package.json", "@tuki/client");
  assert.throws(
    () => checkDependency("apps/mobile/package.json", "@tuki/web"),
    assert.AssertionError,
  );
  assert.throws(
    () => checkDependency("apps/server/package.json", "@tuki/client"),
    assert.AssertionError,
  );
});
