import { joinList } from "../shared/i18n";
import { t } from "../shared/text";
import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/react-native";
import React from "react";
import { Text, View } from "react-native";
import type { ActivityStyles } from "./activity";
import { Section } from "./paseo";
import {
  agyStepsModel,
  isUpdateStepsTool,
  todoTaskLabel,
  todoToolDetailModel,
  type ActivityPalette,
  type AgyStep,
  type AgyStepStatus,
  type TodoToolStatus,
  type TodoToolTask,
} from "../shared/presentation";

type Theme = PluginTimelineItemProps["theme"];

type DetailProps = {
  toolName: string;
  input: unknown;
  output: unknown;
  theme: Theme;
  palette: ActivityPalette;
  styles: ActivityStyles;
};

const STATUS_ICONS: Record<TodoToolStatus, string> = {
  completed: "CircleCheck",
  in_progress: "LoaderCircle",
  pending: "Circle",
};

const STEP_ICONS: Record<AgyStepStatus, string> = {
  done: "Check",
  in_progress: "LoaderCircle",
  pending: "Circle",
  skipped: "CircleSlash2",
  failed: "X",
};

/** AGY's own task list: a check (`✓`), the step in progress, and the ones still open. */
function AgyStepRow({ step, theme, palette, styles }: { step: AgyStep; theme: Theme; palette: ActivityPalette; styles: ActivityStyles }) {
  const color =
    step.status === "done"
      ? palette.statusColors.completed
      : step.status === "failed"
        ? palette.statusColors.failed
        : step.status === "in_progress"
          ? palette.statusColors.running
          : theme.colors.foregroundMuted;
  return (
    <View style={styles.paseoListItem}>
      <View style={styles.paseoListItemHeader}>
        <Icon name={STEP_ICONS[step.status]} color={color} size={11} />
        <Text numberOfLines={2} selectable style={step.status === "done" ? styles.todoDone : styles.paseoListItemTitle}>
          {step.title}
        </Text>
      </View>
    </View>
  );
}

/** Body of an AGY `update_steps` row: the step list, newest state first read top to bottom. */
export function AgyStepsDetail({
  input,
  theme,
  palette,
  styles,
}: {
  input: unknown;
  theme: Theme;
  palette: ActivityPalette;
  styles: ActivityStyles;
}) {
  const model = agyStepsModel(input);
  if (model.steps.length === 0) return null;
  return (
    <View style={styles.paseoStack}>
      <Section title={t("ui.tasks", { count: model.steps.length })} styles={styles}>
        <View style={styles.paseoList}>
          {model.steps.map((step, index) => (
            <AgyStepRow key={`${index}-${step.title}`} step={step} theme={theme} palette={palette} styles={styles} />
          ))}
        </View>
      </Section>
    </View>
  );
}

function TodoTaskRow({
  task,
  theme,
  palette,
  styles,
  showDescription,
}: {
  task: TodoToolTask;
  showDescription: boolean;
  theme: Theme;
  palette: ActivityPalette;
  styles: ActivityStyles;
}) {
  const color =
    task.status === "completed"
      ? palette.statusColors.completed
      : task.status === "in_progress"
        ? palette.statusColors.running
        : theme.colors.foregroundMuted;
  const meta = [
    task.status === "in_progress" ? task.activeForm : undefined,
    task.blockedBy.length > 0 ? t("ui.waitingForToFinish", { tasks: joinList(task.blockedBy.map((id) => `#${id}`)) }) : undefined,
  ]
    .filter(Boolean)
    .join(t("ui.metaSeparator"));

  return (
    <View style={styles.paseoListItem}>
      <View style={styles.paseoListItemHeader}>
        <Icon name={STATUS_ICONS[task.status]} color={color} size={11} />
        <Text
          numberOfLines={1}
          selectable
          style={task.status === "completed" ? styles.todoDone : styles.paseoListItemTitle}
        >
          {todoTaskLabel(task.id, task.subject)}
        </Text>
      </View>
      {meta ? (
        <Text numberOfLines={1} style={styles.paseoListItemMeta}>
          {meta}
        </Text>
      ) : null}
      {showDescription && task.description ? (
        <Text numberOfLines={2} style={styles.paseoListItemMeta}>
          {task.description}
        </Text>
      ) : null}
    </View>
  );
}

export function TodoToolDetail({ toolName, input, output, theme, palette, styles }: DetailProps) {
  if (isUpdateStepsTool(toolName)) return <AgyStepsDetail input={input} theme={theme} palette={palette} styles={styles} />;
  const model = todoToolDetailModel(input, output);
  if (!model.resultText && model.tasks.length === 0) return null;

  return (
    <View style={styles.paseoStack}>
      {model.resultText ? (
        <Text selectable style={styles.detailText}>
          {model.resultText}
        </Text>
      ) : null}
      {model.tasks.length > 1 ? (
        <Section title={t("ui.tasks", { count: model.tasks.length })} styles={styles}>
          <View style={styles.paseoList}>
            {model.tasks.map((task) => (
              <TodoTaskRow
                key={task.id}
                task={task}
                showDescription={task.status === "in_progress"}
                theme={theme} palette={palette} styles={styles} />
            ))}
          </View>
        </Section>
      ) : model.tasks[0] ? (
        <TodoTaskRow task={model.tasks[0]} showDescription theme={theme} palette={palette} styles={styles} />
      ) : null}
    </View>
  );
}
