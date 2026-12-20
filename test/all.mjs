// Kör alla tester i ordning och sammanfattar. Använd: node test/all.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tests = ["smoke.mjs", "chunked.mjs", "fallback.mjs", "online.mjs", "checkpoint.mjs", "mcp.mjs", "jobs.mjs", "tools.mjs", "features.mjs", "web.mjs"];

const failed = [];
const started = Date.now();
for (const name of tests) {
  const t0 = Date.now();
  console.log(`\n▶ ${name}`);
  const r = spawnSync(process.execPath, [path.join(here, name)], { stdio: "inherit" });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) {
    failed.push(name);
    console.log(`✗ ${name} misslyckades (${sec}s)`);
  } else {
    console.log(`✓ ${name} (${sec}s)`);
  }
}

const total = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${"─".repeat(40)}`);
if (failed.length) {
  console.log(`✗ ${failed.length} av ${tests.length} tester misslyckades: ${failed.join(", ")} (${total}s)`);
  process.exit(1);
} else {
  console.log(`✓ Alla ${tests.length} tester passerade (${total}s)`);
}
