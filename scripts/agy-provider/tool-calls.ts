import type { AcpToolCallSnapshot, AcpTransformer } from "@getpaseo/plugin/server/acp";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";
import { z } from "zod";

const shellInput = z.object({ CommandLine: z.string() });
const shellOutput = z.object({
  output: z.string().optional(),
  exit_code: z.number().nullable().optional(),
});
const fileRead = z.object({
  Path: z.string().optional(),
  StartLine: z.int().positive().optional(),
  EndLine: z.int().positive().optional(),
});
const fileWrite = z.object({ Path: z.string(), Content: z.string().optional() });
const webSearch = z.object({ query: z.string() });

// ACP detail input and output are wire JSON; @getpaseo/protocol exports the same shape as JsonValue.
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// agy orchestrates through PascalCase tools whose payloads Paseo has no mapping for yet, so they
// arrive on the timeline as bare "unknown" details. Each shape is normalized here instead.
const textField = z.union([z.string(), z.number()]).optional();
const agySubagent = z.object({ TypeName: textField, Role: textField, Prompt: textField });
const agyManageTask = z.object({
  Action: textField,
  TaskId: textField,
  Input: z.unknown().optional(),
});
const agySendMessage = z.object({ Recipient: textField, Message: textField });
const agySchedule = z.object({
  CronExpression: textField,
  DurationSeconds: textField,
  Prompt: textField,
});
const agyCallMcpTool = z.object({
  ServerName: textField,
  ToolName: textField,
  Arguments: z.unknown().optional(),
});

export const mapToolCall: NonNullable<AcpTransformer["toolCall"]> = (call, context) => {
  if (call.name?.startsWith("mcp_")) {
    return mapMcpCall(call, call.name, context.mcpServerNames ?? []);
  }
  const orchestration = mapAgyOrchestration(call);
  if (orchestration) return orchestration;
  const detail = mapNativeDetail(call);
  return detail ? { ...call, detail } : call;
};

/**
 * Tasks, subagents, background tasks and messages, the way agy reports them. A payload that does
 * not parse is left untouched so a provider change degrades to the previous behavior, not to an
 * empty row.
 */
function mapAgyOrchestration(call: AcpToolCallSnapshot): AcpToolCallSnapshot | undefined {
  switch (call.name) {
    // agy tracks progress in update_steps with { title, status } entries. Paseo builds its native
    // task list (and the task capsule above the composer) only from an "unknown" detail whose input
    // parses as update_plan's { plan: [{ step, status }] }, so the call is renamed and normalized.
    // The steps agy sent stay verbatim under input.steps (skipped and failed included) for display;
    // zod strips that extra key while extracting the plan. An empty list is a valid clear.
    case "update_steps": {
      const steps = rawSteps(call.input);
      if (!steps) return undefined;
      const plan = steps
        .map(stepOf)
        .map((step) => ({ step: step.title, status: step.status }))
        .filter((entry) => entry.step.length > 0);
      const detail: ProviderToolCallDetail = {
        type: "unknown",
        input: { plan, steps: (asObject(call.input) as Record<string, Json>).steps },
        output: call.output,
      };
      return { ...call, name: "update_plan", detail };
    }
    case "invoke_subagent": {
      const input = agySubagent.safeParse(asObject(call.input)).data;
      if (!input) return undefined;
      const subAgentType = text(input.TypeName);
      const prompt = typeof input.Prompt === "string" ? input.Prompt : undefined;
      const description = text(input.Role) ?? firstLine(prompt);
      if (!subAgentType && !description) return undefined;
      const childSessionId = conversationId(call.output);
      const detail: ProviderToolCallDetail = {
        type: "sub_agent",
        ...(subAgentType ? { subAgentType } : {}),
        ...(description ? { description } : {}),
        ...(childSessionId ? { childSessionId } : {}),
        log: prompt ?? "",
      };
      return { ...call, detail };
    }
    case "manage_task": {
      const input = agyManageTask.safeParse(asObject(call.input)).data;
      if (!input) return undefined;
      const headline = join(" · ", text(input.Action), text(input.TaskId));
      if (!headline) return undefined;
      return {
        ...call,
        detail: {
          type: "plain_text",
          icon: "wrench",
          label: "Manage Task",
          text: join("\n", headline, outputLine(call.output)),
        },
      };
    }
    case "send_message": {
      const input = agySendMessage.safeParse(asObject(call.input)).data;
      if (!input) return undefined;
      const recipient = text(input.Recipient);
      const message = typeof input.Message === "string" ? input.Message : undefined;
      if (!recipient && !message) return undefined;
      return {
        ...call,
        detail: {
          type: "plain_text",
          icon: "bot",
          label: recipient ? `Send Message (${recipient.slice(0, 8)})` : "Send Message",
          text: message ?? "",
        },
      };
    }
    case "schedule": {
      const input = agySchedule.safeParse(asObject(call.input)).data;
      if (!input) return undefined;
      const cron = text(input.CronExpression);
      const duration = text(input.DurationSeconds);
      const prompt = text(input.Prompt);
      if (!cron && !duration && !prompt) return undefined;
      return {
        ...call,
        detail: {
          type: "plain_text",
          icon: "sparkles",
          label: "Schedule",
          text: join("\n", join(" · ", cron && `cron ${cron}`, duration && `${duration}s`), prompt),
        },
      };
    }
    // agy exposes MCP calls as a tool of its own, so they used to be reported as a shell command
    // named "MCP Tool ...". Qualify the name like the mcp_* wire tools and pass the arguments on.
    case "call_mcp_tool": {
      const input = agyCallMcpTool.safeParse(asObject(call.input)).data;
      if (!input) return undefined;
      const server = text(input.ServerName);
      const tool = text(input.ToolName);
      if (!server || !tool) return undefined;
      const name = `${server}.${tool}`;
      // Arguments reach Paseo as sent: an object, an array, a scalar or a JSON string of any of them.
      const detail: ProviderToolCallDetail = {
        type: "unknown",
        input: (input.Arguments ?? {}) as Json,
        output: call.output,
      };
      return { ...call, name, detail };
    }
  }
  return undefined;
}

function mapNativeDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  switch (call.name) {
    case "run_command": {
      const input = shellInput.safeParse(call.input).data;
      if (!input) break;
      const output = shellOutput.safeParse(call.output).data;
      return {
        type: "shell",
        command: input.CommandLine,
        output: output?.output,
        exitCode: output?.exit_code,
      };
    }
    case "write_file": {
      const input = fileWrite.safeParse(call.input).data;
      if (input) return { type: "write", filePath: input.Path, content: input.Content };
      break;
    }
    case "search_web": {
      const input = webSearch.safeParse(call.input).data;
      if (input) return { type: "search", toolName: "web_search", query: input.query };
      break;
    }
  }
  if (call.kind !== "read") return undefined;
  const input = fileRead.safeParse(call.input).data;
  const filePath = call.locations[0] ?? input?.Path;
  if (!filePath) return undefined;
  const { StartLine: offset, EndLine: end } = input ?? {};
  return {
    type: "read",
    filePath,
    offset,
    limit:
      offset !== undefined && end !== undefined && end >= offset ? end - offset + 1 : undefined,
  };
}

/** agy sometimes stringifies a payload; parse it, and let a plain string fall through as-is. */
function asObject(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function isRecord(value: unknown): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The steps list exactly as agy sent it: statuses untouched, string entries untouched. */
function rawSteps(input: unknown): Json[] | undefined {
  const payload = asObject(input);
  if (!isRecord(payload)) return undefined;
  const steps = asObject(payload.steps);
  return Array.isArray(steps) ? steps : undefined;
}

/** One step for the plan: an object, or a string that may itself hold JSON. */
function stepOf(step: Json): { title: string; status: "pending" | "in_progress" | "completed" } {
  const value = asObject(step);
  if (!isRecord(value)) return { title: text(value) ?? "", status: "pending" };
  const title = text(value.title) ?? text(value.step) ?? text(value.content) ?? text(value.text);
  return { title: title ?? "", status: todoStatus(text(value.status)) };
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const trimmed = String(value).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function firstLine(value: string | undefined): string | undefined {
  return value
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
}

function outputLine(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  return firstLine(typeof output === "string" ? output : JSON.stringify(output));
}

function join(separator: string, ...parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => Boolean(part)).join(separator);
}

/** Paseo's task list knows three statuses; agy also reports skipped and failed. */
function todoStatus(status: string | undefined): "pending" | "in_progress" | "completed" {
  switch (status?.toLowerCase()) {
    case "done":
    case "completed":
      return "completed";
    case "in_progress":
      return "in_progress";
    default:
      return "pending";
  }
}

function conversationId(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  const serialized = typeof output === "string" ? output : JSON.stringify(output);
  return /"conversationId"\s*:\s*"([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})"/i.exec(serialized)?.[1];
}

function mapMcpCall(
  call: AcpToolCallSnapshot,
  wireName: string,
  serverNames: readonly string[],
): AcpToolCallSnapshot {
  const qualifiedName = wireName.slice("mcp_".length);
  // The wire uses the same separator inside names and between the server and tool.
  // Paseo's own server can also appear when replaying with MCP disabled.
  const matchingServers = [...new Set([...serverNames, "paseo"])].filter((name) =>
    qualifiedName.startsWith(`${name}_`),
  );
  const server = matchingServers.length === 1 ? matchingServers[0] : undefined;
  let input = call.input;
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const { toolSummary: _summary, ...args } = input;
    input = args;
  }
  return {
    ...call,
    name: server ? `${server}.${qualifiedName.slice(server.length + 1)}` : wireName,
    detail: { type: "unknown", input, output: call.output },
  };
}
