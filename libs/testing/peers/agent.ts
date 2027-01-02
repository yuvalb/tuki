// Real ACP stdio and MCP HTTP, without a subscription or an external service.
import { createInterface } from "node:readline";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { join, extname } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const longCommand = "echo " + "sample ".repeat(112) + "; end-marker";
const attachmentPath = /^\nAttached file(?: ".+")?: (.+)\n$/;
const sideTrace = process.env.TUKI_TEST_SIDE_TRACE;
function traceSide(event: object) {
  if (sideTrace) appendFileSync(sideTrace, JSON.stringify({ peer: process.pid, ...event }) + "\n");
}
let sessionId = "test-session";
let saved: { sessionId: string; title: string; archived: boolean } | undefined = {
  sessionId: "external",
  title: "External session",
  archived: false,
};
const send = (fields: object) => console.log(JSON.stringify({ jsonrpc: "2.0", ...fields }));
const reply = (id: string | number, result: unknown) => send({ id, result });
const update = (update: object) =>
  send({ method: "session/update", params: { sessionId, update } });
const say = (text: string) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const tools = new Client({ name: "tuki-test", version: "1.0.0" });
const modelOption = (currentValue: string) => ({
  id: "model",
  type: "select",
  name: "Model",
  currentValue,
  options: [
    { name: "Demo", value: "demo" },
    { name: "Other", value: "other" },
  ],
});
function toolText(result: Awaited<ReturnType<Client["callTool"]>>) {
  const first = result.content[0];
  assert.ok(first?.type === "text", "Expected text from the workspace tool");
  return first.text;
}
const modeGate = process.env.TUKI_TEST_MODE_GATE;
const modeOption = (currentValue: string) => ({
  id: "mode",
  type: "select",
  name: "Permissions",
  currentValue,
  options: [
    { name: "Review", value: "default" },
    { name: "Auto", value: "auto" },
    { name: "Read only", value: "read-only" },
  ],
});
// Like the real agents, keep the sign-in inside the account's settings folder.
const profileKey =
  process.argv.find((arg) => arg.startsWith("--fixture-home="))?.split("=")[1] ??
  "CLAUDE_CONFIG_DIR";
const profileFolder = process.env[profileKey];
const profileKeys =
  process.argv
    .find((arg) => arg.startsWith("--fixture-keys="))
    ?.split("=")[1]
    ?.split(",") ?? [];
const settings = () =>
  Object.fromEntries(
    profileKeys.map((key) => {
      assert.match(
        key,
        /^(?:KIRO_HOME|KIMI_CODE_HOME|GROK_HOME|PI_CODING_AGENT_DIR|GEMINI_CLI_HOME|COPILOT_HOME|QWEN_HOME|CLINE_(?:DATA_)?DIR|XDG_(?:DATA|CONFIG|STATE|CACHE)_HOME|OPENCODE_(?:CONFIG_DIR|DB)|KILO_CONFIG_DIR)$/,
      );
      return [key, process.env[key]];
    }),
  );
const signInFolder =
  profileFolder &&
  (profileKey === "GEMINI_CLI_HOME" ? join(profileFolder, ".gemini") : profileFolder);
const accountFile = signInFolder && join(signInFolder, "sign-in.json");
let pending, cwd, terminalId, instructions, stopGate;
let currentModel = "demo";
let effort = "low";
function modelOptions() {
  const options = [modelOption(currentModel)];
  if (process.env.TUKI_TEST_EFFORT)
    options.push({
      id: "reasoning_effort",
      type: "select",
      name: "Effort",
      currentValue: effort,
      options: [
        { value: "low", name: "Low" },
        { value: "high", name: "High" },
      ],
    });
  return options;
}
let modelTrace = process.env.TUKI_TEST_MODEL_TRACE;
let credentialCommand;
let interruptedTab: string | undefined;
const visual = `<!doctype html><body style="background:#091021;color:white;font:17px system-ui;padding:32px">
  <h1>Build report</h1><button onclick="this.textContent='Selected'">Inspect</button>
  <p id="result"></p><script>
    document.getElementById('result').textContent = typeof window.tuki + ' ' + typeof require;
    fetch('http://127.0.0.1:1/').catch(()=>document.body.dataset.blocked="yes");
  </script></body>`;
if (process.argv.includes("--test-login") && process.env.TUKI_FIXTURE_LOGIN === "yes") {
  console.log("ACP login terminal ready");
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === "fixture") console.log("Test sign-in received");
    else if (line.startsWith("account ") && accountFile) {
      if (profileKeys.length && signInFolder) {
        mkdirSync(signInFolder, { recursive: true });
        writeFileSync(join(signInFolder, "fixture-paths.json"), JSON.stringify(settings()));
      }
      writeFileSync(accountFile, JSON.stringify({ label: "Example Max", email: line.slice(8) }));
      console.log("Test account saved");
    }
    // Acknowledge a pasted sign-in code by digest so the code itself is never printed.
    else if (line.startsWith("fixture "))
      console.log(
        "Test sign-in digest " + createHash("sha256").update(line.slice(8)).digest("hex"),
      );
  }
  process.exit(0);
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result, error: rpcError } = JSON.parse(line);
  if (method === "initialize")
    reply(id, {
      protocolVersion: 1,
      authMethods: params.clientCapabilities?.auth?.terminal
        ? [
            {
              type: "terminal",
              id: "terminal-login",
              name: "Sign in via terminal",
              args: ["--test-login"],
              env: {
                TUKI_FIXTURE_LOGIN: "yes",
                ...(accountFile && { [profileKey]: join(process.cwd(), "unused") }),
                ...Object.fromEntries(
                  profileKeys.map((key) => [key, join(process.cwd(), "unused")]),
                ),
              },
            },
          ]
        : [],
      agentCapabilities: {
        loadSession: true,
        auth: { status: {} },
        quota: {},
        sessionCapabilities: {
          systemPrompt: { mode: { override: {} } },
          archive: {},
          status: {},
          options: {},
          fork: {},
          list: {},
          title: {},
          delete: {},
        },
        mcpCapabilities: { http: true },
        promptCapabilities: {
          image: true,
          audio: !process.argv.includes("--no-audio"),
          embeddedContext: true,
        },
      },
    });
  if (method === "quota/status")
    reply(id, {
      pools: [
        { poolId: "monthly", label: "Monthly", meters: [{ meterId: "tokens", usedPercent: 35 }] },
      ],
    });
  if (method === "session/status") reply(id, { status: "saved" });
  if (method === "session/options") reply(id, { configOptions: [] });
  if (["session/archive", "session/unarchive", "session/delete"].includes(method)) {
    assert.ok(saved);
    assert.deepEqual(params, { sessionId: saved.sessionId });
    if (method === "session/delete") saved = undefined;
    else saved.archived = method === "session/archive";
    reply(id, {});
  }
  if (method === "auth/status") {
    const signedIn = accountFile && existsSync(accountFile);
    reply(id, {
      state: "authenticated",
      ...(signedIn && {
        accounts: [{ ...JSON.parse(readFileSync(accountFile, "utf8")), active: true }],
      }),
    });
  }
  assert.notEqual(method, "session/rewind", "ACP v1 cannot rewind");
  if (method === "session/list")
    reply(id, {
      sessions: saved ? [{ ...saved, cwd: params.cwd }] : [],
    });
  if (method === "session/set_title") {
    const log = join(cwd, "titles.jsonl");
    if (existsSync(log)) appendFileSync(log, JSON.stringify(params.title) + "\n");
    reply(id, { title: params.title.trim() });
  }
  if (method === "session/set_config_option" && params.configId === "model") {
    const gate = join(cwd, ".hold-rejected-model");
    if (existsSync(gate)) {
      modelTrace = join(cwd, "model-wake.jsonl");
      writeFileSync(modelTrace, JSON.stringify({ method, params }) + "\n");
      while (existsSync(gate)) await delay(10);
      send({ id, error: { code: -32603, message: "Model unavailable" } });
      continue;
    }
    if (modelTrace) appendFileSync(modelTrace, JSON.stringify({ method, params }) + "\n");
    currentModel = params.value;
    reply(id, { configOptions: modelOptions() });
  }
  if (
    method === "session/set_config_option" &&
    params.configId === "reasoning_effort" &&
    process.env.TUKI_TEST_EFFORT
  ) {
    effort = params.value;
    reply(id, { configOptions: modelOptions() });
  }
  if (method === "session/set_config_option" && params.configId === "mode" && modeGate) {
    if (params.value === "auto") {
      writeFileSync(modeGate, params.value);
      while (existsSync(modeGate)) await delay(10);
    }
    reply(id, { configOptions: [modeOption(params.value)] });
  }
  if (method === "session/new" || method === "session/load" || method === "session/fork") {
    if (method === "session/new" && existsSync(join(params.cwd, ".fail-connect"))) {
      writeFileSync(join(params.cwd, ".connecting"), "");
      while (existsSync(join(params.cwd, ".fail-connect"))) await delay(10);
      process.exit(1);
    }
    if (method === "session/new" && existsSync(join(params.cwd, ".hold-session"))) continue;
    if (method === "session/fork") sessionId = (params.cursorId ?? "fork") + "-" + params.sessionId;
    if (method === "session/load") {
      sessionId = params.sessionId;
      update({
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "Original question" },
      });
      say("Original answer");
    }
    cwd = params.cwd;
    instructions = params.systemPrompt;
    const [mcp] = params.mcpServers;
    const headers = Object.fromEntries(
      mcp.headers.map((h: { name: string; value: string }) => [h.name, h.value]),
    );
    await tools.connect(
      new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers } }),
    );
    reply(id, {
      sessionId,
      configOptions: modeGate ? [modeOption("default")] : modelOptions(),
    });
    update({
      sessionUpdate: "available_commands_update",
      availableCommands: process.env.TUKI_TEST_COMPLETIONS
        ? [
            { name: "handoff", description: "compact context" },
            { name: "precompact", description: "contains" },
            { name: "compact-all", description: "prefix" },
            { name: "compact", description: "exact" },
            { name: "$first", description: "explain" },
            { name: "$explain", description: "explain" },
          ]
        : [
            { name: "review", description: "Review local changes" },
            { name: "$explain", description: "Explain code" },
          ],
    });
  }
  if (method === "session/prompt") {
    if (modelTrace) appendFileSync(modelTrace, JSON.stringify({ method, params }) + "\n");
    const blocks: {
      type: string;
      text?: string;
      mimeType?: string;
      data?: string;
    }[] = params.prompt;
    const parts = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "");
    const text = parts.join("\n");
    traceSide({ text });
    if (process.env.TUKI_TEST_WAKE_CHECKPOINT && text.startsWith("Tuki delegation ")) {
      const messageId = "wake-" + id;
      update({ sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
      update({
        sessionUpdate: "cursor_update",
        cursorId: messageId,
        anchor: { type: "user_message", messageId, position: "after" },
        capabilities: { fork: {} },
      });
    }
    if (text === "Change garden exclusions" || text === "Label garden beds") {
      if (text === "Label garden beds") {
        for (let i = 0; i < 25; i++) writeFileSync(join(cwd, "bed-" + i), "Mint");
      } else {
        writeFileSync(join(cwd, ".gitignore"), "");
        writeFileSync(join(cwd, "draft.txt"), "Agent draft");
        writeFileSync(join(cwd, "garden.txt"), "Rosemary");
      }
      say("Finished the garden command.");
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "Run garden cleanup" || text === "Run garden update") {
      // A child process edits the checkout without sending any tool paths.
      const cleanup = text === "Run garden cleanup";
      execFileSync(
        process.execPath,
        [
          "-e",
          `
        const fs = require("node:fs");
        fs.writeFileSync("garden.txt", "Rosemary");
        if (${cleanup}) {
          fs.writeFileSync("new.txt", "New");
          fs.unlinkSync("old.txt");
          fs.writeFileSync("ignored.txt", "Skipped");
          fs.writeFileSync("large.txt", Buffer.alloc(2097153));
        }
      `,
        ],
        { cwd, windowsHide: true },
      );
      say("Finished the garden command.");
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "Revise the garden twice" || text === "Pause garden edits") {
      for (const [id, body] of ["Mint", "Rosemary"].entries()) {
        const path = join(cwd, "notes.txt");
        update({
          sessionUpdate: "tool_call",
          toolCallId: "edit-" + id,
          kind: "edit",
          title: "Edit notes",
          status: "in_progress",
          content: [{ type: "diff", path, oldText: id ? "Mint" : "", newText: body }],
        });
        writeFileSync(path, body);
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "edit-" + id,
          status: "completed",
        });
      }
      say("Updated the garden notes.");
      reply(id, {
        stopReason: text === "Pause garden edits" ? "cancelled" : "end_turn",
      });
      continue;
    }
    if (text.startsWith("Update garden notes ")) {
      update({
        sessionUpdate: "tool_call",
        toolCallId: "garden",
        kind: "edit",
        title: "Update notes",
        status: "in_progress",
      });
      writeFileSync(join(cwd, "notes.txt"), text);
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "garden",
        status: "completed",
      });
      while (existsSync(join(cwd, ".hold-edit"))) await delay(10);
      say("Saved garden notes");
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "hold command" || text === "crash command" || text === "stop mid-answer") {
      if (text === "stop mid-answer") say("Partial reply before stopping");
      update({
        sessionUpdate: "tool_call",
        toolCallId: "busy",
        title: "Check files",
        kind: "execute",
        status: "in_progress",
      });
      pending = id;
      if (text === "crash command") {
        while (existsSync(join(cwd, ".hold-follow-up"))) await delay(10);
        process.exit(1);
      }
      continue;
    }
    if (text === "Suggest five improvements for the map") {
      say(
        "Here are five ideas for the map.\n\n1. Add bike routes\n2. Show nearby parks\n3. Highlight hills\n4. Mark water stops\n5. Save favorite walks",
      );
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "report context guidance") {
      say(
        "Context guidance: " +
          (JSON.stringify(instructions ?? "").includes("Use the shared context library")
            ? "shared"
            : "private"),
      );
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "report profile paths") {
      say("Profile paths: " + JSON.stringify(settings()));
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "report account folder") {
      say("Account folder: " + (profileFolder ?? "default"));
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "delayed follow-up") {
      while (existsSync(join(cwd, ".hold-follow-up"))) await delay(10);
    }
    if (text === "disconnect mid-answer") {
      say("Partial reply before disconnect");
      while (existsSync(join(cwd, ".hold-disconnect"))) await delay(10);
      process.exit(0);
    }
    if (text === "Summarize the trail report") {
      const chunk = (text: string) =>
        update({
          sessionUpdate: "agent_message_chunk",
          messageId: "report-" + id,
          content: { type: "text", text },
        });
      chunk("The **north trail** is open. The bridge repairs are complete.\n");
      while (existsSync(join(cwd, ".hold-line"))) await delay(10);
      chunk("\nThe best time to start is");
      while (existsSync(join(cwd, ".hold-paragraph"))) await delay(10);
      update({
        sessionUpdate: "tool_call",
        toolCallId: "trail",
        title: "Check sunrise",
        status: "in_progress",
      });
      chunk(" just before sunrise.");
      while (existsSync(join(cwd, ".hold-report"))) await delay(10);
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "trail",
        status: "completed",
      });
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (
      text === "Stream a sample function" ||
      text === "Stream after many tools" ||
      text === "Stream paragraphs"
    ) {
      const paragraphs = text === "Stream paragraphs";
      if (text === "Stream after many tools") {
        for (let i = 0; i < 105; i++)
          update({
            sessionUpdate: "tool_call",
            toolCallId: "read-" + i,
            title: "Read example " + i,
            kind: "read",
            status: "completed",
          });
      }
      say(paragraphs ? "**Report** begins.\n\n" : "~~~ts\nfunction example() {\n");
      while (existsSync(join(cwd, ".hold-body"))) await delay(10);
      for (let i = 0; i < 32; i++) {
        await delay(16);
        say(paragraphs ? "Section **" + i + "**.\n\n" : "  const part" + i + " = " + i + ";\n");
      }
      while (existsSync(join(cwd, ".hold-code"))) await delay(10);
      say(paragraphs ? "Finished streaming." : "}\n~~~\n\nFinished streaming.");
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text.startsWith("contract:") && text.includes("\n\nTuki outputSchema: ")) {
      const [value, contract] = text.slice(9).split("\n\nTuki outputSchema: ");
      assert.ok(value !== undefined && contract);
      const schema = JSON.parse(contract.split("\n")[0]!);
      if (schema.required.includes("passed") && schema.additionalProperties === false) say(value);
      else say("missing expected schema");
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "publish checklist" || text === "finish checklist" || text === "hold checklist") {
      update({
        sessionUpdate: "plan_update",
        plan: {
          planId: "release",
          type: "items",
          entries: [
            {
              content: "Review build",
              priority: "high",
              status: text === "finish checklist" ? "completed" : "in_progress",
            },
            { content: "Notify team", priority: "medium", status: "pending" },
          ],
        },
      });
      if (text !== "hold checklist") {
        say("Checklist saved");
        reply(id, { stopReason: "end_turn" });
        continue;
      }
    }
    if (text === "report delegated progress") {
      assert.match(tools.getInstructions() ?? "", /tuki_tasks/);
      const tool = (await tools.listTools()).tools.find((item) => item.name === "tuki_tasks");
      assert.match(tool?.description ?? "", /resume by taskId/);
      const report = async (args: Record<string, unknown>) => {
        const response = await tools.callTool({
          name: "tuki_tasks",
          arguments: args,
        });
        assert.ok(!response.isError, toolText(response));
        return JSON.parse(toolText(response));
      };
      const initial = await report({ action: "list" });
      const item = await report({
        action: "create",
        revision: initial.revision,
        title: "Check package",
      });
      await report({
        action: "update",
        revision: item.revision,
        taskId: item.taskId,
        status: "completed",
      });
      const final = await report({ action: "list" });
      say(
        JSON.stringify({
          before: initial.tasks.length,
          titles: final.tasks.map((task: { title: string }) => task.title),
        }),
      );
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text.startsWith("hold remote:")) {
      const { run, readResult } = JSON.parse(text.slice("hold remote:".length));
      const launch = await tools.callTool({ name: "tuki_run_remote", arguments: run });
      const receipt = toolText(launch);
      assert.ok(!launch.isError, receipt);
      say(receipt);
      while (existsSync(join(cwd, ".hold-follow-up"))) await delay(10);
      if (readResult) {
        const { host, taskId } = JSON.parse(receipt);
        const result = await tools.callTool({
          name: "tuki_remote_result",
          arguments: { host, taskId },
        });
        assert.equal(JSON.parse(toolText(result)).status, "completed");
        say("Read completed result " + taskId);
      }
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text.startsWith("tuki:")) {
      const call = JSON.parse(text.slice(5));
      let answer;
      if (!call.name) {
        answer = (await tools.listTools()).tools.map((tool) => tool.name);
      } else {
        const response = await tools.callTool(call);
        const body = toolText(response);
        answer = response.isError ? { error: body } : JSON.parse(body);
        if (call.name === "request_secret" && !response.isError) {
          // Providers often echo tool results and shell commands before the
          // command executes. No viewer may see the still-live bearer.
          credentialCommand = { id, ...answer };
          const { secretRef } = answer;
          const command = "POST with Bearer " + secretRef;
          update({
            sessionUpdate: "tool_call",
            toolCallId: "credential",
            title: "Get credential",
            rawOutput: answer,
            status: "completed",
          });
          for (const text of ["Reference " + secretRef.slice(0, 5), secretRef.slice(5)]) {
            update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
          }
          send({
            id: "credential-command",
            method: "session/request_permission",
            params: {
              sessionId,
              toolCall: { toolCallId: "command", title: command, rawInput: { command } },
              options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
            },
          });
          continue;
        }
      }
      say(JSON.stringify(answer));
      reply(id, { stopReason: "end_turn" });
      continue;
    }
    if (text === "workflow lost connection") process.exit(0);
    if (text === "workflow failure") {
      reply(id, { stopReason: "max_tokens" });
      continue;
    }
    if (text === "lose empty session") {
      send({
        id,
        error: {
          code: -32603,
          message:
            "Session " +
            sessionId +
            " had no messages yet and was lost when the Codex app-server restarted. Start a new session.",
        },
      });
      continue;
    }
    if (text === "questions" || text === "request form") {
      pending = id;
      send({
        id: "form",
        method: "elicitation/create",
        params: {
          ...(text === "request form" ? { requestId: id } : { sessionId }),
          mode: "form",
          message: "Choose settings",
          requestedSchema: {
            type: "object",
            properties: {
              amount: { type: "integer", title: "Count", minimum: 1 },
              enabled: { type: "boolean", title: "Enable feature" },
            },
            required: ["amount", "enabled"],
          },
        },
      });
      continue;
    }
    if (text === "pick a route" || text === "unnamed route") {
      pending = id;
      send({
        id: "report",
        method: "elicitation/create",
        params: {
          sessionId,
          message: "Plan a walk",
          mode: "form",
          requestedSchema: {
            type: "object",
            properties: {
              question_0: {
                type: "string",
                title: "Which season?",
                enum: ["Spring", "Summer", "Autumn", "Winter"],
              },
              question_0_custom: { type: "string", title: "Other" },
              [text === "unnamed route" ? "" : "question_1"]: {
                type: "string",
                title: "Which route?",
                enum: ["Lake", "Hill"],
              },
              ...(text === "pick a route" && {
                question_1_custom: { type: "string", title: "Other" },
              }),
            },
          },
        },
      });
      continue;
    }
    if (text === "pick a marker") {
      pending = id;
      send({
        id: "report",
        method: "elicitation/create",
        params: {
          sessionId,
          mode: "form",
          message: "Mark the trail",
          requestedSchema: {
            type: "object",
            properties: {
              icon: { type: "string", title: "Icon", minLength: 1, maxLength: 1 },
              color: { type: "string", title: "Color", enum: [" red ", "blue"], default: " red " },
              note: { type: "string", title: "Note", minLength: 3 },
            },
            required: ["icon", "color"],
          },
        },
      });
      continue;
    }
    if (text === "pick a report") {
      pending = id;
      send({
        id: "report",
        method: "elicitation/create",
        params: {
          sessionId,
          mode: "form",
          message: "How should the report look?",
          requestedSchema: {
            type: "object",
            properties: {
              format: {
                type: "string",
                title: "Format",
                oneOf: [
                  { const: "table", title: "A table" },
                  { const: "list", title: "A short list" },
                ],
              },
              heading: { type: "string", title: "Heading" },
            },
            required: ["format"],
          },
        },
      });
      continue;
    }
    if (["child credential", "child delegation", "wait for cancellation"].includes(text)) {
      if (text === "wait for cancellation") stopGate = join(cwd, ".hold-workflow-stop");
      pending = id;
      send({
        id: text,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: { toolCallId: "child", title: "Ready for test" },
          options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
        },
      });
      continue;
    }
    if (
      ["scheduled worker", "workflow worker", "lost worker", "lost silent worker"].includes(text)
    ) {
      update({
        sessionUpdate: "subagent_update",
        sessionId: "worker",
        title: "Background review",
        state: { state: "running" },
      });
      if (text !== "lost silent worker") say("Review started");
      reply(id, { stopReason: "end_turn" });
      if (text === "workflow worker") continue;
      if (text.startsWith("lost")) {
        setTimeout(() => process.exit(0), 1250);
        continue;
      }
      setTimeout(
        () =>
          update({
            sessionUpdate: "subagent_update",
            sessionId: "worker",
            state: { state: "idle" },
          }),
        2000,
      );
      continue;
    }
    if (text === "watch child") {
      pending = id;
      update({
        sessionUpdate: "subagent_update",
        sessionId: "worker",
        title: "Worker",
        capabilities: { cancel: {} },
      });
      send({
        method: "session/update",
        params: {
          sessionId: "worker",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Worker progress" },
          },
        },
      });
      continue;
    }
    if (text === "edit tracked file") {
      pending = id;
      send({
        id: "edit-tracked",
        method: "fs/write_text_file",
        params: {
          sessionId,
          path: cwd + "/routes.txt",
          content: "Home\nGarden\n",
        },
      });
      continue;
    }
    if (text === "Run hosted checks") {
      pending = id;
      send({
        id: "hosted",
        method: "terminal/create",
        params: {
          sessionId,
          command: process.execPath,
          args: ["-e", "console.log('First result');setTimeout(()=>process.exit(0),20000)"],
        },
      });
      continue;
    }
    if (text === "missing benchmark") {
      pending = id;
      send({
        id: "missing",
        method: "terminal/create",
        params: { sessionId, command: join(process.cwd(), "missing", "cargo"), args: ["bench"] },
      });
      continue;
    }
    if (text === "measure command" || text === "managed test") {
      pending = id;
      send({
        id: "measure",
        method: "terminal/create",
        params: {
          sessionId,
          command: process.execPath,
          args:
            text === "managed test"
              ? ["--test", "--test-isolation=none", "managed.cjs"]
              : [
                  "-e",
                  "setInterval(()=>{if(!require('node:fs').existsSync('.hold-command'))process.exit(0)},50);setTimeout(()=>process.exit(1),20000)",
                ],
        },
      });
      continue;
    }
    if (text === "review nested file" || text === "review existing file") {
      pending = id;
      send({
        id: "review-file",
        method: "fs/write_text_file",
        params: {
          sessionId,
          path: join(cwd, text === "review nested file" ? "drafts" : ".", "notes.txt"),
          content: "New notes",
        },
      });
      continue;
    }
    if (text === "host") {
      pending = id;
      send({
        id: "write",
        method: "fs/write_text_file",
        params: { sessionId, path: cwd + "/acp.txt", content: "one\ntwo\n" },
      });
      continue;
    }
    if (text === "Show swatch") {
      say("Swatch attached");
      update({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "image",
          mimeType: "image/png",
          data: readFileSync(join(cwd, "swatch.png")).toString("base64"),
        },
      });
      say("Swatch finished");
    } else if (text === "checkpoint" || text === "before checkpoint") {
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "answer-id",
        content: { type: "text", text: "Saved answer" },
      });
      update({
        sessionUpdate: "cursor_update",
        cursorId: "cur-1",
        anchor: {
          type: "agent_message",
          messageId: "answer-id",
          position: text === "checkpoint" ? "after" : "before",
        },
        capabilities: { fork: {}, rewind: {} },
      });
      update({
        sessionUpdate: "agent_message_chunk",
        messageId: "later-id",
        content: { type: "text", text: "Later answer" },
      });
    } else if (text === "suggest") {
      update({
        sessionUpdate: "prompt_suggestions_update",
        suggestions: [{ prompt: [{ type: "text", text: "Suggested next step" }] }],
      });
      say("Ready for another task");
    } else if (text === "setup")
      say("Instructions " + instructions?.mode + " " + instructions?.content[0].text);
    else if (text === "show checkout") say(cwd);
    else if (text === "show new thread settings") say(JSON.stringify([currentModel, effort]));
    else if (text === "show checkout and model") say(JSON.stringify([cwd, currentModel]));
    else if (text === "report coverage")
      say(process.env.NODE_V8_COVERAGE ? "Coverage inherited" : "Coverage not inherited");
    else if (text === "delegate" || text === "delegate isolated") {
      const result = await tools.callTool({
        name: "delegate_task",
        arguments: {
          title: "Review changes",
          task: "Check project files",
          ...(text === "delegate isolated"
            ? { isolation: "worktree", branch: "review/changes" }
            : {}),
        },
      });
      say(result.isError ? "Delegation failed" : "Draft ready");
    } else if (text === "group command output") {
      for (const [i, title] of ["Prepare files", "Check files", "Compile files"].entries())
        update({
          sessionUpdate: "tool_call",
          toolCallId: "group-" + i,
          title,
          status: i === 2 ? "failed" : "completed",
          rawOutput: "Output " + i,
        });
      say("Check the build error.");
    } else if (text === "inspect tool output") {
      update({
        sessionUpdate: "tool_call",
        toolCallId: "list",
        title: "Inspect files",
        status: "completed",
        rawOutput: JSON.stringify({ files: ["notes.txt", "README.md"] }),
      });
      say("Two files found.");
    } else if (text.startsWith("Inspect uploaded file\n")) {
      const path = parts.map((part) => attachmentPath.exec(part)?.[1]).find(Boolean);
      assert.ok(path);
      const handle = openSync(path, "r");
      try {
        const size = fstatSync(handle).size;
        const bytes = Buffer.alloc(2);
        assert.equal(readSync(handle, bytes, 0, 1, 0), 1);
        assert.equal(readSync(handle, bytes, 1, 1, size - 1), 1);
        say(["Opened", extname(path), size, bytes[0], bytes[1]].join(" "));
      } finally {
        closeSync(handle);
      }
    } else if (text === "check payload") {
      say(
        blocks
          .filter((item) => item.type === "image")
          .map((item) => item.mimeType + ":" + item.data)
          .join(","),
      );
    } else if (text?.startsWith("context test"))
      say("Blocks " + blocks.map((p) => p.type).join(","));
    else if (text === "identify") {
      update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking session" },
      });
      update({ sessionUpdate: "subagent_update", sessionId: "child", title: "Reviewer" });
      say("Session " + sessionId);
    } else if (
      (sideTrace && text.endsWith("approval")) ||
      text === "approval" ||
      text === "approval mid-answer" ||
      text === "approval choices" ||
      text === "approval scopes" ||
      text === "read project file" ||
      text === "long approval" ||
      text === "hold checklist" ||
      text === "manage queue" ||
      text === "approval without input"
    ) {
      if (text === "approval mid-answer") say("Checking the trail. ");
      pending = id;
      send({
        id:
          text === "manage queue"
            ? "queue"
            : text === "read project file"
              ? "read-project-file"
              : "ask",
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall:
            text === "approval choices"
              ? {
                  toolCallId: "check",
                  kind: "execute",
                  title: "npm run format:check",
                  rawInput: { command: "npm run format:check" },
                }
              : text === "long approval"
                ? {
                    toolCallId: "long",
                    kind: "execute",
                    title: longCommand,
                    rawInput: { command: longCommand },
                  }
                : text === "approval without input"
                  ? {
                      toolCallId: "missing-input",
                      title: "Run",
                      kind: "execute",
                      rawOutput: { command: "output only" },
                      locations: [{ path: "/work/file", line: 3 }],
                    }
                  : {
                      toolCallId: "read",
                      title: "Read index.html",
                      rawInput: { path: "index.html" },
                    },
          options:
            text === "approval scopes"
              ? [
                  { optionId: "remember", name: "Always allow", kind: "allow_always" },
                  ...Array.from({ length: 11 }, (_, i) => ({
                    optionId: "scope-" + (i + 1),
                    name: "Scope " + (i + 1),
                    kind: "allow_once",
                  })),
                ]
              : text === "approval choices"
                ? [
                    { optionId: "confirm", name: "Yes", kind: "allow_once" },
                    {
                      optionId: "remember",
                      name: "Yes, and don't ask again for similar commands",
                      kind: "allow_always",
                    },
                    { optionId: "refuse", name: "No", kind: "reject_once" },
                  ]
                : [
                    { optionId: "once", name: "Allow once", kind: "allow_once" },
                    { optionId: "deny", name: "Deny", kind: "reject_once" },
                  ],
        },
      });
      continue;
    } else if (text.startsWith("wait on page ")) {
      const opened = await tools.callTool({
        name: "preview_open",
        arguments: { url: text.slice("wait on page ".length) },
      });
      const { id: tabId } = JSON.parse(toolText(opened));
      const snapshot = await tools.callTool({
        name: "preview_snapshot",
        arguments: { tabId },
      });
      assert.equal(snapshot.isError, undefined);
      const waiting = tools.callTool({
        name: "preview_action",
        arguments: {
          tabId,
          action: "wait",
          text: "Absent marker",
          timeoutMs: 25000,
        },
      });
      // This adapter reads session/cancel only after its browser request returns.
      await delay(300);
      say("Waiting for the page\n\n");
      const result = await waiting;
      if (result.isError && toolText(result).includes("stopped")) interruptedTab = tabId;
      pending = id;
      continue;
    } else if (text === "check interrupted page") {
      const result = await tools.callTool({
        name: "preview_status",
        arguments: {},
      });
      const { enabled, tabs } = JSON.parse(toolText(result));
      say(
        enabled && tabs.some((tab: { id: string }) => tab.id === interruptedTab)
          ? "Same session and page"
          : "Lost browser access",
      );
    } else if (text.startsWith("linked visual ")) {
      const href = text.slice("linked visual ".length);
      const result = await tools.callTool({
        name: "html_render",
        arguments: {
          title: "Trail preview",
          html: `<input aria-label="Note"><a href="#map">Map</a><span id="map"></span>
          <a href="${href}"><b>Trail</b></a><a href="file:///tmp/report">Local file</a>
          <script>parent.postMessage({type:"visualLink",url:"${href}auto"},"*")</script>`,
        },
      });
      if (result.isError) throw new Error(toolText(result));
      say("Map published");
    } else if (text === "visual") {
      send({
        method: "quota/status_update",
        params: {
          pools: [
            {
              poolId: "plan",
              meters: [
                {
                  meterId: "weekly",
                  usedPercent: 35,
                  resetsAt: new Date(Date.now() + 7200000).toISOString(),
                },
              ],
            },
          ],
        },
      });
      const result = await tools.callTool({
        name: "html_preview",
        arguments: { html: visual, title: "Build report" },
      });
      if (result.isError) throw new Error(toolText(result));
      const { previewId } = JSON.parse(toolText(result));
      const published = await tools.callTool({ name: "html_render", arguments: { previewId } });
      if (published.isError) throw new Error(toolText(published));
      say("**Published.**\n\n~~~html\n<h2>Reuse me</h2>\n~~~");
    } else if (text === "file link") {
      assert.ok(process.env.TUKI_WORKSPACE);
      const root = process.env.TUKI_WORKSPACE.replaceAll("\\", "/").replaceAll(" ", "%20");
      say("[Open the page](" + root + "/index.html:1)");
    } else if (text.startsWith("browse ")) {
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await tools.callTool({ name, arguments: args });
        if (result.isError) throw new Error(toolText(result));
        return JSON.parse(toolText(result));
      };
      const status = await call("preview_status");
      const { id: tabId } = await call("preview_open", { url: text.slice(7) });
      const snapshot = await tools.callTool({ name: "preview_snapshot", arguments: { tabId } });
      if (snapshot.isError) say("Snapshot denied");
      else {
        const { controls } = JSON.parse(toolText(snapshot));
        if (controls.length !== 2) say("Unexpected snapshot " + toolText(snapshot));
        else {
          const [input, button] = controls;
          const act = (action: string, args: object) =>
            call("preview_action", { tabId, action, ...args });
          try {
            await act("dialog", { accept: true, message: "Continue?" });
            const confirmation = await act("evaluate", { expression: "confirm('Continue?')" });
            if (confirmation.result !== true)
              throw new Error("The browser ignored the dialog reply.");
            await act("fill", { ref: input.ref, value: "Edite" });
            await act("press", { ref: input.ref, key: "d" });
            await act("hover", { ref: button.ref });
            await act("click", { ref: button.ref });
            const after = await call("preview_snapshot", { tabId });
            if (after.text !== "Edited") throw new Error("Unexpected page: " + after.text);
            await act("wait", { text: "Edited" });
            await act("resize", { width: 390, height: 844 });
            say("Prior tabs " + status.tabs.length + ". Result " + after.text);
          } catch (error) {
            assert.ok(error instanceof Error);
            say("Browser action failed: " + error.message);
          }
        }
      }
    } else if (text === "read handoff") {
      const read = (position: number) =>
        tools.callTool({ name: "read_handoff_message", arguments: { position } });
      const original = await read(0);
      const current = await read(8);
      const marker = await read(2);
      if (original.isError || !current.isError || !marker.isError) throw new Error("Bad scope");
      say("Historical text: " + JSON.parse(toolText(original)).text);
    } else if (text === "web") {
      const result = await tools.callTool({
        name: "preview_open",
        arguments: { url: "https://example.invalid/" },
      });
      say(result.isError ? "Agent web access blocked" : "Agent tab opened");
    } else {
      // Echo the user's prose without adding a second set of filenames and host paths to chat.
      say("Received: " + parts.filter((part) => !attachmentPath.test(part)).join("\n"));
    }
    update({
      sessionUpdate: "usage_update",
      used: 650,
      size: 8000,
      cost: { amount: 0.02, currency: "USD" },
    });
    update({
      sessionUpdate: "token_usage",
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    });
    reply(id, { stopReason: "end_turn" });
  }
  if (id === "credential-command" && result?.outcome?.optionId === "once") {
    const { url, secretRef, id: prompt } = credentialCommand;
    credentialCommand = undefined;
    const redeem = () =>
      fetch(url, { method: "POST", headers: { Authorization: "Bearer " + secretRef } });
    const first = await redeem();
    say(
      JSON.stringify({
        status: first.status,
        digest: createHash("sha256")
          .update(await first.text())
          .digest("hex"),
        reused: (await redeem()).status,
        echo: secretRef,
      }),
    );
    reply(prompt, { stopReason: "end_turn" });
  }
  if (id === "queue" && result?.outcome?.outcome === "selected") {
    const queue = async (args: Record<string, unknown>) => {
      const response = await tools.callTool({ name: "tuki_queue", arguments: args });
      const body = toolText(response);
      return response.isError ? { error: body } : JSON.parse(body);
    };
    const initial = await queue({ action: "list" });
    const [first, second, last] = initial.order;
    const edit = await queue({ action: "edit", id: last, text: "updated" });
    const stale = await queue({ action: "cancel", id: last });
    const promoted = await queue({
      action: "promote",
      id: last,
      revision: edit.queue[2].revision,
      order: initial.order,
    });
    const staleOrder = await queue({ action: "move", id: first, order: initial.order });
    const moved = await queue({ action: "move", id: first, order: promoted.order });
    const cancelled = await queue({ action: "cancel", id: second });
    say(JSON.stringify({ initial, edit, stale, promoted, staleOrder, moved, cancelled }));
    reply(pending, { stopReason: "end_turn" });
  }
  if (
    (id === "child credential" || id === "child delegation") &&
    result?.outcome?.outcome === "selected"
  ) {
    const response = await tools.callTool(
      id === "child credential"
        ? { name: "request_secret", arguments: { label: "Child token", reason: "test only" } }
        : {
            name: "delegate_tasks",
            arguments: { tasks: [{ title: "Grandchild", task: "must not launch" }] },
          },
    );
    say(response.isError ? toolText(response) : "Unexpected success");
    reply(pending, { stopReason: "end_turn" });
  }
  if ((id === "ask" || id === "read-project-file") && result?.outcome?.outcome === "selected") {
    traceSide({ decision: result.outcome.optionId });
    if (id === "read-project-file" && result.outcome.optionId === "once")
      say(readFileSync(join(cwd, "index.html"), "utf8"));
    else say("Permission: " + result.outcome.optionId);
    reply(pending, { stopReason: "end_turn" });
  }
  if ((id === "ask" || id === "read-project-file") && result?.outcome?.outcome === "cancelled") {
    say("Permission cancelled");
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "form" && result) {
    say("Answered " + result.action + " " + result.content?.amount + " " + result.content?.enabled);
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "edit-tracked") {
    say(result ? "Updated routes." : "Edit refused.");
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "report" && result) {
    if (result.content?.heading?.endsWith?.(".png")) {
      const [caption, path] = result.content.heading.split("\n");
      assert.equal(caption, "Field map");
      assert.equal(result.content.format, "list");
      assert.equal(readFileSync(path).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      say("Opened the map screenshot for the list");
    } else say("Report " + result.action + " " + JSON.stringify(result.content ?? null));
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "review-file") {
    say("File response: " + (rpcError?.message ?? "saved"));
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "write") {
    if (!result) {
      say("Write denied");
      reply(pending, { stopReason: "end_turn" });
    } else
      send({
        id: "read",
        method: "fs/read_text_file",
        params: { sessionId, path: join(cwd, "acp.txt"), line: 2, limit: 1 },
      });
  }
  if (id === "read" && result?.content === "two\n")
    send({
      id: "create",
      method: "terminal/create",
      params: {
        sessionId,
        command: "node",
        args: ["-e", "process.stdout.write('output')"],
        outputByteLimit: 3,
      },
    });
  if (id === "hosted" && result) {
    terminalId = result.terminalId;
    update({
      sessionUpdate: "tool_call",
      toolCallId: "suite",
      title: "Run suite",
      kind: "execute",
      status: "in_progress",
      content: [{ type: "terminal", terminalId }],
    });
    send({ id: "exit", method: "terminal/wait_for_exit", params: { sessionId, terminalId } });
  }
  if (id === "exit" && result) {
    send({ id: "release-suite", method: "terminal/release", params: { sessionId, terminalId } });
  }
  if (id === "release-suite" && result) {
    update({ sessionUpdate: "tool_call_update", toolCallId: "suite", status: "failed" });
    say("Command exited");
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "missing") {
    say(rpcError ? "Launch failed" : "Unexpected launch");
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "measure" && result) {
    send({
      id: "measured",
      method: "terminal/wait_for_exit",
      params: { sessionId, terminalId: result.terminalId },
    });
  }
  if (id === "measured") {
    say(result?.exitCode === 0 ? "Command released" : "Command failed");
    reply(pending, { stopReason: "end_turn" });
  }
  if (id === "create" && result) {
    terminalId = result.terminalId;
    send({ id: "wait", method: "terminal/wait_for_exit", params: { sessionId, terminalId } });
  }
  if (id === "wait" && result?.exitCode === 0)
    send({ id: "output", method: "terminal/output", params: { sessionId, terminalId } });
  if (id === "output" && result?.truncated && result.output === "put")
    send({ id: "release", method: "terminal/release", params: { sessionId, terminalId } });
  if (id === "release" && result) {
    say("Client services verified");
    reply(pending, { stopReason: "end_turn" });
  }
  if (method === "session/cancel") {
    if (stopGate) {
      assert.equal(params.sessionId, sessionId);
      const signal = AbortSignal.timeout(5000);
      while (existsSync(stopGate)) await delay(10, undefined, { signal });
    }
    if (params.sessionId === "worker") say("Worker cancelled");
    reply(pending, { stopReason: "end_turn" });
  }
}
await tools.close();
