// Strips the TypeScript types from the core (core/weightTrend.ts, core/methods.ts, core/energy.ts) and joins
// them into one plain script, so the Android WebView (and any plain <script>) can load it.
// Usage: node scripts/build-engine.mjs <out.js> [more.js ...]
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILES = ["weightTrend.ts", "methods.ts", "energy.ts"]; // in dependency order
const outs = process.argv.slice(2);
if (!outs.length) throw new Error("Usage: node scripts/build-engine.mjs <out.js> [more.js ...]");

/** One file as plain script: no types, no imports (the files share one scope), no `export`. */
function plain(name) {
  const src = readFileSync(fileURLToPath(new URL(`../core/${name}`, import.meta.url)), "utf8");
  return stripTypeScriptTypes(src).replace(/^import .*$/gm, "").replace(/^export /gm, "");
}

const js = FILES.map(plain).join("\n");
for (const out of outs) writeFileSync(out, "// Generated from core/*.ts. Do not edit.\n" + js);
