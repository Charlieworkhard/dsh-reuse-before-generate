import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import readline from "node:readline";

const bin = fileURLToPath(new URL("../bin/reuse-mcp.js", import.meta.url));

function startServer() {
  const child = spawn(process.execPath, [bin], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      REUSE_MCP_TIMEOUT_MS: "15000",
      REUSE_MCP_CACHE_TTL_MS: "0",
    },
  });

  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  const pending = new Map();
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    const message = JSON.parse(line);
    const waiter = pending.get(message.id);
    if (waiter) {
      pending.delete(message.id);
      waiter.resolve(message);
    }
  });

  function request(message, timeoutMs = 50_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(message.id);
        reject(new Error(`Timed out waiting for id ${message.id}. stderr: ${stderr}`));
      }, timeoutMs);
      pending.set(message.id, {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
      });
      child.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  return { child, request, getStderr: () => stderr };
}

test("real stdio MCP server completes initialize and a networked tool call", async (t) => {
  const server = startServer();
  t.after(() => {
    server.child.kill();
  });

  const initialized = await server.request({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "network-e2e", version: "1" },
    },
  });
  assert.equal(initialized.result.protocolVersion, "2025-06-18");
  assert.match(initialized.result.instructions, /check_before_building/);

  const response = await server.request({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: {
      name: "check_before_building",
      arguments: {
        queries: ["terminal markdown viewer"],
        ecosystems: ["github", "npm"],
        maxResults: 2,
        includeWebQueries: false,
      },
    },
  });

  assert.equal(
    response.result?.isError,
    undefined,
    `tool call failed: ${JSON.stringify(response)} ${server.getStderr()}`,
  );
  const text = response.result.content[0].text;
  assert.match(text, /# 造轮子前先找轮子/);
  assert.match(text, /## 来源覆盖/);
  assert.match(text, /\| GitHub \| (可用|失败)/);
  assert.match(text, /\| (?:GitHub|npm) \| 可用/);
});
