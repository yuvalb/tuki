# Tuki tests

This workspace runs cross-client journeys and owns Playwright setup. Its Moon layer is `automation` because it drives the applications under test. A phone can send a prompt, a web viewer can see the approval and the same response can reach the desktop. Keep those steps in [one scenario](pairing/phone.spec.ts).

## Keep automation in the background

Use [desktopOptions](fixtures/scripted-workspace.ts) for isolated Electron launches, including restarts and screenshots. Pass an absolute disposable profile and workspace. Standalone runners must set `TUKI_BACKGROUND_WINDOW=1` after merging the environment and pass the same profile to `--user-data-dir`. Keep Chromium headless and set `windowsHide: true` for helper processes. Leave interactive launches and project scripts alone.

An off-screen window can still take focus. In the [workflow alert test](conversations/home.spec.ts), clicking a simulated notification used to show and focus the real window. Target controls with Playwright and check the result inside the page. Supply dialog replies before triggering actions. Capture the page directly. Never bring a test window to the front.

Hidden pages can stop painting even with background throttling disabled. A full-page screenshot can still succeed while hover and element captures stall. Keep frame subscriptions active for the workspace and embedded tabs. Check [a clipped capture after reload](../apps/desktop/tests/startup/renderer.spec.ts) and [a browser attachment](../apps/desktop/tests/browser/navigation.spec.ts).

For a new launch path, check for native show and focus events from creation through teardown, including recovery and secondary windows. Run tests that need real desktop activation or installer registration in an isolated session or VM.

## Choose the owner

| Behavior | Location | Run from the repository root |
| --- | --- | --- |
| Shared client logic and controlled sockets | [Client](../libs/client/src/transport/transport.test.ts) | `moon run client:test` |
| Electron shell modules | [Desktop](../apps/desktop/src) | `moon run desktop:test` |
| CLI startup, profile ownership and pairing | [CLI](../apps/cli/tests) | `moon run cli:test-startup` |
| Desktop startup and backup | [Desktop](../apps/desktop/tests) | `moon run desktop:test-startup` |
| Local and paired HTTP listeners | [Web](../apps/web/host.test.ts) | `moon run web:test` |
| Standalone web startup and shutdown | [Web](../apps/web/tests) | `moon run web:test-startup` |
| Mobile shell, watch relay and platform configuration | [Mobile](../apps/mobile) | `moon run mobile:test` |
| Phone notification delivery and standalone installation | [Push relay](../apps/push-relay) | `moon run push-relay:test push-relay:test-deployment` |
| Server and protocol internals | [Server](../apps/server/README.md) and [protocol](../libs/protocol/README.md) | `moon run server:test protocol:test` |
| Real WebSocket viewers and scripted ACP agents | [Server](../apps/server/tests/integration) | `moon run server:integration` |
| Pairing through the web host | [Web](../apps/web/tests/integration/pairing.test.ts) | `moon run web:integration` |
| Watch relay with a real host | [Mobile](../apps/mobile/tests/integration/watch.test.ts) | `moon run mobile:integration` |
| Test launch settings | [Fixtures](fixtures/launch-settings.test.ts) | `moon run testing:test e2e:test` |
| Shared user journeys and Electron-only specs | [Playwright](playwright.config.ts) | `moon run e2e:run` |
| Contributor rules and CI selection | [Quality](../.github/quality) | `moon run root:test-repository root:test-quality` |
| Mutation artifact reuse | [Quality](../.github/quality) | `moon run root:test-mutation-cache` |

Place `*.test.ts` beside the module it exercises. Keep package-wide startup and platform checks in the owning package's `tests/` directory. Group integration tests by owner and server area. Group cross-client journeys by feature in `e2e/<area>/`. Use `apps/desktop/tests/<area>/` for Electron-only specs.

Use `moon run e2e:format-fix` to format the shared specs and fixtures.

## Run one area

- Run all conversation journeys across both Playwright projects with `moon run e2e:run -- conversations`. Add `--project=desktop` to restrict the run to Electron-only specs.
- Run one file with `moon run e2e:run -- phone.spec.ts` or reproduce a CI shard with `moon run e2e:run -- --shard=1/7` for merge groups or `moon run e2e:run -- --shard=1/5` for other events. With fewer than six local CPUs the same files run on one worker.
- Scope account controls to the agent region. Both Claude Code and Codex can have a **Manage Default** button, so a page-wide lookup fails. The [account journey](agents/accounts.spec.ts) renames one default account and checks that the other keeps its name.
- Find controlled textareas by role and accessible name. Exact label text can stop matching once the textarea contains a value. In the [steering journey](conversations/steering.spec.ts), check the composer and the paused queue separately after a refusal. The direction should have only one owner.
- When a [phone journey](pairing/phone.spec.ts) fails on your computer, open its trace from `test-results/` with `pnpm exec playwright show-trace <trace.zip>`. The failure report only describes the desktop page. The trace also shows what the phone displayed at each step. A failed GitHub run keeps the same files in the `verify-e2e-<shard>-failures` artifact.
- GitHub’s runners get longer waits because they can stall just after they start. See `timeout` in [the configuration](playwright.config.ts). Keep a journey’s own limit above it with `test.slow()`.
- Run `moon run server:integration-pairing` to build the Rust binary and exercise phone permissions. Substitute `agents`, `conversations`, `projects`, `workflows` or `workspace` for `pairing` to run another area. Add `web:integration` when the change also affects the web host and `mobile:integration` when it affects the watch relay.

A full run or a shard of `moon run e2e:run` uses two workers and then runs the timing-sensitive specs alone. This needs four available CPUs on a GitHub runner, which gets longer waits, or six on your computer. Both groups must pass. A subsequent `--last-failed` sees failures from either group. A custom `PLAYWRIGHT_LAST_RUN_OUTPUT_FILE` keeps the single invocation. A spec that measures frames or latency, allows less than two seconds for a result or waits for a quiet host can fail beside another worker. Prefer the default wait. Add these specs to the [shared filter](run.ts), including ones that use `requestAnimationFrame` only to wait for a refresh. The [quote selection test](conversations/quote-selection.spec.ts) missed the filter when it added that wait. Run the [boundary tests](../.github/quality/boundaries.test.ts) after the last spec edit. Compare the combined test names of both groups in every shard against the unfiltered list. Other arguments, such as a file name, keep the original Playwright selection.

Playwright distributes whole files between CI shards with the current configuration. Keep related journeys together and split unrelated features into separate files. For five or seven shards, [the runner](run.ts) distributes regular and timed files separately by estimated seconds, longest first. All runners select the same files for a given shard even if CPU counts differ. New files get a default weight. Refresh the longest weights from successful hosted runs by summing the test durations per file. Check both shard counts against the complete list for both projects together and each project alone. Before increasing worker counts, repeat each shard several times on hosted runners and compare elapsed time and failures. One green run cannot show a rare failure.

## Share fixtures

- Run the [watch relay tests](../apps/mobile/tests/integration/watch.test.ts) with a paired phone and a second desktop viewer. Check the answer on the watch, the entries on the desktop, the untouched draft and the selected option at the adapter.
- Use the [desktop fixture](fixtures/desktop.ts) for a fresh Electron profile and Git workspace. Set `test.use({ registryAgent: true })` for a seeded registry. Keep setup independent of the test title.
- After launching Tuki directly, use [workspaceWindow](fixtures/desktop-window.ts). Restoring conversations can open and close a progress window first. On Windows the workspace itself starts on a temporary page. The [startup test](../apps/desktop/tests/startup/window.spec.ts) checks the renderer before any chat controls appear and fails if it never opens.
- For paired workspace tests, give the profile and project separate folders. Use the [paired listener](fixtures/phone-browser.ts) and a real browser cookie. Verify the [device grant and rejected commands](../apps/server/tests/integration/pairing/phones-workspace.test.ts) separately from [the visible controls](pairing/workspace.spec.ts).
- On a phone, revocation can show the pairing screen while Disconnect is still waiting for its response. The [sketch test](conversations/whiteboard.spec.ts) once read storage during the ensuing reload. Start waiting for `domcontentloaded` before clicking Disconnect, then check the pairing screen and storage in the new page.
- Use the [workspace fixture](fixtures/scripted-workspace.ts) for an isolated Electron host and a second local renderer. Build the [test entry](renderer/main.ts) with `moon run e2e:build-renderer`. Only Playwright provides this document at the disposable API origin. It exercises shared actions like changing Lab settings that a paired browser cannot perform. For browser authorization use `openBrowserViewer` or the pairing page on the actual web host. Call `useServer()` in Node suites that need the [workspace RPC server](../libs/testing/server.ts). Pass a [shared peer](../libs/testing/peers) name to `workspace.open`. For a script used only by Playwright, pass its absolute path from [fixtures](fixtures) as in the [account journey](agents/account.spec.ts). Keep Rust-only scripts in [server tests](../apps/server/tests).
- Import `test` from the [phone fixture](fixtures/phone-browser.ts) and call `await pairPhone(phone)` after installing any network routes. The fixture closes the HTTPS proxy even if setup after pairing fails. Use `isolatedPhone` for a separate touch browser or `context.newPage()` to share cookies and context settings. Keep manual host cleanup for [desktop shutdown tests](pairing/phone-background.spec.ts) that own the Electron process.
- With `localViewer: false`, `pairPhone(phone)` pairs only `phone`. The [side chat test](pairing/phone.spec.ts) timed out typing into a blank second page. Pair that page with `openBrowserViewer` before typing and check that the phone reopens the side draft. Add projects from desktop.
- For the local renderer, use `route.fallback()` after delaying a chunk. Sending it straight to the API skipped the fixture that serves [the terminal panel](conversations/side-tabs.spec.ts).
- A focused tab can show a tooltip before Escape reaches the panel. In [Thread details](conversations/side-tabs.spec.ts), wait for the tooltip, dismiss it and verify the tab keeps focus. Then press Escape to close the panel and check focus returns to its opener.
- A forced reload can discard a pending edit. The [side chat test](conversations/tool-panels.spec.ts) waits for the unsaved draft warning to clear before reloading, then checks both drafts separately.
- When polling a scripted agent’s newline-delimited log, wait for the newline before parsing a new record. The [quota retry test](conversations/delivery.spec.ts) once read an empty file between creation and the first append. It checks that empty state before selecting a model, then verifies the exact request while the reply is held.
- A command can be acknowledged before its update reaches the viewer. The [sidebar budget test](conversations/transcript.spec.ts) once counted 299 of 302 rows right after the last import. Wait with `expect.poll` or `toHaveCount`. The [boundary tests](../.github/quality/boundaries.test.ts) reject an inline `expect(await rows.count())` with a minimum.
- Checking that nothing changed right after an action can pass before the action finishes. The [file reference test](conversations/references.spec.ts) once expected Enter to keep an unmatched reference in the draft and passed because it looked before the message was sent. Wait for the visible result. If nothing should change, first wait for a later event that proves the action finished.
- Use [fixture paths](../libs/testing/paths.ts) for the app, server and peers. A path relative to the current directory can work in one runner and fail under coverage or mutation testing. Start test servers with [serverEnvironment](../libs/testing/server-environment.ts) to isolate phone settings and keep child processes out of Node coverage.
- After switching threads, wait for the destination title or another identifying detail before typing. The previous thread can also have an empty composer. See the [thread references test](conversations/references.spec.ts).
- For a permission saved by the server, verify the initial checkbox state, click once and wait for `expect(...).toBeChecked()`. Playwright's `check()` can inspect the checkbox before the server replies. The [delegation tests](conversations/delegated-tasks.spec.ts) wait for the grant before sending a request that uses it.
- When a second viewer replaces a shared draft, first assert that its composer shows the first viewer's exact draft. An early fill can combine both drafts. The [file reference test](conversations/references.spec.ts) checks the text in both directions.

## Keep setup reproducible

Use Playwright’s `ControlOrMeta` for native Undo, Select All and modified clicks. Sending Control on macOS missed the native action. Keep explicit Control bindings when testing a Tuki shortcut. Check the resulting text or selection.

The [whiteboard paste test](conversations/whiteboard.spec.ts) once left shapes behind on macOS because Control+A did not select the whole drawing. Use `ControlOrMeta+a` and check that the sketch stays empty after Delete and reload. The [boundary tests](../.github/quality/boundaries.test.ts) flag hardcoded Select All modifiers in Playwright specs.

On touch devices a prepended page can show the previous row before the scroll offset changes. The [phone transcript journey](conversations/transcript.spec.ts) checks that row again after the offset moves, before scrolling to the new top.

Declare the test workspace's client and protocol dependencies with `scope: development` in [Moon](moon.yml). Otherwise Moon can add them to the production dependencies on the next run, breaking a clean frozen install. Run `moon run e2e:typecheck` and confirm `git diff --exit-code -- e2e/package.json pnpm-lock.yaml` stays clean after staging the intended changes.

Only the launch-settings unit test can [resume](../DEVELOPMENT.md#resuming-checks). Keep specs independent and put shared behavior in fixtures. The planner runs every shard of the changed project for a spec-only change and both projects for shared inputs.

## Move a suite

After merging another branch, check for new tests in the old directory. Git can merge them cleanly even when their fixture imports no longer resolve. Move each new suite to its owner and check its imports and launch paths before repeating the steps below.

1. Compare `pnpm --dir e2e exec playwright test --list` or the Node test names before and after the move. Compare the combined shard lists with the full list, including duplicate names. Run the owning task and `moon run root:test-repository`. A file outside the runner's glob can disappear from a green run.
2. Update the owning project's Moon inputs, [shared checks](moon.yml), [coverage](../.github/quality/measure-server.ts), [mutation selection](../.github/quality/mutations.ts) and [CI selection](../.github/quality/plan.ts) together. Check affected and unrelated paths with real Git diffs in [the planner tests](../.github/quality/plan.test.ts).
3. Update the [regression links](../AGENTS.md#regression-cases), relevant skills and package READMEs. Follow the [verification steps](../DEVELOPMENT.md#verification).
