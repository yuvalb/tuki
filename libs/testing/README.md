# Shared test helpers

This private package uses the `library` layer because it exports helpers to Node tests across workspaces. Install it as a development dependency only. Import the public subpath @tuki/testing/workspace-rpc to drive a real server. Keep Playwright setup and cross-client scenarios in [e2e](../../e2e/README.md).

Call `useServer()` once at the top of a test file that needs the server. Imports alone register no hooks. [Server setup](server.ts) owns the disposable profile and restart. `serverLog()` returns what the server has logged since its last start. [Viewer connections](viewer.ts) own their requests. A shared pending map once let the wrong socket complete a request and left disconnected callers waiting. [Viewer tests](viewer.test.ts) exercise both failures without a server. When a viewer fails to connect, distinguish a socket that never opened from one waiting for its first snapshot. Keep handshake data out of errors.

Use `connectViewer(socket, handshake)` from `@tuki/testing/workspace-rpc` when a test starts its own host. The [desktop startup test](../../apps/desktop/tests/packaged-startup.test.ts) once looked up a mutable request ID after waiting and returned the second reply twice. Send two different commands together and check both results. The [viewer tests](viewer.test.ts) deliver the second reply first and close a connection with two requests pending. Use `waitForViewer` to bound a request. A stalled host can ignore the closing handshake, so closing the socket alone can leave the caller waiting. Keep raw frame and invalid handshake tests independent.

- [Thread helpers](threads.ts) read chat updates and dispatch actions. [Workspace helpers](workspace.ts) drive file, Git and backup commands.
- Import `promptPeer` or `peersDir` from [@tuki/testing/paths](paths.ts) to find shared scripts from any working directory. The CLI journey and desktop package test use the same [prompt peer](peers/prompt.ts). When a Rust socket test launches a shared peer, include it in the [mutation workspace](../../.github/quality/run-mutations.ts) too.
- The [diff review peer](peers/review.ts) runs in a disposable workspace. Only debug servers accept the scripted command in `TUKI_TEST_REVIEW_COMMAND`. Tests exercise reviewer selection and findings through the real socket without using any configured agent account.
- [Server environment](server-environment.ts) removes inherited phone host settings. Supply isolated overrides for paired tests.
- Set `TUKI_TEST_MODEL_TRACE` to a disposable file in a scripted workspace to compare prompt blocks and model changes at the [agent peer](peers/agent.ts). Use synthetic inputs only.
- [Web host discovery](web-host.ts) tests the same temporary address changes and HTTP responses through web, desktop and CLI startup. Call it with an isolated, running host and keep the Node event loop free to answer probes.
- [Phone host](phone-host.ts) starts a paired session, opens sockets the way the native app does, reads the thread list a phone receives and creates conversations. [Linked hosts](linked-hosts.ts) starts several servers with separate profiles. The [agent](peers/agent.ts) and [GitHub](peers/github.ts) peers are scripts for tests.

Use `moon run testing:format-fix` to format the helpers. Run `moon run testing:test testing:typecheck testing:lint testing:format` and the consuming integration suite. The output-free unit suite can [resume](../../DEVELOPMENT.md#resuming-checks). Add each new helper to the consuming Moon tasks and check [CI selection](../../.github/quality/plan.test.ts) before moving or renaming it.

## GitHub watches after restart

The [follow-up test](../../apps/server/tests/integration/projects/publishing.test.ts) used to spend five seconds waiting for the first poll on each of four restarts. Use `restartAfter(0, { pollGithubOnStart: true })` only when the watch and the scripted responses are ready before startup. The debug server starts the first poll immediately and keeps the normal interval afterward. Wait for the saved status or the actual wake message. Keep the [watch restart test](../../apps/server/tests/integration/projects/github.test.ts) on the default schedule.

## Managed projects

Windows can briefly keep a test profile locked after the server exits. A single removal attempt once failed the workflow suite during teardown. Use `createRpcProfile()` for RPC fixtures and stop the server before cleanup. Explicit removal and `using` share bounded retries and still report persistent errors. The [workspace tests](../../apps/server/tests/integration/workspace/workspace.test.ts) hold a profile open and check that repeated cleanup leaves a replacement directory alone.

`useServer()` creates its disposable profile under Node’s temporary directory. If that directory is inside a Git checkout, the server refuses to create managed projects, even when the test requests `git: false`. This includes ignored build folders and linked worktrees.

Run `node -p "require('node:fs').realpathSync.native(require('node:os').tmpdir())"` in the test environment. Check that neither the printed directory nor any parent contains a `.git` file or directory. If needed, point `TEMP` and `TMP` on Windows or `TMPDIR` on Unix at [the worktree’s temporary folder](../../DEVELOPMENT.md#clean-up-a-worktree), which sits outside all checkouts. Rerun the whole affected file so later tests start with a fresh profile.

On Windows, keep the temporary directory short. The [scoped library guidance test](../../apps/server/tests/integration/agents/context-unifier.test.ts) includes the project path again in the memory folder name. A long path can block the memory file during review and make sync report that contexts changed. Check both imported rows before syncing and rerun both protocol versions with a shorter temporary path.
