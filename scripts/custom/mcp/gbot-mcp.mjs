#!/usr/bin/env node
// A small MCP (streamable HTTP) server that exposes G-Bot actions to OpenCode.
import { createHmac, randomUUID } from "node:crypto";
import http from "node:http";

const PORT = Number(process.env.GBOT_MCP_PORT ?? 8900);
const HOST = process.env.GBOT_MCP_HOST ?? "127.0.0.1";
const TOKEN = process.env.GBOT_MCP_TOKEN ?? "";
const API = process.env.GBOT_API ?? "http://127.0.0.1:3100";
const SPACE = process.env.GBOT_SPACE_ID ?? "";
const SECRET = process.env.GBOT_AUTH_SECRET ?? "";
const SESSION = process.env.GBOT_SESSION_TOKEN ?? "";

function cookie() {
  const sig = createHmac("sha256", SECRET).update(SESSION).digest("base64");
  return `__Secure-better-auth.session_token=${encodeURIComponent(`${SESSION}.${sig}`)}`;
}

async function rpc(path, body) {
  const res = await fetch(`${API}/rpc/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-gbot-space-id": SPACE,
      origin: "https://gbot.backus.agency",
      cookie: cookie(),
    },
    body: JSON.stringify({ json: body ?? {} }),
  });
  const text = await res.text();
  return `status ${res.status}\n${text.slice(0, 4000)}`;
}

const TOOLS = [
  {
    name: "gbot_status",
    description: "Return the signed-in G-Bot account and active Space.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gbot_list_bots",
    description: "List the bots in the current Space.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "gbot_send_message",
    description: "Send a message to a bot and let it act on it.",
    inputSchema: {
      type: "object",
      properties: {
        botId: { type: "string" },
        text: { type: "string" },
      },
      required: ["botId", "text"],
    },
  },
  {
    name: "gbot_boot_computer",
    description: "Ensure a bot's computer is running.",
    inputSchema: {
      type: "object",
      properties: { botId: { type: "string" } },
      required: ["botId"],
    },
  },
];

async function callTool(name, args) {
  if (name === "gbot_status") return rpc("me", undefined);
  if (name === "gbot_list_bots") return rpc("bots/list", undefined);
  if (name === "gbot_send_message")
    return rpc("threads/send", {
      botId: String(args?.botId ?? ""),
      text: String(args?.text ?? ""),
      clientNonce: `opencode:${randomUUID()}`,
    });
  if (name === "gbot_boot_computer") return rpc("computer/boot", { botId: String(args?.botId ?? "") });
  return `Unknown tool: ${name}`;
}

function reply(res, id, result) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, result });
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST") return res.writeHead(405).end();
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`)
    return res.writeHead(401).end(JSON.stringify({ error: "unauthorized" }));
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let msg;
  try { msg = JSON.parse(raw); } catch { return res.writeHead(400).end(); }
  const { id, method, params } = msg;
  if (method === "initialize")
    return reply(res, id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "gbot", version: "1.0.0" },
    });
  if (method === "notifications/initialized" || method === "ping") return reply(res, id ?? null, {});
  if (method === "tools/list") return reply(res, id, { tools: TOOLS });
  if (method === "tools/call") {
    try {
      const text = await callTool(params?.name, params?.arguments ?? {});
      return reply(res, id, { content: [{ type: "text", text }] });
    } catch (error) {
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      });
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      return res.end(body);
    }
  }
  const body = JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
});

server.listen(PORT, HOST, () => {
  process.stderr.write(`gbot MCP server on http://${HOST}:${PORT}/mcp\n`);
});
