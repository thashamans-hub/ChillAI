// Minimal MCP-server över stdio för test: initialize, tools/list, tools/call.
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");

rl.on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id == null) return; // notification
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mock-mcp", version: "1.0" } } });
  } else if (msg.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "echo",
            description: "Ekar tillbaka text",
            inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          },
        ],
      },
    });
  } else if (msg.method === "tools/call") {
    const args = msg.params?.arguments || {};
    if (msg.params?.name === "echo") send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "mcp echo: " + String(args.text ?? "") }] } });
    else send({ jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text: "okänt verktyg " + msg.params?.name }] } });
  } else {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found: " + msg.method } });
  }
});
