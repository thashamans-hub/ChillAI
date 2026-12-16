// Liten konsol-UI med färger (stängs av automatiskt när utdata inte är en terminal).
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

const wrap = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));

export const bold = wrap("1");
export const dim = wrap("2");
export const red = wrap("31");
export const green = wrap("32");
export const yellow = wrap("33");
export const blue = wrap("34");
export const magenta = wrap("35");
export const cyan = wrap("36");

export function banner() {
  console.log(
    [
      "",
      bold(green("  Chill AI")) + dim("  ·  din egen kodagent, helt lokal"),
      dim("  ─────────────────────────────────────────────"),
      "",
    ].join("\n")
  );
}

export function planBox(steps) {
  if (!steps?.length) return;
  console.log(bold(cyan("\n  Plan")));
  steps.forEach((s, i) => console.log(`  ${dim(`${i + 1}.`)} ${s}`));
  console.log("");
}

export function status(msg) {
  console.log(dim(`  ${msg}`));
}

export function toolCall(tool, args) {
  endStream();
  const preview = JSON.stringify(args ?? {});
  const short = preview.length > 140 ? preview.slice(0, 140) + "…" : preview;
  console.log(`${bold(magenta("  ⚙ " + tool))} ${dim(short)}`);
}

let streaming = false;

function endStream() {
  if (!streaming) return false;
  process.stdout.write("\n");
  streaming = false;
  return true;
}

export function ask(question) {
  endStream();
  streaming = false;
  const short = String(question).trim().replace(/\s+/g, " ");
  console.log(`${bold(blue("  ? "))}${dim("frågar tänkaren:")} ${short.length > 200 ? short.slice(0, 200) + "…" : short}`);
}

/** Strömmar tänkarens svar medan det skrivs. */
export function token(text) {
  if (!streaming) {
    process.stdout.write(`  ${blue("→")} `);
    streaming = true;
  }
  process.stdout.write(dim(String(text)));
}

export function askAnswer(answer) {
  if (endStream()) return; // svaret har redan strömmats ut
  const short = String(answer).trim().replace(/\s+/g, " ");
  console.log(`  ${blue("→")} ${dim(short.length > 300 ? short.slice(0, 300) + "…" : short)}`);
}

function shorten(text, max) {
  const s = String(text ?? "").trim().replace(/\s+/g, " ");
  return s.length > max ? s.slice(0, max) + "…" : s;
}

export function subagent(tasks, skipped = 0) {
  console.log(`${bold(cyan(`  ↳ ${tasks.length} subagent(er) startas`))}${skipped > 0 ? dim(` (+${skipped} hoppades över – max parallella)`): ""}`);
  tasks.forEach((t, i) => console.log(`    ${dim(`[${i + 1}] ${shorten(t, 120)}`)}`));
}

export function subTool(tool, args, subIndex) {
  console.log(`    ${dim(`[${subIndex ?? 1}] ⚙ ${tool}`)} ${dim(shorten(JSON.stringify(args ?? {}), 110))}`);
}

export function subToolResult(tool, ok, result, subIndex) {
  const first = String(result ?? "").trim().split(/\r?\n/).slice(0, 2).join(" / ");
  console.log(`    ${dim(`[${subIndex ?? 1}]`)} ${ok ? green("✓") : red("✗")} ${dim(shorten(first, 200))}`);
}

export function subagentResult(summary, ok = true) {
  console.log(`  ${ok ? cyan("↳") : red("↳")} ${dim(shorten(summary, 250))}`);
}

export function toolResult(tool, ok, result) {
  const first = String(result ?? "").trim().split(/\r?\n/).slice(0, 3).join("\n  ");
  const short = first.length > 300 ? first.slice(0, 300) + "…" : first;
  console.log(`  ${ok ? green("✓") : red("✗")} ${dim(short || "(klart)")}`);
}

export function warn(msg) {
  console.log(yellow(`  ⚠ ${msg}`));
}

export function lesson(text) {
  const short = String(text).replace(/^-\s*/, "");
  console.log(`${bold(yellow("  📘 lärt mig:"))} ${dim(short.length > 220 ? short.slice(0, 220) + "…" : short)}`);
}

export function image(p) {
  console.log(`${bold(cyan("  🖼 bild"))} ${dim(String(p))}`);
}

export function error(msg) {
  console.log(red(`  ✗ ${msg}`));
}

export function done(summary) {
  console.log(`\n${bold(green("  Klart"))} ${dim("·")} ${summary}\n`);
}
