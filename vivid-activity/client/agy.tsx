import { ReasoningMarkdown } from "./activity-details";
import { t } from "../shared/text";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import React from "react";
import { Text, View } from "react-native";
import type { ActivityStyles } from "./activity";
import { FieldsSection, PaseoCodeBlock, Section } from "./paseo";
import {
  agyConversationId,
  agyResultText,
  parseAgyManageTaskInput,
  parseAgyScheduleInput,
  parseAgySendMessageInput,
  parseAgySubagentInput,
  type AgyMcpCall,
  type AgyToolKind,
} from "../shared/agy";
import {
  formatUnknownValue,
  hasMeaningfulUnknownValue,
  notInHeader,
  type ActivityPalette,
} from "../shared/presentation";

type Theme = PluginTimelineItemProps["theme"];

type DetailProps = {
  input: unknown;
  output: unknown;
  /** 行头摘要：已经在行头出现的值不在正文里重复。 */
  summary?: string;
  theme: Theme;
  palette: ActivityPalette;
  styles: ActivityStyles;
};

/** 按 AGY 工具种类分到各自卡片（`call_mcp_tool` 另有 AgyMcpCallDetail：它的 detail 可能是 shell）。 */
export function AgyToolDetail({ kind, ...rest }: DetailProps & { kind: AgyToolKind }) {
  switch (kind) {
    case "subagent":
      return <AgySubagentDetail {...rest} />;
    case "manage_task":
      return <AgyManageTaskDetail {...rest} />;
    case "send_message":
      return <AgySendMessageDetail {...rest} />;
    case "schedule":
      return <AgyScheduleDetail {...rest} />;
    default:
      return null;
  }
}

/** 一条结果文本（AGY 的结果是纯文本或 null）。 */
function ResultText({ text, styles }: { text: string; styles: ActivityStyles }) {
  return (
    <Section title={t("ui.result")} styles={styles}>
      <Text selectable style={styles.detailText}>
        {text}
      </Text>
    </Section>
  );
}

/** `invoke_subagent`：类型 / 角色 / 模型 / conversationId + 提示词全文。 */
export function AgySubagentDetail({ input, output, theme, palette, styles }: DetailProps) {
  const parsed = parseAgySubagentInput(input);
  const conversationId = agyConversationId(output);
  const result = agyResultText(output);

  return (
    <View style={styles.paseoStack}>
      <FieldsSection
        title={t("ui.task")}
        fields={[
          [t("ui.type"), parsed.typeName],
          [t("ui.role"), parsed.role],
          [t("ui.model"), parsed.model],
          [t("ui.session2"), conversationId],
        ]}
        palette={palette}
        styles={styles}
      />
      {parsed.prompt ? (
        <Section title={t("ui.prompt")} styles={styles}><ReasoningMarkdown text={parsed.prompt} theme={theme} styles={styles} /></Section>
      ) : null}
      {result ? <ResultText text={result} styles={styles} /> : null}
    </View>
  );
}

/** `manage_task`：操作 / 任务 ID / 参数（有才有），以及结果或错误。 */
export function AgyManageTaskDetail({ input, output, summary, theme, palette, styles }: DetailProps) {
  const parsed = parseAgyManageTaskInput(input);
  const taskInput = parsed.taskInput;
  const result = agyResultText(output);

  return (
    <View style={styles.paseoStack}>
      <FieldsSection
        title={t("ui.task")}
        fields={[
          [t("ui.action"), parsed.action],
          [t("ui.id"), notInHeader(parsed.taskId, summary)],
        ]}
        palette={palette}
        styles={styles}
      />
      {hasMeaningfulUnknownValue(taskInput) ? (
        <PaseoCodeBlock code={formatUnknownValue(taskInput)} language="json" label={t("ui.input")} theme={theme} styles={styles} />
      ) : null}
      {result ? <ResultText text={result} styles={styles} /> : null}
    </View>
  );
}

/** `send_message`：接收者 + 消息全文。 */
export function AgySendMessageDetail({ input, output, summary, theme, palette, styles }: DetailProps) {
  const parsed = parseAgySendMessageInput(input);
  const result = agyResultText(output);

  return (
    <View style={styles.paseoStack}>
      <FieldsSection
        title={t("ui.task")}
        fields={[[t("ui.to"), notInHeader(parsed.recipient, summary)]]}
        palette={palette}
        styles={styles}
      />
      {parsed.message ? (
        <Section title={t("ui.message")} styles={styles}><ReasoningMarkdown text={parsed.message} theme={theme} styles={styles} /></Section>
      ) : null}
      {result ? <ResultText text={result} styles={styles} /> : null}
    </View>
  );
}

/** `schedule`：cron / 时长 / 轮数 + 提示词全文。 */
export function AgyScheduleDetail({ input, output, theme, palette, styles }: DetailProps) {
  const parsed = parseAgyScheduleInput(input);
  const result = agyResultText(output);

  return (
    <View style={styles.paseoStack}>
      <FieldsSection
        title={t("ui.schedule")}
        fields={[
          [t("ui.cronExpression"), parsed.cronExpression],
          [t("ui.durationSeconds"), parsed.durationSeconds],
          [t("ui.maximumRuns"), parsed.maxIterations],
          [t("ui.runInBackground"), parsed.daemon],
        ]}
        palette={palette}
        styles={styles}
      />
      {parsed.prompt ? (
        <Section title={t("ui.prompt")} styles={styles}><ReasoningMarkdown text={parsed.prompt} theme={theme} styles={styles} /></Section>
      ) : null}
      {result ? <ResultText text={result} styles={styles} /> : null}
    </View>
  );
}

/**
 * `call_mcp_tool`：服务器 / 工具 / 参数 + 结果。
 * 历史记录里宿主只留下 `MCP Tool pi_list`（没有参数），这时参数一栏写「宿主没有记录参数」而不是倾倒原始 JSON。
 */
export function AgyMcpCallDetail({ call, output, theme, palette, styles }: { call: AgyMcpCall; output: unknown; theme: Theme; palette: ActivityPalette; styles: ActivityStyles }) {
  const result = agyResultText(output);
  return (
    <View style={styles.paseoStack}>
      <FieldsSection
        title={t("ui.mcp")}
        fields={[
          [t("ui.server"), call.server],
          [t("ui.tool"), call.tool],
        ]}
        palette={palette}
        styles={styles}
      />
      {call.argsUnknown ? (
        <Text style={styles.mutedText}>{t("ui.agyArgsMissing")}</Text>
      ) : hasMeaningfulUnknownValue(call.args) ? (
        <PaseoCodeBlock code={formatUnknownValue(call.args)} language="json" label={t("ui.input")} theme={theme} styles={styles} />
      ) : null}
      {result ? <PaseoCodeBlock code={result} language="text" label={t("ui.output")} theme={theme} styles={styles} /> : null}
    </View>
  );
}
