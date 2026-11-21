#!/usr/bin/env node
// A small MCP (streamable HTTP) server that exposes OpenCode to G-Bot.
// Tools: opencode_status, opencode_run, opencode_fix.
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";

const PORT = Number(process.env.OPENCODE_MCP_PORT ?? 8799);
const HOST = process.env.OPENCODE_MCP_HOST ?? "127.0.0.1";
const TOKEN = process.env.OPENCODE_MCP_TOKEN ?? "";
const DEFAULT_CWD = process.env.OPENCODE_MCP_CWD ?? "C:\\Users\\TBA\\Projects\\rakazo";
const TIMEOUT_MS = Number(process.env.OPENCODE_MCP_TIMEOUT_MS ?? 10 * 60 * 1000);
const OPENCODE_BIN =
  process.env.OPENCODE_BIN ??
  path.join(process.env.APPDATA ?? "", "npm", "node_modules", "opencode-ai", "bin", "opencode.exe");

function runOpenCode(prompt, cwd, auto) {
  return new Promise((resolve) => {
    const args = ["run", "--print-logs", ...(auto ? ["--auto"] : []), prompt];
    const child = spawn(OPENCODE_BIN, args, { cwd, env: process.env });
    let out = "";
    let err = "";
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, text: `${out}\n${err}\n[timed out after ${TIMEOUT_MS}ms]`.trim() });
    }, TIMEOUT_MS);
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("error", (e) => finish({ ok: false, text: `${out}\n${err}\n${e.message}`.trim() }));
    child.on("close", (code) => finish({ ok: code === 0, text: `${out}\n${err}`.trim() }));
  });
}

const TOOLS = [
  {
    name: "opencode_status",
    description: "Report the OpenCode version and working directory.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "opencode_run",
    description: "Run an OpenCode task in the repository and return its final output.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The task or question for OpenCode." },
        cwd: { type: "string", description: "Optional working directory." },
      },
      required: ["prompt"],
    },
  },
  {
    name: "opencode_fix",
    description:
      "Diagnose an error and apply a fix. mode=pr opens a pull request; mode=deploy build-gates and deploys the fix, reverting on failure.",
    inputSchema: {
      type: "object",
      properties: {
        error: { type: "string", description: "The error text or failing command output." },
        context: { type: "string", description: "Optional surrounding context or recent changes." },
        cwd: { type: "string", description: "Optional working directory." },
        mode: {
          type: "string",
          enum: ["pr", "deploy"],
          description: "pr: branch and open a pull request. deploy: apply, build, deploy, verify.",
        },
      },
      required: ["error"],
    },
  },
];

async function callTool(name, args) {
  if (name === "opencode_status") {
    return `OpenCode bridge ready · cwd=${DEFAULT_CWD}`;
  }
  if (name === "opencode_run") {
    const r = await runOpenCode(String(args?.prompt ?? ""), String(args?.cwd ?? DEFAULT_CWD), false);
    return r.text || "(no output)";
  }
  if (name === "opencode_fix") {
    const mode = args?.mode === "deploy" ? "deploy" : "pr";
    const shared = [
      "You are the automated repository error fixer. Work in the current repository.",
      "Diagnose the error, make the smallest safe fix, and run the relevant checks.",
      "",
      `Error:\n${String(args?.error ?? "")}`,
      args?.context ? `\nContext:\n${String(args.context)}` : "",
    ];
    const prompt =
      mode === "deploy"
        ? [
            ...shared,
            "",
            "You may fully deploy this repair.",
            "Run the build gate: docker build -f infra/compose/Dockerfile -t gbot-app:local .",
            "If the build is green, deploy from C:\\Users\\TBA\\rakazo with:",
            "  docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate api web worker supervisor",
            "Then verify http://127.0.0.1:3100/health and http://127.0.0.1:5173/ return 200.",
            "If any step fails, revert your changes, do not deploy, and report the failure.",
            "Do not merge to main. Report the files changed, commands run, and verification results.",
          ].join("\n")
        : [
            ...shared,
            "Create a new branch named fix/<short-slug>; never commit to the current branch.",
            "Commit the change, push the branch, and open a pull request with `gh pr create`.",
            "Do not merge the pull request and do not deploy. Report the PR URL, files changed, and commands run.",
          ].join("\n");
    const r = await runOpenCode(prompt, String(args?.cwd ?? DEFAULT_CWD), true);
    return r.text || "(no output)";
  }
  return `Unknown tool: ${name}`;
}

function reply(res, id, result) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, result });
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function replyError(res, id, code, message) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
  res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return;
  }
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let msg;
  try { msg = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
  const { id, method, params } = msg;
  if (method === "initialize") {
    reply(res, id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "opencode", version: "1.0.0" },
    });
    return;
  }
  if (method === "notifications/initialized" || method === "ping") {
    reply(res, id ?? null, {});
    return;
  }
  if (method === "tools/list") {
    reply(res, id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    try {
      const text = await callTool(params?.name, params?.arguments ?? {});
      reply(res, id, { content: [{ type: "text", text }] });
    } catch (error) {
      replyError(res, id, -32603, error instanceof Error ? error.message : String(error));
    }
    return;
  }
  replyError(res, id, -32601, `Method not found: ${method}`);
});

server.listen(PORT, HOST, () => {
  process.stderr.write(`opencode MCP server on http://${HOST}:${PORT}/mcp\n`);
});
