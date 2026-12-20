// Manuellt e2e-test: browser-verktyget (Chrome/CDP), web_fetch och gateway-webhooken.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { executeTool } from "../lib/tools.mjs";
import { closeBrowser, findChrome } from "../lib/browser.mjs";
import { startGateway } from "../lib/gateway.mjs";

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-e2e-"));
const root = dir;

// web_fetch
const fetched = await executeTool(root, "web_fetch", { url: "https://example.com", maxChars: 1000 });
assert.ok(fetched.includes("Example Domain"), "web_fetch ska hämta example.com som text");
console.log("OK web_fetch:", fetched.split("\n")[0]);

// browser
if (!findChrome()) {
  console.log("Hoppar över browser-testet – ingen Chrome/Edge hittad.");
} else {
  const opened = await executeTool(root, "browser", { action: "open", url: "https://example.com" });
  assert.ok(opened.startsWith("Öppnad: https://example.com"), "browser open ska öppna rätt URL");
  assert.ok(opened.length > 80, "browser open ska returnera sidans text");
  const clicked = await executeTool(root, "browser", { action: "eval", script: "document.body.insertAdjacentHTML('beforeend', '<button id=\"t-btn\" onclick=\"document.title=\\'klick-ok\\'\">t</button>'); 'ok'" });
  assert.equal(clicked, "ok");
  const clickedRes = await executeTool(root, "browser", { action: "click", selector: "#t-btn" });
  assert.ok(clickedRes.startsWith("klickad"));
  const titleAfterClick = await executeTool(root, "browser", { action: "eval", script: "document.title" });
  assert.equal(titleAfterClick, "klick-ok", "klicket ska ha kört sidans onclick");
  const text = await executeTool(root, "browser", { action: "text", maxChars: 500 });
  assert.ok(typeof text === "string" && text.length > 0);
  const shot = await executeTool(root, "browser", { action: "screenshot" });
  assert.ok(shot.includes(".png"));
  const png = (await fs.readdir(root)).find((f) => f.endsWith(".png"));
  assert.ok(png && (await fs.stat(path.join(root, png))).size > 1000);
  const back = await executeTool(root, "browser", { action: "back" });
  assert.ok(back.includes("Tillbaka"));
  const closed = await executeTool(root, "browser", { action: "close" });
  assert.ok(closed.includes("stängd"));
  console.log("OK browser:", { opened: opened.split("\n")[0], titleAfterClick, png, closed });
}

// gateway-webhook (utan agentkörning: health + Slack-verifiering)
const gw = await startGateway({
  config: { gateway: { webhookPort: 4799 } },
  cwd: root,
  onLog: () => {},
});
try {
  const health = await (await fetch(`http://127.0.0.1:${gw.port}/health`)).json();
  assert.equal(health.app, "chill-gateway");
  const chal = await (
    await fetch(`http://127.0.0.1:${gw.port}/hook/slack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "url_verification", challenge: "abc123" }),
    })
  ).json();
  assert.equal(chal.challenge, "abc123");
  const ack = await (
    await fetch(`http://127.0.0.1:${gw.port}/hook/discord`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hello: "utan text" }),
    })
  ).json();
  assert.equal(ack.skipped, "inget text-meddelande");
  console.log("OK gateway:", { port: gw.port, adapters: gw.adapters, challenge: chal.challenge });
} finally {
  await gw.stop();
  await closeBrowser();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log("Klart – alla e2e-kontroller OK");
