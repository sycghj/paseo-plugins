/**
 * AGY (antigravity-provider) 的编排工具——`invoke_subagent`、`manage_task`、`send_message`、`schedule`、`call_mcp_tool`——
 * 在宿主里没有专属 detail 类型：历史记录里它们是 `{ type: "unknown", input: { PascalCase… } }`，`call_mcp_tool` 甚至被
 * 记成 `{ type: "shell", command: "MCP Tool pi_list" }`。这里只做纯数据解析与摘要，供行头（shared/presentation.ts）
 * 与详情视图（client/agy.tsx）共用，不依赖 react-native。
 *
 * 计划类工具（`update_steps`）不在这里：见 shared/presentation.ts 的 agyStepsModel。
 */
export type AgyToolKind = "subagent" | "manage_task" | "send_message" | "schedule" | "mcp_call";

const AGY_TOOL_KINDS: Readonly<Record<string, AgyToolKind>> = {
  invoke_subagent: "subagent",
  manage_task: "manage_task",
  send_message: "send_message",
  schedule: "schedule",
  call_mcp_tool: "mcp_call",
};

/** 工具名 → AGY 工具种类；其它工具返回 null（不改变它们的既有渲染）。 */
export function agyToolKind(toolName: string): AgyToolKind | null {
  const leaf = toolName.trim().toLowerCase().replace(/^(?:functions|tools)\./, "");
  return Object.prototype.hasOwnProperty.call(AGY_TOOL_KINDS, leaf) ? AGY_TOOL_KINDS[leaf]! : null;
}

const MAX_EMBEDDED_CHARS = 100_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text.startsWith("{") || text.length > MAX_EMBEDDED_CHARS) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      return asRecord(parsed);
    } catch {
      return null;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function textField(record: Record<string, unknown> | null, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** 一行、至多 `maxLength` 字符：摘要从不换行。 */
export function agyOneLine(value: string, maxLength = 180): string | undefined {
  const line = value.replace(/\s+/g, " ").trim();
  if (!line) return undefined;
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

/** 首个非空行（换行与多段 Markdown 都按行切）。 */
export function agyFirstLine(value: string | undefined, maxLength = 180): string | undefined {
  if (!value) return undefined;
  const line = value.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0);
  return line ? agyOneLine(line, maxLength) : undefined;
}

/** 短 ID：任务 ID 取最后一段（`…/task-6227`），UUID 取前 8 位。 */
export function agyShortId(value: string | undefined, length = 8): string | undefined {
  const id = value?.trim();
  if (!id) return undefined;
  if (id.includes("/")) return id.slice(id.lastIndexOf("/") + 1);
  return id.length > length ? id.slice(0, length) : id;
}

function joinParts(parts: Array<string | undefined>): string | undefined {
  const kept = parts.filter((part): part is string => Boolean(part));
  return kept.length > 0 ? kept.join(" · ") : undefined;
}

/** AGY 的调用结果：字符串本体，或信封里的 text/message/output。 */
export function agyResultText(output: unknown): string | undefined {
  if (output === null || output === undefined) return undefined;
  const direct = typeof output === "string" ? output : null;
  if (direct !== null) return direct.trim() ? direct : undefined;
  const record = asRecord(output);
  if (!record) return undefined;
  const nested = textField(record, "text") ?? textField(record, "message") ?? textField(record, "output");
  if (nested) return nested;
  const content = record.content;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part === "string" ? part : textField(asRecord(part), "text")))
      .filter((part): part is string => Boolean(part))
      .join("\n");
    return joined.trim() ? joined : undefined;
  }
  return undefined;
}

export interface AgySubagentInput {
  typeName?: string;
  role?: string;
  prompt?: string;
  model?: string;
}

export function parseAgySubagentInput(input: unknown): AgySubagentInput {
  const record = asRecord(input);
  const typeName = textField(record, "TypeName") ?? textField(record, "typeName");
  const role = textField(record, "Role") ?? textField(record, "role");
  const prompt = textField(record, "Prompt") ?? textField(record, "prompt");
  const model = textField(record, "Model") ?? textField(record, "model");
  return {
    ...(typeName ? { typeName } : {}),
    ...(role ? { role } : {}),
    ...(prompt ? { prompt } : {}),
    ...(model ? { model } : {}),
  };
}

const CONVERSATION_ID = /"conversationId"\s*:\s*"([^"\\]{4,128})"/;

/** 子 Agent 的 conversationId：宿主把它放在结果 JSON 里（历史记录常常整个结果为空）。 */
export function agyConversationId(output: unknown): string | undefined {
  if (output === null || output === undefined) return undefined;
  let text: string;
  if (typeof output === "string") {
    text = output;
  } else {
    try {
      text = JSON.stringify(output) ?? "";
    } catch {
      return undefined;
    }
  }
  if (!text) return undefined;
  return CONVERSATION_ID.exec(text.slice(0, MAX_EMBEDDED_CHARS))?.[1];
}

/** 行头摘要：`[TypeName] Role`，角色为空时用提示词首行。 */
export function agySubagentSummary(input: unknown): string | undefined {
  const parsed = parseAgySubagentInput(input);
  const head = parsed.typeName ? `[${parsed.typeName}]` : undefined;
  return [head, agyFirstLine(parsed.role ?? parsed.prompt)].filter(Boolean).join(" ") || undefined;
}

export interface AgyManageTaskInput {
  action?: string;
  taskId?: string;
  taskInput?: unknown;
}

export function parseAgyManageTaskInput(input: unknown): AgyManageTaskInput {
  const record = asRecord(input);
  const action = textField(record, "Action") ?? textField(record, "action");
  const taskId = textField(record, "TaskId") ?? textField(record, "taskId");
  const taskInput = record?.Input ?? record?.input;
  return {
    ...(action ? { action } : {}),
    ...(taskId ? { taskId } : {}),
    ...(taskInput === undefined ? {} : { taskInput }),
  };
}

/** 行头摘要：`status · task-6202`。 */
export function agyManageTaskSummary(input: unknown): string | undefined {
  const parsed = parseAgyManageTaskInput(input);
  return joinParts([parsed.action, agyShortId(parsed.taskId)]);
}

export interface AgySendMessageInput {
  recipient?: string;
  message?: string;
}

export function parseAgySendMessageInput(input: unknown): AgySendMessageInput {
  const record = asRecord(input);
  const recipient = textField(record, "Recipient") ?? textField(record, "recipient");
  const message = textField(record, "Message") ?? textField(record, "message");
  return {
    ...(recipient ? { recipient } : {}),
    ...(message ? { message } : {}),
  };
}

/** 行头摘要：`aa64709a · 消息首行`。 */
export function agySendMessageSummary(input: unknown): string | undefined {
  const parsed = parseAgySendMessageInput(input);
  return joinParts([agyShortId(parsed.recipient), agyFirstLine(parsed.message)]);
}

export interface AgyScheduleInput {
  cronExpression?: string;
  durationSeconds?: number;
  maxIterations?: number;
  prompt?: string;
  daemon?: boolean;
}

function numberField(record: Record<string, unknown> | null, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function parseAgyScheduleInput(input: unknown): AgyScheduleInput {
  const record = asRecord(input);
  const cronExpression = textField(record, "CronExpression") ?? textField(record, "cronExpression");
  const durationSeconds = numberField(record, "DurationSeconds") ?? numberField(record, "durationSeconds");
  const maxIterations = numberField(record, "MaxIterations") ?? numberField(record, "maxIterations");
  const prompt = textField(record, "Prompt") ?? textField(record, "prompt");
  const daemon = record?.IsDaemon ?? record?.isDaemon;
  return {
    ...(cronExpression ? { cronExpression } : {}),
    ...(durationSeconds === undefined ? {} : { durationSeconds }),
    ...(maxIterations === undefined ? {} : { maxIterations }),
    ...(prompt ? { prompt } : {}),
    ...(typeof daemon === "boolean" ? { daemon } : {}),
  };
}

/** 行头摘要：`0 10,15 * * * · 600s · 提示词首行`。 */
export function agyScheduleSummary(input: unknown): string | undefined {
  const parsed = parseAgyScheduleInput(input);
  return joinParts([
    parsed.cronExpression,
    parsed.durationSeconds === undefined ? undefined : `${parsed.durationSeconds}s`,
    agyFirstLine(parsed.prompt),
  ]);
}

export interface AgyMcpCall {
  server?: string;
  tool: string;
  args?: unknown;
  /** 参数未知：宿主只留下了 `MCP Tool <工具>` 这类命令行文本。 */
  argsUnknown?: boolean;
}

/** 宿主写下的 `MCP Tool pi_list` / `MCP Tool paseo.list_agents`。 */
function mcpCallFromCommand(command: string): AgyMcpCall | null {
  const match = /^mcp\s+tool\s+(.+)$/i.exec(command.trim());
  const target = match?.[1]?.trim();
  if (!target) return null;
  const dot = target.lastIndexOf(".");
  if (dot > 0 && dot < target.length - 1) {
    return { server: target.slice(0, dot), tool: target.slice(dot + 1), argsUnknown: true };
  }
  return { tool: target, argsUnknown: true };
}

/**
 * `server.tool` 名字（provider 补丁把 `call_mcp_tool` 改写成这个名字）。
 * `functions.`/`tools.` 是别的宿主的工具前缀，`paseo.` 是 Paseo 自带工具（有自己的卡片），都不算 MCP 服务器。
 */
function dottedParts(toolName: string): [string, string] | null {
  const name = toolName.trim();
  if (!name || name.includes("__") || /\s/.test(name)) return null;
  const dot = name.indexOf(".");
  if (dot <= 0 || dot !== name.lastIndexOf(".") || dot === name.length - 1) return null;
  const server = name.slice(0, dot).toLowerCase();
  if (server === "functions" || server === "tools" || server === "paseo" || server.startsWith("paseo_")) return null;
  return [name.slice(0, dot), name.slice(dot + 1)];
}

/**
 * 一次 MCP 调用的服务器/工具/参数，三种记录形态都认：
 * 1. 历史记录：`name: "call_mcp_tool"` + `{ type: "shell", command: "MCP Tool pi_list" }`（只有工具名，没有参数）；
 * 2. 原始 ACP：`name: "call_mcp_tool"` + `{ type: "unknown", input: { ServerName, ToolName, Arguments } }`；
 * 3. provider 补丁：`name: "pi.pi_list"` + `{ type: "unknown", input: <Arguments> }`。
 * `paseo.*`（Paseo 自带工具）不在这里，它们有自己的卡片。
 */
export function agyMcpCall(
  toolName: string,
  detail: { type?: unknown; command?: unknown; input?: unknown } | null | undefined,
): AgyMcpCall | null {
  if (!detail) return null;
  if (agyToolKind(toolName) === "mcp_call") {
    if (detail.type === "shell") {
      return typeof detail.command === "string" ? mcpCallFromCommand(detail.command) : null;
    }
    const record = asRecord(detail.input);
    const tool = textField(record, "ToolName") ?? textField(record, "toolName");
    if (!record || !tool) return null;
    const server = textField(record, "ServerName") ?? textField(record, "serverName");
    const args = record.Arguments ?? record.arguments;
    return {
      ...(server ? { server } : {}),
      tool,
      ...(args === undefined ? { argsUnknown: true } : { args }),
    };
  }
  if (detail.type !== "unknown") return null;
  const parts = dottedParts(toolName);
  if (!parts) return null;
  return { server: parts[0], tool: parts[1], ...(detail.input === undefined ? { argsUnknown: true } : { args: detail.input }) };
}

/** 行头摘要：`paseo / list_agents`，没有服务器名时只有工具名。 */
export function agyMcpSummary(call: AgyMcpCall): string | undefined {
  const name = call.server ? call.server + " / " + call.tool : call.tool;
  const record = asRecord(call.args);
  const args = record ? Object.keys(record).slice(0, 2).map(key => {
    const v = record[key];
    return typeof v === "object" ? key : key + "=" + (agyOneLine(String(v).slice(0, 48), 32) ?? "");
  }).join(", ") : typeof call.args === "string" ? agyFirstLine(call.args, 50) : undefined;
  return joinParts([name, args]);
}
