#!/usr/bin/env node
/**
 * Re-applies the antigravity provider patch that gives agy orchestration tools a structured
 * timeline detail: update_steps -> native task list, invoke_subagent -> sub_agent,
 * manage_task / send_message / schedule -> plain_text, call_mcp_tool -> qualified MCP call.
 *
 * A Paseo upgrade replaces resources/builtin-plugins, so this script is meant to be re-run:
 *   node scripts/patch-paseo-agy-provider.mjs           # apply, exit 0 if patched (idempotent)
 *   node scripts/patch-paseo-agy-provider.mjs --check    # report only, never writes
 *
 * It fails closed: a target file that is neither already patched nor a known upstream version is
 * never overwritten. Exit codes: 0 patched/ok, 1 not patched (apply needed), 2 unknown upstream or
 * drift in the Paseo bundle contract, 3 usage error.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_RESOURCES = "C:\\Users\\tzcbz\\AppData\\Local\\Programs\\Paseo\\resources";

// sha256 of the whitespace-normalized tool-calls.ts shipped in each known Paseo release, so an
// unrecognized file (a rewritten upstream) stops the patch instead of being clobbered.
const KNOWN_UPSTREAM = new Map([
  ["5c09f67ed15e0b8baad0eae4ded140b43d17d851ee11aaf22cffb1da224040e4", "Paseo 0.20.2"],
]);

// The mapping only works while the client still extracts tasks from an "unknown" detail whose
// input parses as update_plan's { plan: [{ step, status }] }. The bundle is a single ~18 MB line, so
// markers are located with indexOf around the extraction entry point and read from a bounded window.
const BUNDLE_ANCHOR = "extractTaskEntriesFromToolCall";
const BUNDLE_MARKERS = [
  "data.todos.map",
  "data.plan.map",
  '["pending","in_progress","completed"]',
  '.z.object({todos:', 'content:r(d[1]).z.string(),status:x,activeForm:',
  '.z.object({plan:', 'step:r(d[1]).z.string(),status:x.catch("pending")',
];
const BUNDLE_WINDOW = 2000;

const here = path.dirname(fileURLToPath(import.meta.url));

const TEMPLATE_SENTINELS = ['case "update_steps"', 'name: "update_plan"', 'type: "sub_agent"'];

function usage(message) {
  console.error(`patch-paseo-agy-provider: ${message}`);
  console.error(
    "usage: patch-paseo-agy-provider.mjs [--check] [--target <file>] [--template <file>] [--bundle <dir>]",
  );
  process.exit(3);
}

function parseArgs(argv) {
  const options = {
    check: false,
    target: path.join(
      process.env.PASEO_RESOURCES ?? DEFAULT_RESOURCES,
      "builtin-plugins",
      "antigravity-provider",
      "server",
      "tool-calls.ts",
    ),
    template: path.join(here, "agy-provider", "tool-calls.ts"),
    bundle: path.join(
      process.env.PASEO_RESOURCES ?? DEFAULT_RESOURCES,
      "app-dist",
      "_expo",
      "static",
      "js",
      "web",
    ),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--target") options.target = required(argv, ++index, arg);
    else if (arg === "--template") options.template = required(argv, ++index, arg);
    else if (arg === "--bundle") options.bundle = required(argv, ++index, arg);
    else if (arg === "--help" || arg === "-h") usage("help requested");
    else usage(`unknown argument ${arg}`);
  }
  return options;
}

function required(argv, index, flag) {
  const value = argv[index];
  if (!value) usage(`${flag} needs a value`);
  return value;
}

const normalize = (text) => text.replace(/\r\n/g, "\n");
const hashText = (text) => createHash("sha256").update(text).digest("hex");

async function readNormalized(file) {
  try {
    return normalize(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function findBundleEntry(dir) {
  if (!existsSync(dir)) return null;
  const candidates = readdirSync(dir)
    .filter((name) => /^index-[0-9a-f]+\.js$/.test(name))
    .map((name) => path.join(dir, name))
    .sort((left, right) => statSync(right).size - statSync(left).size);
  return candidates[0] ?? null;
}

async function checkBundleContract(dir) {
  const entry = await findBundleEntry(dir);
  if (!entry) {
    return { state: "missing", entry: null, missing: BUNDLE_MARKERS, offset: -1 };
  }
  const source = await readFile(entry, "utf8");
  const offsets = [];
  for (let offset = source.indexOf(BUNDLE_ANCHOR); offset >= 0 && offsets.length < 8; ) {
    offsets.push(offset);
    offset = source.indexOf(BUNDLE_ANCHOR, offset + BUNDLE_ANCHOR.length);
  }
  if (offsets.length === 0) {
    return { state: "drift", entry, missing: [BUNDLE_ANCHOR, ...BUNDLE_MARKERS], offset: -1 };
  }
  // One occurrence is the definition: around it the schema markers must still be present.
  for (const offset of offsets) {
    const window = source.slice(offset, offset + BUNDLE_WINDOW);
    const missing = BUNDLE_MARKERS.filter((marker) => window.indexOf(marker) < 0);
    if (missing.length === 0) return { state: "ok", entry, missing: [], offset };
  }
  return { state: "drift", entry, missing: BUNDLE_MARKERS, offset: offsets[0] };
}

function classify(text, templateHash) {
  if (text === null) return { state: "absent" };
  const hash = hashText(text);
  if (hash === templateHash) return { state: "patched", hash };
  const upstream = KNOWN_UPSTREAM.get(hash);
  if (upstream) return { state: "upstream", hash, upstream };
  return { state: "unknown", hash };
}

function describe(target, template, classification) {
  const detail =
    classification.state === "patched"
      ? "patched (matches scripts/agy-provider/tool-calls.ts)"
      : classification.state === "upstream"
        ? `upstream ${classification.upstream} (patch not applied)`
        : classification.state === "absent"
          ? "missing (no antigravity provider install found)"
          : "unknown content (upstream rewrite; re-port the mapping before patching)";
  console.log(`target: ${target}`);
  console.log(`state:  ${detail}`);
  console.log(`sha256: ${classification.hash ?? "-"}`);
  console.log(`source: ${template}`);
}

function assertTemplate(text) {
  // Sentinels: the template must still be the agy provider patch before it can replace anything.
  const missing = TEMPLATE_SENTINELS.filter((marker) => text.indexOf(marker) < 0);
  if (missing.length > 0) {
    usage(`template is not the expected provider patch, missing: ${missing.join(", ")}`);
  }
}

async function backup(target) {
  const backupPath = `${target}.bak`;
  const current = normalize(await readFile(target, "utf8"));
  if (!existsSync(backupPath)) {
    await copyFile(target, backupPath);
    return backupPath;
  }
  const existing = normalize(await readFile(backupPath, "utf8"));
  if (existing === current) return backupPath;
  const stamped = `${target}.bak-${hashText(current).slice(0, 8)}`;
  await copyFile(target, stamped);
  return stamped;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const template = await readNormalized(options.template);
  if (template === null) usage(`template not found: ${options.template}`);
  assertTemplate(template);
  const templateHash = hashText(template);

  const target = await readNormalized(options.target);
  const classification = classify(target, templateHash);
  describe(options.target, options.template, classification);

  const contract = await checkBundleContract(options.bundle);
  console.log(
    `bundle: ${contract.state}${contract.entry ? ` (${path.basename(contract.entry)} @${contract.offset})` : ""}`,
  );
  if (contract.state !== "ok") {
    console.log(`        missing markers: ${contract.missing.join(", ")}`);
  }

  if (options.check) {
    if (classification.state === "patched" && contract.state === "ok") {
      console.log("result: ok");
      return 0;
    }
    if (classification.state === "upstream" && contract.state === "ok") {
      console.log("result: patch not applied");
      return 1;
    }
    console.log("result: needs attention (no writes performed)");
    return 2;
  }

  if (classification.state === "patched") {
    console.log("result: already patched (no writes)");
    return contract.state === "ok" ? 0 : 2;
  }
  // Fail closed before touching the file: an unrecognized target or a drifted client contract both
  // mean the mapping is unverified, and a wrong write here breaks the provider for every agy session.
  if (classification.state !== "upstream") {
    console.log("result: refusing to patch (see state above; no writes performed)");
    return 2;
  }
  if (contract.state !== "ok") {
    console.log("result: refusing to patch (client contract drift; no writes performed)");
    return 2;
  }

  const backupPath = await backup(options.target);
  const patched = template.replace(/\n/g, "\r\n");
  await writeFile(options.target, patched, "utf8");
  const written = await readNormalized(options.target);
  if (written === null || hashText(written) !== templateHash) {
    console.log("result: write verification failed");
    return 2;
  }
  console.log(`backup: ${backupPath}`);
  console.log("result: patched (restart the Paseo daemon when convenient to load it)");
  return contract.state === "ok" ? 0 : 2;
}

process.exitCode = await main();
