/**
 * Behavioral checks for the antigravity provider patch (scripts/agy-provider/tool-calls.ts).
 *
 * Run through scripts/agy-provider/verify.mjs, which bundles this file so that `zod` resolves the
 * same way the shipped provider does. The Paseo client contract is copied below from the installed
 * bundle (module 460 plus the JSON validators) so these assertions fail if the mapping stops
 * producing something the client can actually extract or render.
 */
import assert from "node:assert/strict";
import { z } from "zod";
import { mapToolCall } from "./tool-calls.ts";

// --- Paseo client contract, copied from resources/app-dist/_expo/static/js/web/index-*.js --------

const taskStatus = z.enum(["pending", "in_progress", "completed"]);
const todoWriteSchema = z.object({
  todos: z.array(
    z.object({ content: z.string(), status: taskStatus, activeForm: z.string().optional() }),
  ),
});
const updatePlanSchema = z.object({
  plan: z.array(z.object({ step: z.string(), status: taskStatus.catch("pending") })),
});

const TOOL_CALL_ICONS = new Set([
  "wrench",
  "square_terminal",
  "eye",
  "pencil",
  "search",
  "bot",
  "sparkles",
  "brain",
  "mic_vocal",
]);

function normalizeToolName(name) {
  return name.trim().replace(/[.\s-]+/g, "_").toLowerCase();
}

/** extractTaskEntriesFromToolCall: only an "unknown" detail contributes its input. */
function extractTaskEntries(name, detail) {
  const input = detail && typeof detail === "object" && detail.type === "unknown" ? detail.input : null;
  const normalized = normalizeToolName(name);
  if (normalized === "exitplanmode") return null;
  if (normalized === "todowrite" || normalized === "todo_write") {
    const parsed = todoWriteSchema.safeParse(input);
    return parsed.success
      ? parsed.data.todos.map((todo) => ({
          text: todo.activeForm?.trim() || todo.content.trim(),
          status: todo.status,
          completed: todo.status === "completed",
        }))
      : null;
  }
  if (normalized === "update_plan") {
    const parsed = updatePlanSchema.safeParse(input);
    return parsed.success
      ? parsed.data.plan
          .map((entry) => ({
            text: entry.step.trim(),
            status: entry.status,
            completed: entry.status === "completed",
          }))
          .filter((entry) => entry.text.length > 0)
      : null;
  }
  return null;
}

/** The client's per-type detail validator, limited to the shapes this provider emits. */
function validateDetail(detail) {
  const isObject = typeof detail === "object" && detail !== null && !Array.isArray(detail);
  assert.ok(isObject, "detail must be an object");
  const optionalString = (value) => value === undefined || typeof value === "string";
  switch (detail.type) {
    case "shell":
      assert.equal(typeof detail.command, "string");
      assert.ok(optionalString(detail.output));
      assert.ok(detail.exitCode === undefined || detail.exitCode === null || typeof detail.exitCode === "number");
      return;
    case "read":
      assert.equal(typeof detail.filePath, "string");
      assert.ok(detail.offset === undefined || typeof detail.offset === "number");
      assert.ok(detail.limit === undefined || typeof detail.limit === "number");
      return;
    case "write":
      assert.equal(typeof detail.filePath, "string");
      assert.ok(optionalString(detail.content));
      return;
    case "search":
      assert.equal(typeof detail.query, "string");
      assert.ok(["search", "grep", "glob", "web_search"].includes(detail.toolName));
      return;
    case "sub_agent":
      assert.ok(optionalString(detail.subAgentType));
      assert.ok(optionalString(detail.description));
      assert.ok(optionalString(detail.childSessionId));
      assert.equal(typeof detail.log, "string");
      return;
    case "plain_text":
      assert.ok(optionalString(detail.label));
      assert.ok(optionalString(detail.text));
      assert.ok(detail.icon === undefined || TOOL_CALL_ICONS.has(detail.icon), `bad icon ${detail.icon}`);
      return;
    case "unknown":
      assert.ok("input" in detail && "output" in detail, "unknown detail needs input and output");
      return;
    default:
      assert.fail(`client rejects detail type ${detail.type}`);
  }
}

// --- helpers ------------------------------------------------------------------------------------

const context = { mcpServerNames: [] };

function makeCall(name, input, extra = {}) {
  return {
    id: "call_1",
    name,
    title: name,
    kind: "execute",
    status: "completed",
    input,
    output: null,
    locations: [],
    ...extra,
  };
}

function map(name, input, extra) {
  const mapped = mapToolCall(makeCall(name, input, extra), context);
  if (mapped.detail) validateDetail(mapped.detail);
  return mapped;
}

function mapWith(name, input, mcpServerNames, extra) {
  const mapped = mapToolCall(makeCall(name, input, extra), { mcpServerNames });
  if (mapped.detail) validateDetail(mapped.detail);
  return mapped;
}

const failures = [];
let checks = 0;

function check(label, assertion) {
  checks += 1;
  try {
    assertion();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures.push(label);
    console.log(`FAIL ${label}\n     ${error.message.split("\n")[0]}`);
  }
}

// --- cases --------------------------------------------------------------------------------------

export function run() {
  check("update_steps drives the native task list", () => {
    const sent = [
      { title: "Read spec", status: "done" },
      { title: "Patch provider", status: "in_progress" },
      { title: "Restart daemon", status: "pending" },
      { title: "Skip me", status: "skipped" },
      { title: "Broken step", status: "failed" },
    ];
    const mapped = map("update_steps", { steps: sent });
    assert.equal(mapped.name, "update_plan");
    assert.equal(mapped.detail.type, "unknown");
    assert.deepEqual(mapped.detail.input.plan, [
      { step: "Read spec", status: "completed" },
      { step: "Patch provider", status: "in_progress" },
      { step: "Restart daemon", status: "pending" },
      { step: "Skip me", status: "pending" },
      { step: "Broken step", status: "pending" },
    ]);
    // The steps agy sent survive verbatim, skipped and failed included.
    assert.deepEqual(mapped.detail.input.steps, sent);
    const entries = extractTaskEntries(mapped.name, mapped.detail);
    assert.ok(entries, "client must extract task entries");
    assert.deepEqual(
      entries.map((entry) => [entry.text, entry.status, entry.completed]),
      [
        ["Read spec", "completed", true],
        ["Patch provider", "in_progress", false],
        ["Restart daemon", "pending", false],
        ["Skip me", "pending", false],
        ["Broken step", "pending", false],
      ],
    );
  });

  check("update_steps keeps string entries and nested JSON steps verbatim", () => {
    const sent = ['{"title":"Parsed step","status":"done"}', "plain title"];
    const mapped = map("update_steps", { steps: sent });
    assert.deepEqual(mapped.detail.input.steps, sent);
    assert.deepEqual(extractTaskEntries(mapped.name, mapped.detail), [
      { text: "Parsed step", status: "completed", completed: true },
      { text: "plain title", status: "pending", completed: false },
    ]);
  });

  check("update_steps accepts a JSON string payload and a JSON string steps list", () => {
    const stringPayload = map(
      "update_steps",
      '{"steps":[{"title":"One","status":"done"},{"title":"Two","status":"in_progress"}]}',
    );
    assert.equal(stringPayload.name, "update_plan");
    assert.deepEqual(extractTaskEntries(stringPayload.name, stringPayload.detail), [
      { text: "One", status: "completed", completed: true },
      { text: "Two", status: "in_progress", completed: false },
    ]);
    const nestedPayload = map(
      "update_steps",
      '{"steps":"[{\\"title\\":\\"Nested\\",\\"status\\":\\"done\\"}]"}',
    );
    assert.equal(nestedPayload.name, "update_plan");
    assert.equal(nestedPayload.detail.input.steps, JSON.stringify([{ title: "Nested", status: "done" }]));
    assert.deepEqual(extractTaskEntries(nestedPayload.name, nestedPayload.detail), [
      { text: "Nested", status: "completed", completed: true },
    ]);
  });

  check("update_steps with an empty list is a valid clear", () => {
    const mapped = map("update_steps", { steps: [] });
    assert.equal(mapped.name, "update_plan");
    assert.deepEqual(mapped.detail.input, { plan: [], steps: [] });
    assert.deepEqual(extractTaskEntries(mapped.name, mapped.detail), []);
  });

  check("update_steps keeps unknown agy statuses non-completed", () => {
    const mapped = map("update_steps", {
      steps: [
        { title: "a", status: "queued" },
        { title: "b" },
        { title: "c", status: "SKIPPED" },
      ],
    });
    assert.deepEqual(
      mapped.detail.input.plan.map((entry) => entry.status),
      ["pending", "pending", "pending"],
    );
    assert.deepEqual(mapped.detail.input.steps, [
      { title: "a", status: "queued" },
      { title: "b" },
      { title: "c", status: "SKIPPED" },
    ]);
  });

  check("update_steps without a steps list is left untouched", () => {
    for (const input of [null, "not json", { steps: 42 }, {}, { steps: "nope" }]) {
      const mapped = mapToolCall(makeCall("update_steps", input), context);
      assert.equal(mapped.name, "update_steps", `input ${JSON.stringify(input)} must not be renamed`);
      assert.equal(mapped.detail, undefined);
    }
  });

  check("update_plan input tolerates the extra steps key (zod strip, not strict)", () => {
    const input = { plan: [{ step: "a", status: "completed" }], steps: [{ title: "a", status: "completed" }] };
    const parsed = updatePlanSchema.safeParse(input);
    assert.equal(parsed.success, true);
    assert.deepEqual(Object.keys(parsed.data), ["plan"]);
  });

  check("invoke_subagent becomes a sub_agent row with its child session", () => {
    const mapped = map(
      "invoke_subagent",
      { TypeName: "researcher", Role: "Find the docs", Prompt: "Search the repo\nfor the API" },
      {
        output:
          '{"status":"started","conversationId":"3f1c2d90-1111-4222-8333-944455556666"}',
      },
    );
    assert.deepEqual(mapped.detail, {
      type: "sub_agent",
      subAgentType: "researcher",
      description: "Find the docs",
      childSessionId: "3f1c2d90-1111-4222-8333-944455556666",
      log: "Search the repo\nfor the API",
    });
    assert.equal(mapped.name, "invoke_subagent");
  });

  check("invoke_subagent falls back to the prompt and omits a missing child session", () => {
    const mapped = map("invoke_subagent", { TypeName: "worker", Prompt: "\n  Finish the port  \n" });
    assert.equal(mapped.detail.description, "Finish the port");
    assert.equal("childSessionId" in mapped.detail, false);
    assert.equal(mapped.detail.log, "\n  Finish the port  \n");
  });

  check("invoke_subagent without a payload is left untouched", () => {
    const mapped = mapToolCall(makeCall("invoke_subagent", "nope"), context);
    assert.equal(mapped.name, "invoke_subagent");
    assert.equal(mapped.detail, undefined);
  });

  check("manage_task becomes a wrench row", () => {
    const mapped = map("manage_task", { Action: "status", TaskId: "task-1" }, { output: "running\n" });
    assert.deepEqual(mapped.detail, {
      type: "plain_text",
      icon: "wrench",
      label: "Manage Task",
      text: "status · task-1\nrunning",
    });
  });

  check("send_message becomes a bot row with a short recipient", () => {
    const mapped = map("send_message", {
      Recipient: "9f8e7d6c5b4a3210",
      Message: "Build is green\nall suites pass",
    });
    assert.deepEqual(mapped.detail, {
      type: "plain_text",
      icon: "bot",
      label: "Send Message (9f8e7d6c)",
      text: "Build is green\nall suites pass",
    });
  });

  check("send_message without a recipient still renders", () => {
    const mapped = map("send_message", { Message: "hi" });
    assert.equal(mapped.detail.label, "Send Message");
    assert.equal(mapped.detail.text, "hi");
  });

  check("schedule becomes a sparkles row", () => {
    const mapped = map("schedule", {
      CronExpression: "*/5 * * * *",
      DurationSeconds: 60,
      Prompt: "check the build",
    });
    assert.deepEqual(mapped.detail, {
      type: "plain_text",
      icon: "sparkles",
      label: "Schedule",
      text: "cron */5 * * * * · 60s\ncheck the build",
    });
  });

  check("call_mcp_tool becomes a qualified MCP call, not a shell command", () => {
    const mapped = map(
      "call_mcp_tool",
      { ServerName: "github", ToolName: "search", Arguments: { q: "repo" } },
      { output: '{"ok":true}' },
    );
    assert.equal(mapped.name, "github.search");
    assert.deepEqual(mapped.detail, { type: "unknown", input: { q: "repo" }, output: '{"ok":true}' });
  });

  check("call_mcp_tool preserves stringified arguments", () => {
    const mapped = map("call_mcp_tool", {
      ServerName: "docs",
      ToolName: "query",
      Arguments: '{"term":"zod strip"}',
    });
    assert.equal(mapped.name, "docs.query");
    assert.equal(mapped.detail.input, '{"term":"zod strip"}');
  });

  check("call_mcp_tool preserves array, scalar and plain-string arguments", () => {
    const arrayArgs = map("call_mcp_tool", {
      ServerName: "s",
      ToolName: "t",
      Arguments: [{ id: 1 }, "two"],
    });
    assert.deepEqual(arrayArgs.detail.input, [{ id: 1 }, "two"]);
    const scalarArgs = map("call_mcp_tool", { ServerName: "s", ToolName: "t", Arguments: 42 });
    assert.equal(scalarArgs.detail.input, 42);
    const stringArgs = map("call_mcp_tool", { ServerName: "s", ToolName: "t", Arguments: "raw text" });
    assert.equal(stringArgs.detail.input, "raw text");
    const absentArgs = map("call_mcp_tool", { ServerName: "s", ToolName: "t" });
    assert.deepEqual(absentArgs.detail.input, {});
  });

  check("call_mcp_tool without server or tool is left untouched", () => {
    const mapped = mapToolCall(makeCall("call_mcp_tool", { Arguments: {} }), context);
    assert.equal(mapped.name, "call_mcp_tool");
    assert.equal(mapped.detail, undefined);
  });

  check("native mappings are unchanged", () => {
    assert.deepEqual(map("run_command", { CommandLine: "ls" }, { output: { output: "a\n", exit_code: 0 } }).detail, {
      type: "shell",
      command: "ls",
      output: "a\n",
      exitCode: 0,
    });
    assert.deepEqual(map("write_file", { Path: "a.txt", Content: "x" }).detail, {
      type: "write",
      filePath: "a.txt",
      content: "x",
    });
    assert.deepEqual(map("search_web", { query: "paseo" }).detail, {
      type: "search",
      toolName: "web_search",
      query: "paseo",
    });
    assert.deepEqual(
      map("read_file", { Path: "src/a.ts", StartLine: 10, EndLine: 19 }, { kind: "read" }).detail,
      { type: "read", filePath: "src/a.ts", offset: 10, limit: 10 },
    );
  });

  check("mcp_ wire tools keep their server qualification", () => {
    const mapped = mapWith(
      "mcp_github_create_issue",
      { toolSummary: "drop", title: "bug" },
      ["github"],
    );
    assert.equal(mapped.name, "github.create_issue");
    assert.deepEqual(mapped.detail, { type: "unknown", input: { title: "bug" }, output: null });
    assert.equal(mapWith("mcp_paseo_status", {}, ["github"]).name, "paseo.status");
  });

  check("unrelated tools pass through untouched", () => {
    const call = makeCall("browser_open", { Url: "https://example.com" });
    assert.equal(mapToolCall(call, context), call);
  });

  console.log(
    failures.length === 0
      ? `\n${checks} checks passed`
      : `\n${checks - failures.length}/${checks} passed, failed: ${failures.join(", ")}`,
  );
  return failures.length === 0 ? 0 : 1;
}
