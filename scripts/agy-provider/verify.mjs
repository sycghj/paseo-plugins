#!/usr/bin/env node
/**
 * Runs the behavioral checks in verify.ts against the exact provider patch the installer writes.
 *
 * The provider imports `zod`, which Paseo supplies at runtime and no local package provides, so the
 * checks are bundled with the esbuild that vivid-activity already depends on and then executed.
 *
 *   node scripts/agy-provider/verify.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
const pluginRoot = path.join(here, "..", "..", "vivid-activity");
const pluginModules = path.join(pluginRoot, "node_modules");
const requireFromPlugin = createRequire(path.join(pluginRoot, "package.json"));

let esbuild;
try {
  esbuild = await import(pathToFileURL(requireFromPlugin.resolve("esbuild")).href);
} catch {
  console.error(`verify: esbuild is not installed in ${pluginModules}; run npm install there first`);
  process.exit(3);
}

const build = await esbuild.build({
  entryPoints: [path.join(here, "verify.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  write: false,
  logLevel: "silent",
  nodePaths: [pluginModules],
});

const dir = mkdtempSync(path.join(os.tmpdir(), "agy-provider-verify-"));
const entry = path.join(dir, "verify.mjs");
try {
  writeFileSync(entry, build.outputFiles[0].text, "utf8");
  const module = await import(pathToFileURL(entry).href);
  process.exitCode = module.run();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
