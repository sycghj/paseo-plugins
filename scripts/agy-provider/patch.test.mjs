/**
 * Classification and fail-closed checks for scripts/patch-paseo-agy-provider.mjs.
 *
 * Every case runs in a temp directory; nothing here touches the Paseo install.
 *
 *   node --test scripts/agy-provider/patch.test.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const patcher = path.join(scripts, "patch-paseo-agy-provider.mjs");
const template = path.join(scripts, "agy-provider", "tool-calls.ts");
const upstream = path.join(scripts, "agy-provider", "upstream", "tool-calls-0.20.2.ts");
const bundle = path.join(
  process.env.PASEO_RESOURCES ?? "C:\\Users\\tzcbz\\AppData\\Local\\Programs\\Paseo\\resources",
  "app-dist",
  "_expo",
  "static",
  "js",
  "web",
);

const sha = (file) =>
  createHash("sha256").update(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex");
const templateSha = sha(template);

function workspace() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agy-patch-test-"));
  const target = path.join(dir, "tool-calls.ts");
  copyFileSync(upstream, target);
  return { dir, target };
}

function run(args) {
  const result = spawnSync(process.execPath, [patcher, ...args, "--bundle", bundle], {
    encoding: "utf8",
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

test("applies the patch to a known upstream file and keeps a backup", () => {
  const { dir, target } = workspace();
  try {
    const result = run(["--target", target]);
    assert.equal(result.code, 0, result.output);
    assert.equal(sha(target), templateSha);
    assert.ok(existsSync(`${target}.bak`), "backup written");
    assert.equal(sha(`${target}.bak`), sha(upstream));
    assert.match(readFileSync(target, "utf8"), /\r\n/, "file keeps CRLF line endings");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("re-applying is a no-op", () => {
  const { dir, target } = workspace();
  try {
    assert.equal(run(["--target", target]).code, 0);
    const before = sha(target);
    const result = run(["--target", target]);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /already patched/);
    assert.equal(sha(target), before);
    assert.deepEqual(readdirSync(dir).sort(), ["tool-calls.ts", "tool-calls.ts.bak"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--check classifies upstream as not applied and patched as ok", () => {
  const { dir, target } = workspace();
  try {
    const pending = run(["--check", "--target", target]);
    assert.equal(pending.code, 1, pending.output);
    assert.match(pending.output, /patch not applied/);
    assert.equal(sha(target), sha(upstream), "--check never writes");

    assert.equal(run(["--target", target]).code, 0);
    const ok = run(["--check", "--target", target]);
    assert.equal(ok.code, 0, ok.output);
    assert.match(ok.output, /result: ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unknown upstream file is never overwritten", () => {
  const { dir, target } = workspace();
  try {
    writeFileSync(target, "export const mapToolCall = () => undefined;\n", "utf8");
    const before = sha(target);
    const result = run(["--target", target]);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /refusing to patch/);
    assert.equal(sha(target), before);
    assert.equal(existsSync(`${target}.bak`), false);
    assert.equal(run(["--check", "--target", target]).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a drifted client bundle blocks the write before it happens", () => {
  const { dir, target } = workspace();
  const emptyBundle = mkdtempSync(path.join(os.tmpdir(), "agy-empty-bundle-"));
  try {
    mkdirSync(path.join(emptyBundle, "nested"), { recursive: true });
    const result = spawnSync(
      process.execPath,
      [patcher, "--target", target, "--bundle", emptyBundle],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(`${result.stdout}${result.stderr}`, /client contract drift|refusing to patch/);
    assert.equal(sha(target), sha(upstream), "target untouched");
    assert.equal(existsSync(`${target}.bak`), false, "no backup written");

    const checked = spawnSync(
      process.execPath,
      [patcher, "--check", "--target", target, "--bundle", emptyBundle],
      { encoding: "utf8" },
    );
    assert.equal(checked.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(emptyBundle, { recursive: true, force: true });
  }
});

test("a missing target is reported, not created", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agy-missing-"));
  const target = path.join(dir, "tool-calls.ts");
  try {
    const result = run(["--target", target]);
    assert.equal(result.code, 2, result.output);
    assert.match(result.output, /missing/);
    assert.equal(existsSync(target), false);
    assert.equal(run(["--check", "--target", target]).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a template without the agy sentinels is rejected before any write", () => {
  const { dir, target } = workspace();
  const badTemplate = path.join(dir, "not-the-patch.ts");
  try {
    writeFileSync(badTemplate, "export const mapToolCall = () => undefined;\n", "utf8");
    const result = run(["--target", target, "--template", badTemplate]);
    assert.equal(result.code, 3, result.output);
    assert.match(result.output, /not the expected provider patch/);
    assert.equal(sha(target), sha(upstream));
    assert.equal(existsSync(`${target}.bak`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an existing unrelated backup is preserved alongside a stamped one", () => {
  const { dir, target } = workspace();
  try {
    writeFileSync(`${target}.bak`, "older backup\n", "utf8");
    const result = run(["--target", target]);
    assert.equal(result.code, 0, result.output);
    assert.equal(sha(target), templateSha);
    assert.equal(readFileSync(`${target}.bak`, "utf8"), "older backup\n");
    const stamped = readdirSync(dir).filter((name) => /^tool-calls\.ts\.bak-[0-9a-f]{8}$/.test(name));
    assert.equal(stamped.length, 1, `stamped backup missing: ${readdirSync(dir).join(", ")}`);
    assert.equal(sha(path.join(dir, stamped[0])), sha(upstream));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
