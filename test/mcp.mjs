// Test: MCP-verktyg laddas från stdio-server och kan anropas via executeTool.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMcpTools, mcpStatus, resetMcp } from "../lib/mcp.mjs";
import { executeTool, toolHelp } from "../lib/tools.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverFile = path.join(here, "mcp-server.mjs");
process.env.CHILL_MCP_SERVERS = JSON.stringify({ mock: { command: process.execPath, args: [serverFile] } });
const workdir = await fs.mkdtemp(path.join(os.tmpdir(), "chill-mcp-test-"));
const config = { mcpServers: {}, maxOutputChars: 2000 };

try {
  const tools = await loadMcpTools(config);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "mcp__mock__echo");
  assert.match(toolHelp(tools), /mcp__mock__echo/);
  const out = await executeTool(workdir, "mcp__mock__echo", { text: "hej" }, config);
  assert.equal(out, "mcp echo: hej");
  const st = await mcpStatus({ mcpServers: { mock: { command: "x" } } });
  // Status använder clients-nyckeln "mock" från CHILL_MCP_SERVERS-körningen.
  assert.equal(st.length, 1);
  assert.equal(st[0].connected, true);
  assert.equal(st[0].tools.length, 1);

  // Fel i verktyget ska bli ett tydligt ToolError-liknande fel.
  await assert.rejects(executeTool(workdir, "mcp__mock__finns_inte", {}, config), /Okänt verktyg/);
  console.log("OK – MCP: initialize, tools/list, tools/call och status");
} finally {
  resetMcp();
  delete process.env.CHILL_MCP_SERVERS;
  await fs.rm(workdir, { recursive: true, force: true });
}
