# antigravity provider patch (layer 1)

Paseo ships `resources/builtin-plugins/antigravity-provider/server/tool-calls.ts`, which maps only
`mcp_*`, `run_command`, `write_file`, `search_web` and `kind === "read"`. Every other agy tool lands
on the timeline as a bare `unknown` detail — the gray `Update Steps` / `Invoke Subagent` /
`Manage Task` rows.

This directory holds the patched provider plus the tooling that re-applies it after a Paseo upgrade
replaces `builtin-plugins`:

| file | role |
| --- | --- |
| `tool-calls.ts` | canonical patched provider, byte-identical to what the installer writes |
| `upstream/tool-calls-0.20.2.ts` | pristine Paseo 0.20.2 file, used for the patch baseline and for tests |
| `verify.ts` | behavioral checks against the client contract |
| `verify.mjs` | runs `verify.ts` (bundles it with the esbuild that vivid-activity already depends on) |
| `patch.test.mjs` | classification and fail-closed checks for the patcher |
| `../patch-paseo-agy-provider.mjs` | installer: `--check` or apply, idempotent |

## Commands

```bash
node scripts/patch-paseo-agy-provider.mjs --check   # 0 patched, 1 patch available, 2 needs review
node scripts/patch-paseo-agy-provider.mjs           # apply (no-op when already patched)
node scripts/agy-provider/verify.mjs                # behavioral checks
node --test scripts/agy-provider/patch.test.mjs     # patcher classification checks
```

The daemon loads the provider at startup, so an applied patch takes effect on the next natural
daemon restart. The patcher never restarts or reloads anything itself.

Exit codes: `0` patched/ok, `1` patch not applied (apply it), `2` unknown upstream file or drifted
client contract (nothing written), `3` usage/template problem.

## What the client actually accepts (verified against the installed bundle)

Checked by slicing `resources/app-dist/_expo/static/js/web/index-*.js` around
`extractTaskEntriesFromToolCall` with `indexOf` (never reading the 18 MB line in full):

- Tool names are normalized as `name.trim().replace(/[.\s-]+/g, "_").toLowerCase()`.
- Task entries are read **only** from a detail whose `type === "unknown"`, from `detail.input`.
- `todo_write` parses `{ todos: [{ content, status, activeForm? }] }`.
- `update_plan` parses `{ plan: [{ step, status }] }` with `status: z.enum(["pending",
  "in_progress", "completed"]).catch("pending")`; plain `z.object`, so extra keys are stripped, not
  rejected.
- The todo_list item validator only allows those three statuses, plus optional `id` and `activeForm`.
- Icon names allowed on `plain_text`: `wrench`, `square_terminal`, `eye`, `pencil`, `search`, `bot`,
  `sparkles`, `brain`, `mic_vocal`.
- `sub_agent` accepts optional `subAgentType`, `description`, `childSessionId`, `actions`, and a
  required `log` string.

So `update_steps` is renamed to `update_plan` and its detail is `unknown` with
`input = { plan, steps }`: `plan` drives the native task list and the task capsule above the
composer, `steps` keeps agy's own payload (`skipped` and `failed` included) for the vivid-activity
fork to render.

## Mapping

| agy tool | detail written by the patch |
| --- | --- |
| `update_steps` → renamed `update_plan` | `unknown`, `input = { plan: [{ step, status }], steps }`; `done/completed → completed`, `in_progress → in_progress`, everything else → `pending`; an empty `steps` array is a valid clear |
| `invoke_subagent` | `sub_agent` with `subAgentType = TypeName`, `description = Role ?? first line of Prompt`, `log = Prompt`, `childSessionId` parsed from `conversationId` in the output |
| `manage_task` | `plain_text`, icon `wrench`, label `Manage Task`, text `Action · TaskId` plus the first output line |
| `send_message` | `plain_text`, icon `bot`, label `Send Message (recipient[:8])`, text the message |
| `schedule` | `plain_text`, icon `sparkles`, label `Schedule`, text `cron … · Ns` plus the prompt |
| `call_mcp_tool` | renamed `${ServerName}.${ToolName}`, `unknown` with `input = Arguments` (object, array, scalar or JSON string preserved) |

Inputs are accepted as objects or JSON strings, and `steps` entries may themselves be JSON strings.
A payload that does not parse leaves the call untouched, so a future agy change degrades to the old
behavior instead of an empty row.

## Fail-closed rules

- Known upstream files only: `KNOWN_UPSTREAM` holds the normalized sha256 of each release this patch
  was re-ported against. Anything else is reported and never overwritten.
- The client contract is re-checked before any write; drift exits `2` with the file untouched.
- The template must contain its sentinels (`case "update_steps"`, `name: "update_plan"`,
  `type: "sub_agent"`) or nothing is written.
- The written file is read back and hash-checked; the previous content is kept as
  `tool-calls.ts.bak` (or `tool-calls.ts.bak-<sha8>` when a different backup already exists).
- Writes use CRLF, matching the rest of the plugin; comparisons normalize line endings.
