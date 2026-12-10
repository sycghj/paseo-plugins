import { describe, expect, it } from "vitest";
import {
  agyConversationId,
  agyFirstLine,
  agyManageTaskSummary,
  agyMcpCall,
  agyMcpSummary,
  agyResultText,
  agyScheduleSummary,
  agySendMessageSummary,
  agyShortId,
  agySubagentSummary,
  agyToolKind,
  parseAgyManageTaskInput,
  parseAgyScheduleInput,
  parseAgySendMessageInput,
  parseAgySubagentInput,
} from "./agy";
import { resolveToolCallPresentation, toolCallHasBody } from "./presentation";
import { lookFor, zh } from "./vivid-model";

describe("AGY tool names", () => {
  it("recognises the five orchestration tools, whatever their case or host prefix", () => {
    expect(agyToolKind("invoke_subagent")).toBe("subagent");
    expect(agyToolKind(" manage_task ")).toBe("manage_task");
    expect(agyToolKind("SEND_MESSAGE")).toBe("send_message");
    expect(agyToolKind("functions.schedule")).toBe("schedule");
    expect(agyToolKind("tools.call_mcp_tool")).toBe("mcp_call");
  });

  it("leaves every other tool alone", () => {
    expect(agyToolKind("update_steps")).toBeNull();
    expect(agyToolKind("run_command")).toBeNull();
    expect(agyToolKind("paseo.list_agents")).toBeNull();
    expect(agyToolKind("")).toBeNull();
  });
});

describe("invoke_subagent", () => {
  const input = {
    Model: "inherit",
    TypeName: "researcher",
    Role: "read the chunk",
    Prompt: "Read the file thoroughly.\nThen rank the tasks.",
  };

  it("reads the PascalCase arguments, and the same arguments as JSON text", () => {
    expect(parseAgySubagentInput(input)).toEqual({
      typeName: "researcher",
      role: "read the chunk",
      prompt: input.Prompt,
      model: "inherit",
    });
    expect(parseAgySubagentInput(JSON.stringify(input)).typeName).toBe("researcher");
  });

  it("summarises as [type] role, falling back to the first prompt line", () => {
    expect(agySubagentSummary(input)).toBe("[researcher] read the chunk");
    expect(agySubagentSummary({ ...input, Role: "" })).toBe("[researcher] Read the file thoroughly.");
    expect(agySubagentSummary({})).toBeUndefined();
  });

  it("finds the conversation id in the result when the host kept one", () => {
    expect(agyConversationId('{"conversationId":"5f0d1f0e-1c2b-4c33-9d68-4b4d5f1f4b1a"}')).toBe(
      "5f0d1f0e-1c2b-4c33-9d68-4b4d5f1f4b1a",
    );
    expect(agyConversationId({ result: { conversationId: "abc-123-def" } })).toBe("abc-123-def");
    expect(agyConversationId(null)).toBeUndefined();
    expect(agyConversationId("no id here")).toBeUndefined();
  });

  it("renders a row with the agent category and a subagent label", () => {
    const presentation = resolveToolCallPresentation({ name: "invoke_subagent", detail: { type: "unknown", input, output: null } });
    expect(presentation).toMatchObject({ category: "agent", label: "Agent Task", summary: "[researcher] read the chunk" });
    expect(zh(presentation.label)).toBe("子 Agent");
  });
});

describe("manage_task", () => {
  it("summarises as action · short task id", () => {
    const input = { Action: "kill", TaskId: "0b4e247e-530d-428f-97a9-094636f82698/task-6227" };
    expect(parseAgyManageTaskInput(input)).toEqual({ action: "kill", taskId: input.TaskId });
    expect(agyManageTaskSummary(input)).toBe("kill · task-6227");
  });

  it("keeps list-only calls short and tolerates a missing task id", () => {
    expect(agyManageTaskSummary({ Action: "list" })).toBe("list");
    expect(agyManageTaskSummary({ TaskId: "task-1" })).toBe("task-1");
    expect(agyManageTaskSummary(null)).toBeUndefined();
  });

  it("keeps the free-form Input when a call carries one", () => {
    expect(parseAgyManageTaskInput({ Action: "launch", Input: { prompt: "go" } })).toEqual({
      action: "launch",
      taskInput: { prompt: "go" },
    });
  });
});

describe("send_message", () => {
  const input = { Recipient: "aa64709a-42ef-461a-832e-1e52deacfba9", Message: "Please check module 2907.\nSecond line." };

  it("summarises as recipient short id · first line", () => {
    expect(parseAgySendMessageInput(input)).toEqual({ recipient: input.Recipient, message: input.Message });
    expect(agySendMessageSummary(input)).toBe("aa64709a · Please check module 2907.");
  });

  it("keeps a long message to one bounded line", () => {
    const summary = agySendMessageSummary({ Message: "x".repeat(500) }) ?? "";
    expect(summary.length).toBeLessThanOrEqual(180);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("renders as a communication row with the message label", () => {
    const presentation = resolveToolCallPresentation({ name: "send_message", detail: { type: "unknown", input, output: null } });
    expect(presentation).toMatchObject({ category: "communication", label: "Send Message", summary: "aa64709a · Please check module 2907." });
    expect(zh(presentation.label)).toBe("发送消息");
  });
});

describe("schedule", () => {
  const input = {
    CronExpression: "0 10,15,20,22 * * *",
    DurationSeconds: 600,
    MaxIterations: 12,
    IsDaemon: true,
    Prompt: "Inspect the VPS.\nReport the loss rate.",
  };

  it("reads cron, duration, iterations and daemon mode", () => {
    expect(parseAgyScheduleInput(input)).toEqual({
      cronExpression: "0 10,15,20,22 * * *",
      durationSeconds: 600,
      maxIterations: 12,
      prompt: input.Prompt,
      daemon: true,
    });
  });

  it("summarises as cron · duration · prompt first line", () => {
    expect(agyScheduleSummary(input)).toBe("0 10,15,20,22 * * * · 600s · Inspect the VPS.");
    expect(agyScheduleSummary({ CronExpression: "*/5 * * * *" })).toBe("*/5 * * * *");
  });

  it("renders as a plan row", () => {
    const presentation = resolveToolCallPresentation({ name: "schedule", detail: { type: "unknown", input, output: null } });
    expect(presentation).toMatchObject({ category: "plan", label: "Schedule" });
    expect(zh(presentation.label)).toBe("定时任务");
  });
});

describe("call_mcp_tool", () => {
  it("reads the raw ACP arguments", () => {
    const detail = { type: "unknown", input: { ServerName: "paseo", ToolName: "get_agent_status", Arguments: { agentId: "a1" } } };
    expect(agyMcpCall("call_mcp_tool", detail)).toEqual({ server: "paseo", tool: "get_agent_status", args: { agentId: "a1" } });
    expect(agyMcpSummary(agyMcpCall("call_mcp_tool", detail)!)).toBe("paseo / get_agent_status · agentId=a1");
  });

  it("recovers a history row the host stored as a shell command with no arguments", () => {
    const detail = { type: "shell", command: "MCP Tool pi_list", output: "[]" };
    expect(agyMcpCall("call_mcp_tool", detail)).toEqual({ tool: "pi_list", argsUnknown: true });
    expect(agyMcpSummary(agyMcpCall("call_mcp_tool", detail)!)).toBe("pi_list");
  });

  it("splits a server from the command text when the host kept one", () => {
    expect(agyMcpCall("call_mcp_tool", { type: "shell", command: "MCP Tool paseo.get_agent_activity" })).toEqual({
      server: "paseo",
      tool: "get_agent_activity",
      argsUnknown: true,
    });
  });

  it("reads the provider-mapped form: name server.tool, arguments as the input", () => {
    expect(agyMcpCall("pi.list_agents", { type: "unknown", input: { limit: 5 } })).toEqual({
      server: "pi",
      tool: "list_agents",
      args: { limit: 5 },
    });
    expect(agyMcpCall("pi.list_agents", { type: "unknown" })).toEqual({ server: "pi", tool: "list_agents", argsUnknown: true });
  });

  it("does not claim Paseo's own tools, host prefixes or names without a server", () => {
    expect(agyMcpCall("paseo.list_agents", { type: "unknown", input: {} })).toBeNull();
    expect(agyMcpCall("functions.update_plan", { type: "unknown", input: {} })).toBeNull();
    expect(agyMcpCall("tools.call_mcp_tool", { type: "unknown", input: { ToolName: "x" } })).toMatchObject({ tool: "x" });
    expect(agyMcpCall("run_command", { type: "unknown", input: {} })).toBeNull();
    expect(agyMcpCall("call_mcp_tool", { type: "shell", command: "ls -la" })).toBeNull();
    expect(agyMcpCall("call_mcp_tool", null)).toBeNull();
  });

  it("renders both record forms as MCP rows, never as shell commands", () => {
    const raw = resolveToolCallPresentation({ name: "call_mcp_tool", detail: { type: "shell", command: "MCP Tool pi_list", output: "[]" } });
    expect(raw).toMatchObject({ category: "mcp", icon: "Plug", label: "MCP", summary: "pi_list" });
    expect(lookFor("call_mcp_tool", { type: "shell" }, raw)).toBe("mcp");

    const mapped = resolveToolCallPresentation({ name: "pi.list_agents", detail: { type: "unknown", input: { limit: 5 }, output: null } });
    expect(mapped).toMatchObject({ label: "MCP", summary: "pi / list_agents · limit=5" });
    expect(zh(mapped.label)).toBe("MCP");
  });

  it("keeps a plain shell command a shell row", () => {
    const shell = resolveToolCallPresentation({ name: "run_command", detail: { type: "shell", command: "ls -la" } });
    expect(shell).toMatchObject({ category: "shell", label: "Shell" });
    expect(lookFor("run_command", { type: "shell" }, shell)).toBe("shell");
  });
});

describe("AGY result text", () => {
  it("reads a string, an envelope and nothing", () => {
    expect(agyResultText("cannot kill task")).toBe("cannot kill task");
    expect(agyResultText({ output: "[]" })).toBe("[]");
    expect(agyResultText({ content: [{ type: "text", text: "line" }] })).toBe("line");
    expect(agyResultText("   ")).toBeUndefined();
    expect(agyResultText(null)).toBeUndefined();
  });
});

describe("AGY row helpers", () => {
  it("cuts ids and lines the same way everywhere", () => {
    expect(agyShortId("0b4e247e-530d-428f/task-6227")).toBe("task-6227");
    expect(agyShortId("aa64709a-42ef-461a-832e-1e52deacfba9")).toBe("aa64709a");
    expect(agyShortId("  ")).toBeUndefined();
    expect(agyFirstLine("\n\n  first  \nsecond")).toBe("first");
  });

  it("gives the body something to show for every AGY row", () => {
    expect(toolCallHasBody("invoke_subagent", { type: "unknown", input: { Prompt: "go" }, output: null }, undefined)).toBe(true);
    expect(toolCallHasBody("call_mcp_tool", { type: "shell", command: "MCP Tool pi_list", output: "[]" }, "pi_list")).toBe(true);
    expect(toolCallHasBody("manage_task", { type: "unknown", input: { Action: "list" }, output: null }, "list")).toBe(true);
  });
});

describe("patched AGY provider details", () => {
  it("keeps the subagent type and role in the header", () => {
    const row = resolveToolCallPresentation({ name: "invoke_subagent", detail: { type: "sub_agent", subAgentType: "reviewer", description: "Check", log: "# Brief" } });
    expect(row).toMatchObject({ category: "agent", summary: "[reviewer] Check" });
  });
  it.each([
    ["manage_task", "Manage Task", "status · task-1\nrunning", "后台任务", "status · task-1"],
    ["send_message", "Send Message (abc12345)", "Hello\nNext", "发送消息", "abc12345 · Hello"],
    ["schedule", "Schedule", "60s\nCheck", "定时任务", "60s Check"],
  ])("keeps a semantic header for %s", (name, label, text, title, summary) => {
    const row = resolveToolCallPresentation({ name, detail: { type: "plain_text", label, text } });
    expect(zh(row.label)).toBe(title);
    expect(row.summary).toBe(summary);
    expect(lookFor(name, { type: "plain_text" }, row)).not.toBe("other");
  });
});
