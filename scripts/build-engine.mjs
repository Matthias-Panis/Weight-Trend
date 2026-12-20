// Strips the TypeScript types from core/weightTrend.ts so the Android WebView
// (and any plain <script>) can load it. Usage: node scripts/build-engine.mjs <out.js> [more.js ...]
import { stripTypeScriptTypes } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../core/weightTrend.ts", import.meta.url));
const outs = process.argv.slice(2);
if (!outs.length) throw new Error("Usage: node scripts/build-engine.mjs <out.js> [more.js ...]");
const js = stripTypeScriptTypes(readFileSync(src, "utf8")).replace(/^export /gm, "");
for (const out of outs) writeFileSync(out, "// Generated from core/weightTrend.ts. Do not edit.\n" + js);
