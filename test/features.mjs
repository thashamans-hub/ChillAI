// Test: persistent minne, SKILL.md-format och gateway-hjälpare.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-features-"));
process.env.CHILL_MEMORY_FILE = path.join(dir, "global-memory.md");

const memory = await import("../lib/memory.mjs");
const skills = await import("../lib/skills.mjs");
const gateway = await import("../lib/gateway.mjs");
const browser = await import("../lib/browser.mjs");

// ---------- persistent minne ----------
const project = path.join(dir, "projekt");
await fs.mkdir(project, { recursive: true });

let r = await memory.appendMemory("Användaren heter Genc och kör Windows.", { cwd: project, scope: "global" });
assert.equal(r.saved, true);
r = await memory.appendMemory("Projektet bygger en emulator-app.", { cwd: project, scope: "project" });
assert.equal(r.saved, true);

// Dubbletter sparas inte.
const again = await memory.appendMemory("Användaren heter Genc och kör Windows.", { cwd: project, scope: "global" });
assert.equal(again.saved, false);

const text = await memory.readMemory(project, 4000);
assert.ok(text.includes("Genc"), "globalt minne ska läsas in");
assert.ok(text.includes("emulator-app"), "projektminnet ska läsas in");
assert.ok(text.indexOf("GLOBAL MEMORY") < text.indexOf("PROJECT MEMORY"), "globalt minne först");

const stats = await memory.memoryStats(project);
assert.equal(stats.find((s) => s.scope === "global").lines, 1);
assert.equal(stats.find((s) => s.scope === "projekt").lines, 1);

// ---------- skills i SKILL.md-format ----------
process.env.CHILL_SKILLS_DIRS = path.join(dir, "skills");
const saved = await skills.saveSkill({
  name: "PowerShell Tips & Tricks",
  description: "Använd ; i stället för && i PowerShell.",
  body: "# PowerShell\n\nAnvänd `;` för att kedja kommandon.",
  scope: "projekt",
  cwd: project,
});
assert.ok(saved.file.endsWith(path.join("powershell-tips-tricks", "SKILL.md")));
const raw = await fs.readFile(saved.file, "utf8");
assert.ok(raw.startsWith("---\nname: powershell-tips-tricks"));

const parsed = skills.parseSkillFile(raw, "x");
assert.equal(parsed.name, "powershell-tips-tricks");
assert.ok(parsed.description.includes("PowerShell"));

process.env.CHILL_SKILLS_DIRS = path.join(project, ".chill", "skills");
const loaded = await skills.loadSkills({ cwd: project, maxChars: 8000 });
assert.equal(loaded.length, 1);
assert.ok(skills.formatSkills(loaded).includes("### SKILL: powershell-tips-tricks"));

const listed = await skills.listSkills({ cwd: project });
assert.equal(listed.length, 1);
assert.equal(listed[0].source, "projekt");

// ---------- gateway-hjälpare ----------
assert.deepEqual(gateway.splitMessage(""), []);
assert.deepEqual(gateway.splitMessage("kort"), ["kort"]);
const long = "rad\n".repeat(2000);
const parts = gateway.splitMessage(long, 100);
assert.ok(parts.length > 1);
assert.ok(parts.every((p) => p.length <= 100));

const g = gateway.gatewayConfig({ gateway: { telegram: { token: "T", allowedChats: ["42"] }, webhookPort: 5000 } });
assert.equal(g.webhookPort, 5000);
assert.deepEqual(g.telegram.allowedChats, [42]);
assert.ok(gateway.configuredAdapters(g).includes("telegram"));
assert.ok(gateway.configuredAdapters(g).includes("webhook"));
assert.ok(!gateway.configuredAdapters(g).includes("discord"));

// ---------- htmlToText ----------
const html = "<html><head><style>x{}</style><script>bad()</script></head><body><h1>Titel</h1><p>Hej &amp; välkommen</p><ul><li>ett</li><li>två</li></ul></body></html>";
const plain = browser.htmlToText(html);
assert.ok(plain.includes("Titel"));
assert.ok(plain.includes("Hej & välkommen"));
assert.ok(plain.includes("- ett"));
assert.ok(!plain.includes("bad()"));
assert.ok(!plain.includes("<h1>"));

await fs.rm(dir, { recursive: true, force: true });
console.log("OK – persistent minne, SKILL.md-standard och gateway-hjälpare");
