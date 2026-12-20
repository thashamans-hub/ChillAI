// Test: nya verktyg (glob, search, diff, filoperationer, arkiv, calc, http, web_search, sysinfo) + inbyggda plugins.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { executeTool } from "../lib/tools.mjs";
import { loadExternalTools, bundledToolsDir, toolDirs } from "../lib/toolbox.mjs";

const work = await fs.mkdtemp(path.join(os.tmpdir(), "chill-tools-"));
const cfg = { commandTimeoutMs: 30000, maxOutputChars: 4000, autoLearn: false };
const run = (name, args, config = cfg) => executeTool(work, name, args, config);

// Mockad HTTP-server för http_request och web_search.
const srv = http.createServer((req, res) => {
  if (req.url.startsWith("/search")) {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(
      '<html><body>' +
        '<a rel="nofollow" class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa">Exempel A</a>' +
        '<a class="result__snippet">Första träffen</a>' +
        '<a rel="nofollow" class="result__a" href="https://example.org/b">Exempel B</a>' +
        '<a class="result__snippet">Andra träffen</a>' +
        "</body></html>"
    );
    return;
  }
  if (req.url === "/echo") {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ method: req.method, auth: req.headers["x-test"] || "", body: body ? JSON.parse(body) : null }));
    });
    return;
  }
  res.statusCode = 404;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ error: "not found" }));
});
await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + srv.address().port;

try {
  // --- glob ---
  await fs.mkdir(path.join(work, "src", "deep"), { recursive: true });
  await fs.writeFile(path.join(work, "src", "app.js"), "const x = 1;\n// TODO fix\n");
  await fs.writeFile(path.join(work, "src", "deep", "util.js"), "export const y = 2;\n");
  await fs.writeFile(path.join(work, "src", "style.css"), "body { color: red; }\n");
  const g1 = await run("glob", { pattern: "**/*.js" });
  assert.match(g1, /app\.js/);
  assert.match(g1, /util\.js/);
  assert.doesNotMatch(g1, /style\.css/);
  const g2 = await run("glob", { pattern: "*.css" });
  assert.match(g2, /style\.css/);
  const g3 = await run("glob", { pattern: "**/*.{js,css}", path: "src" });
  assert.match(g3, /app\.js/);
  assert.match(g3, /util\.js/);
  assert.match(g3, /style\.css/);
  assert.match(await run("glob", { pattern: "**/*.ts" }), /Inga filer/);

  // --- search med include och regex ---
  const s1 = await run("search", { query: "TODO", include: "*.js" });
  assert.match(s1, /app\.js:2/);
  const s2 = await run("search", { query: "const\\s+[xy]", regex: true, path: "src" });
  assert.match(s2, /app\.js:1/);
  assert.match(s2, /util\.js:1/);
  const s3 = await run("search", { query: "TODO", include: "*.css" });
  assert.match(s3, /Inga träffar/);
  await assert.rejects(() => run("search", { query: "(", regex: true }), /regex/i);

  // --- diff_files ---
  await fs.writeFile(path.join(work, "a.txt"), "rad1\nrad2\nrad3\n");
  await fs.writeFile(path.join(work, "b.txt"), "rad1\nrad2 ändrad\nrad3\nrad4\n");
  const d1 = await run("diff_files", { a: "a.txt", b: "b.txt" });
  assert.match(d1, /- rad2/);
  assert.match(d1, /\+ rad2 ändrad/);
  assert.match(d1, /\+ rad4/);
  assert.match(d1, /3 ändrade rader/);
  assert.match(await run("diff_files", { a: "a.txt", b: "a.txt" }), /identiska/);

  // --- move_path / copy_path / delete_path ---
  await run("copy_path", { from: "a.txt", to: "backup/a-copy.txt" });
  assert.equal(await fs.readFile(path.join(work, "backup", "a-copy.txt"), "utf8"), "rad1\nrad2\nrad3\n");
  await run("move_path", { from: "backup/a-copy.txt", to: "backup/b-copy.txt" });
  await assert.rejects(fs.access(path.join(work, "backup", "a-copy.txt")));
  assert.equal(await fs.readFile(path.join(work, "backup", "b-copy.txt"), "utf8"), "rad1\nrad2\nrad3\n");
  await assert.rejects(() => run("delete_path", { path: "backup" }), /recursive/);
  assert.match(await run("delete_path", { path: "backup", recursive: true }), /Raderade backup/);
  await assert.rejects(fs.access(path.join(work, "backup")));
  await assert.rejects(() => run("delete_path", { path: "." }), /arbetskatalogen/);
  await assert.rejects(() => run("copy_path", { from: "a.txt", to: "../rymning.txt" }), /utanför/);
  await assert.rejects(() => run("delete_path", { path: ".." }), /utanför/);
  await assert.rejects(() => run("move_path", { from: "finns-inte.txt", to: "x.txt" }), /finns inte/);

  // --- archive (zip/unzip) ---
  await run("archive", { action: "zip", path: "src", to: "src.zip" });
  assert.ok((await fs.stat(path.join(work, "src.zip"))).size > 0);
  await run("archive", { action: "unzip", path: "src.zip", to: "utpackad" });
  const unzipped = await run("glob", { pattern: "**/*.js", path: "utpackad" });
  assert.match(unzipped, /app\.js/);
  await assert.rejects(() => run("archive", { action: "zip", path: "finns-inte" }), /Hittade inte/);
  await assert.rejects(() => run("archive", { action: "nope", path: "src" }), /action/);

  // --- calc ---
  assert.equal(await run("calc", { expression: "(2+3)*sqrt(16)" }), "(2+3)*sqrt(16) = 20");
  assert.match(await run("calc", { expression: "2^10 + min(3, 5)" }), /= 1027/);
  assert.match(await run("calc", { expression: "round(pi*100)/100" }), /= 3\.14/);
  await assert.rejects(() => run("calc", { expression: "process.exit(1)" }), /Okänd funktion|tillåter/);
  await assert.rejects(() => run("calc", { expression: "1+*" }), /uttrycket/);
  await assert.rejects(() => run("calc", { expression: "" }), /expression/);

  // --- http_request ---
  const h1 = await run("http_request", {
    url: base + "/echo",
    method: "POST",
    headers: { "X-Test": "abc" },
    json: { hej: "värld" },
  });
  assert.match(h1, /HTTP 200/);
  assert.match(h1, /"method": "POST"/);
  assert.match(h1, /"auth": "abc"/);
  assert.match(h1, /"hej": "värld"/);
  const h2 = await run("http_request", { url: base + "/saknas" });
  assert.match(h2, /HTTP 404/);
  await assert.rejects(() => run("http_request", { url: "file:///etc/passwd" }), /http/);
  await assert.rejects(() => run("http_request", { url: base + "/echo", method: "TRACE" }), /Metoden/);

  // --- web_search (mockad sökmotor) ---
  const ws = await run("web_search", { query: "chill ai" }, { ...cfg, webSearchUrl: base + "/search" });
  assert.match(ws, /1\. Exempel A/);
  assert.match(ws, /https:\/\/example\.com\/a/);
  assert.match(ws, /2\. Exempel B/);
  assert.match(ws, /Första träffen/);
  assert.match(ws, /Sökträffar för "chill ai"/);

  // --- sysinfo ---
  const si = await run("sysinfo", {});
  assert.match(si, /OS:/);
  assert.match(si, /Node:/);
  assert.match(si, /CPU:/);
  assert.match(si, /Minne:/);
  assert.match(si, /Verktyg:/);
  assert.match(si, /Tid:/);

  // --- file_info med hash ---
  const fi = await run("file_info", { path: "a.txt", hash: "sha256" });
  assert.match(fi, /hash \(sha256\): [0-9a-f]{64}/);
  await assert.rejects(() => run("file_info", { path: "a.txt", hash: "nope" }), /sha256/);

  // --- inbyggda plugins (plugins/) ---
  delete process.env.CHILL_TOOLS_DIRS;
  const dirs = toolDirs(work);
  assert.ok(dirs.includes(bundledToolsDir()), "inbyggda plugin-mappen ska vara med i toolDirs");
  const ext = await loadExternalTools(work);
  for (const name of ["todo", "codec", "notify", "speak", "weather"]) {
    assert.ok(ext.has(name), "inbyggd plugin saknas: " + name);
  }
  // codec
  assert.equal(await run("codec", { op: "base64-encode", text: "Chill AI" }), Buffer.from("Chill AI").toString("base64"));
  assert.equal(await run("codec", { op: "base64-decode", text: Buffer.from("Hej å").toString("base64") }), "Hej å");
  assert.equal(await run("codec", { op: "url-encode", text: "å ä ö&" }), encodeURIComponent("å ä ö&"));
  assert.equal(await run("codec", { op: "url-decode", text: encodeURIComponent("å ä ö&") }), "å ä ö&");
  assert.equal(await run("codec", { op: "hex-encode", text: "AB" }), "4142");
  assert.equal(await run("codec", { op: "hex-decode", text: "4142" }), "AB");
  assert.equal(await run("codec", { op: "sha256", text: "abc" }), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  await assert.rejects(() => run("codec", { op: "nope", text: "x" }), /stöds inte/);
  // todo
  assert.match(await run("todo", { action: "add", text: "Skriv tester" }), /Skriv tester/);
  assert.match(await run("todo", { action: "add", items: ["Kör dem", "Rapportera"] }), /Kör dem/);
  assert.match(await run("todo", { action: "done", index: 1 }), /\[x\] 1\. Skriv tester/);
  assert.match(await run("todo", { action: "list" }), /\[ \] 2\. Kör dem/);
  assert.match(await run("todo", { action: "undone", index: 1 }), /\[ \] 1\. Skriv tester/);
  const todoFile = JSON.parse(await fs.readFile(path.join(work, ".chill", "todo.json"), "utf8"));
  assert.equal(todoFile.items.length, 3);
  assert.equal(todoFile.items.filter((i) => i.done).length, 0);
  assert.match(await run("todo", { action: "done", index: 1 }), /\[x\] 1\./);
  assert.match(await run("todo", { action: "remove", index: 3 }), /Tog bort "Rapportera"/);
  await assert.rejects(() => run("todo", { action: "done", index: 99 }), /index/);
  assert.match(await run("todo", { action: "clear" }), /Rensade/);
  assert.match(await run("todo", { action: "list" }), /tom/);

  // --- write_file: tomt innehåll avvisas (ett trasigt modellsvar ska inte skapa tomma filer) ---
  await assert.rejects(() => run("write_file", { path: "tom.txt" }), /content/);
  await assert.rejects(() => run("write_file", { path: "tom.txt", content: "" }), /tom fil|allowEmpty/);
  assert.match(await run("write_file", { path: "tom.txt", content: "", allowEmpty: true }), /Skrev 0 tecken/);
  assert.equal(await fs.readFile(path.join(work, "tom.txt"), "utf8"), "");

  // --- create_shortcut: riktig .lnk, inte en textrad ---
  if (process.platform === "win32") {
    await fs.writeFile(path.join(work, "start.bat"), "@echo off\r\necho hej\r\n", "utf8");
    const sc = await run("create_shortcut", { target: "start.bat", path: "Min app", description: "testgenväg" });
    assert.match(sc, /Genväg skapad/);
    assert.match(sc, /Min app\.lnk/);
    const lnkPath = path.join(work, "Min app.lnk");
    const st = await fs.stat(lnkPath);
    assert.ok(st.size > 100, "en riktig .lnk är större än en textrad");
    const target = execFileSync("powershell.exe", [
      "-NoProfile",
      "-Command",
      `$ws = New-Object -ComObject WScript.Shell; ($ws.CreateShortcut('${lnkPath.replace(/'/g, "''")}')).TargetPath`,
    ]).toString().trim();
    assert.equal(path.basename(target).toLowerCase(), "start.bat");
    await assert.rejects(() => run("create_shortcut", { target: "finns-inte.bat" }), /finns inte/);
    await assert.rejects(() => run("create_shortcut", { target: "start.bat", path: "..\\utanfor.lnk" }), /utanför/);
  }

  console.log("OK - nya verktyg: glob, search(regex/include), diff, filoperationer, zip, calc, http_request, web_search, sysinfo, hash");
  console.log("OK – inbyggda plugins: codec, todo, notify, speak, weather");
} finally {
  srv.close();
  await fs.rm(work, { recursive: true, force: true });
}
