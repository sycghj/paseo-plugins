import { describe, expect, it } from "vitest";
import { transformToolCall } from "../client/transform";
import { claimsToolCall, hostToolDisposition, toolLook, wireRowFromEntry } from "../shared/fold-index";
import {
  agyStepsModel,
  expansionTargetForToolCall,
  isUpdateStepsTool,
  parseAgySteps,
  resolveToolCallPresentation,
  toolCallHasBody,
  updateStepsInput,
  updateStepsSummary,
} from "../shared/presentation";
import { isLatestTaskUpdate, resolveTaskUpdateExpansion } from "../shared/timeline";
import { zh } from "../shared/vivid-model";

/** AGY's own call: PascalCase-free input with a `steps` array in the agent's words. */
const steps = [
  { title: "Read the provider", status: "done" },
  { title: "Write the mapping", status: "in_progress" },
  { title: "Add tests", status: "pending" },
  { title: "Update the docs", status: "skipped" },
  { title: "Ship it", status: "failed" },
];

const call = (name: string, input: unknown) => ({ name, detail: { type: "unknown" as const, input, output: "ok" } });

describe("update_steps tool", () => {
  it("recognizes AGY's name and the native name it is mapped to", () => {
    expect(isUpdateStepsTool("update_steps")).toBe(true);
    expect(isUpdateStepsTool("Update_Steps")).toBe(true);
    expect(isUpdateStepsTool("functions.update_steps")).toBe(true);
    expect(isUpdateStepsTool("update_plan")).toBe(true);
    expect(isUpdateStepsTool("todo")).toBe(false);
    expect(isUpdateStepsTool("todo_write")).toBe(false);
  });

  it("parses every status the agent writes", () => {
    expect(parseAgySteps({ steps })).toEqual(steps);
  });

  it("parses steps sent as JSON text", () => {
    expect(parseAgySteps({ steps: JSON.stringify([{ title: "One", status: "in_progress" }]) })).toEqual([
      { title: "One", status: "in_progress" },
    ]);
  });

  it("keeps the native plan shape and the usual title aliases", () => {
    expect(parseAgySteps({ plan: [{ step: "Native step", status: "completed" }] })).toEqual([
      { title: "Native step", status: "done" },
    ]);
    expect(parseAgySteps({ steps: [{ content: "From content" }] })).toEqual([{ title: "From content", status: "pending" }]);
  });

  it("drops entries without a title and unknown statuses fall back to pending", () => {
    expect(parseAgySteps({ steps: [{ status: "done" }, { title: "Kept", status: "something else" }, null, "x"] })).toEqual([
      { title: "Kept", status: "pending" },
    ]);
    expect(parseAgySteps(null)).toEqual([]);
    expect(parseAgySteps({ steps: "[not json" })).toEqual([]);
  });

  it("counts the done steps and finds the one in progress", () => {
    const model = agyStepsModel({ steps });
    expect(model.done).toBe(1);
    expect(model.active?.title).toBe("Write the mapping");
    expect(agyStepsModel({ steps: [] })).toEqual({ steps: [], done: 0 });
  });

  it("summarizes as counts and the step in progress", () => {
    expect(updateStepsSummary({ steps })).toBe("1/5 · Write the mapping");
    expect(updateStepsSummary({ steps: [{ title: "Open", status: "pending" }] })).toBe("0/1");
    expect(updateStepsSummary({ steps: [] })).toBe("0/0");
    expect(updateStepsSummary({})).toBeUndefined();
  });

  it("presents as the plan row: teal 任务 with the step counts", () => {
    const presentation = resolveToolCallPresentation(call("update_steps", { steps }));
    expect(presentation).toMatchObject({
      category: "plan",
      icon: "ListChecks",
      label: "Tasks",
      summary: "1/5 · Write the mapping",
    });
    expect(zh(presentation.label)).toBe("任务");
  });

  it("presents a mapped update_plan row the same way, with the steps it kept", () => {
    expect(resolveToolCallPresentation(call("update_plan", { steps }))).toMatchObject({
      category: "plan",
      icon: "ListChecks",
      label: "Tasks",
      summary: "1/5 · Write the mapping",
    });
  });

  it("expands with the todo setting and has a body only when it has steps", () => {
    expect(expansionTargetForToolCall("update_steps", "unknown")).toBe("todo");
    expect(toolCallHasBody("update_steps", call("update_steps", { steps }).detail, "1/5 · Write the mapping")).toBe(true);
    expect(toolCallHasBody("update_steps", call("update_steps", { steps: [] }).detail, undefined)).toBe(false);
  });

  it("folds as a plan step", () => {
    expect(toolLook(call("update_steps", { steps }))).toBe("plan");
    expect(toolLook(call("update_plan", { steps }))).toBe("plan");
  });
});

describe("update_steps rows the provider fell back to a shell", () => {
  const shell = (command: string, output?: string) => ({ name: "update_steps", detail: { type: "shell" as const, command, output } });

  it("renders the list when the arguments survived in the command", () => {
    const row = shell(`Update Steps ${JSON.stringify({ steps })}`);
    expect(updateStepsInput(row.detail)).toEqual({ steps });
    expect(resolveToolCallPresentation(row)).toMatchObject({
      category: "plan",
      icon: "ListChecks",
      label: "Tasks",
      summary: "1/5 · Write the mapping",
    });
    expect(toolLook(row)).toBe("plan");
  });

  it("renders the list when only the output kept them", () => {
    const row = shell("Update Steps", JSON.stringify({ steps }));
    expect(resolveToolCallPresentation(row)).toMatchObject({ category: "plan", label: "Tasks", summary: "1/5 · Write the mapping" });
  });

  it("keeps its task label without inventing counts when no arguments were kept", () => {
    const row = shell("Update Steps");
    expect(updateStepsInput(row.detail)).toBeNull();
    expect(resolveToolCallPresentation(row)).toMatchObject({ category: "plan", icon: "ListChecks", label: "Tasks", summary: undefined });
    expect(toolLook(row)).toBe("plan");
  });
});

describe("unrelated tools keep their own rows", () => {
  it.each(["server.update_steps", "server.update_plan", "mcp__server__update_steps", "paseo.update_plan", "todo_write", "todowrite"]) (
    "does not claim %s as an AGY task list",
    (name) => {
      expect(isUpdateStepsTool(name)).toBe(false);
      const presentation = resolveToolCallPresentation(call(name, { steps }));
      expect(presentation.category).not.toBe("plan");
      expect(toolLook(call(name, { steps }))).not.toBe("plan");
    },
  );
});

describe("timeline dispositions", () => {
  const entry = (name: string, input: unknown) => ({
    provider: "antigravity",
    timestamp: "2026-10-09T10:00:00.000Z",
    seqStart: 1,
    seqEnd: 1,
    sourceSeqRanges: [],
    collapsed: [],
    item: { type: "tool_call", callId: `c_${name}`, name, status: "completed", error: null, detail: { type: "unknown", input, output: "ok" } },
  });

  it("draws a steps-shaped call itself and lets Paseo draw a native plan-shaped one", () => {
    const agy = { name: "update_plan", detail: { type: "unknown" as const, input: { steps } } };
    expect(hostToolDisposition("antigravity", agy)).toBeNull();
    expect(claimsToolCall(agy)).toBe(true);
    expect(wireRowFromEntry(entry("update_plan", { steps }))).toMatchObject({ k: "t", look: "plan", st: "completed" });

    const native = { name: "update_plan", detail: { type: "unknown" as const, input: { plan: [{ step: "Native step", status: "pending" }] } } };
    expect(hostToolDisposition("antigravity", native)).toBe("task");
    expect(wireRowFromEntry(entry("update_plan", { plan: [{ step: "Native step", status: "pending" }] }))).toMatchObject({ k: "b", w: "task" });
  });

  it("transforms a mapped call into the plan row", () => {
    const result = transformToolCall({
      phase: "complete",
      item: { type: "tool_call", callId: "c_update_steps", name: "update_steps", status: "completed", error: null, detail: { type: "unknown", input: { steps }, output: "ok" } },
    });
    expect(result?.items[0]?.data).toMatchObject({
      presentation: { category: "plan", icon: "ListChecks", label: "Tasks", summary: "1/5 · Write the mapping" },
    });
  });

  it("keeps the newest task list expanded and older ones closed in latest mode", () => {
    expect(resolveTaskUpdateExpansion("latest", true, 2, null)).toBe(true);
    expect(resolveTaskUpdateExpansion("latest", false, 2, null)).toBe(false);
    expect(isLatestTaskUpdate(2, 2)).toBe(true);
    expect(isLatestTaskUpdate(1, 2)).toBe(false);
  });
});
