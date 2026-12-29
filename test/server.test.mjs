import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { createMcpServer } from "../src/server.js";

function createHarness(overrides = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map();
  let buffer = "";

  output.setEncoding("utf8");
  output.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      const key = message.id ?? null;
      const waiter = pending.get(key);
      if (waiter) {
        pending.delete(key);
        waiter(message);
      }
    }
  });

  const server = createMcpServer({
    input,
    output,
    search: async () => ({ marker: true }),
    format: () => "FAKE_OUTPUT",
    ...overrides,
  });

  function send(message, expectedId = message.id) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(expectedId ?? null);
        reject(new Error(`Timed out waiting for response id ${expectedId}`));
      }, 2000);
      pending.set(expectedId ?? null, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      input.write(`${JSON.stringify(message)}\n`);
    });
  }

  function sendRaw(line, expectedId = null) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(expectedId);
        reject(new Error("Timed out waiting for error response"));
      }, 2000);
      pending.set(expectedId, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      input.write(`${line}\n`);
    });
  }

  return {
    send,
    sendRaw,
    close() {
      input.end();
      server.close();
    },
  };
}

test("MCP server negotiates, lists tools, and executes a tool call", async (t) => {
  const harness = createHarness();
  t.after(() => harness.close());

  const initialized = await harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
  });
  assert.equal(initialized.result.protocolVersion, "2025-06-18");
  assert.equal(initialized.result.serverInfo.name, "dsh-reuse-before-generate");
  assert.match(initialized.result.instructions, /check_before_building/);

  const listed = await harness.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(
    listed.result.tools.map((tool) => tool.name),
    ["check_before_building", "reuse_before_generate"],
  );

  const called = await harness.send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "check_before_building", arguments: { query: "markdown viewer" } },
  });
  assert.deepEqual(called.result.content, [{ type: "text", text: "FAKE_OUTPUT" }]);
  assert.equal(called.result.isError, undefined);

  const unknownTool = await harness.send({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "missing", arguments: {} },
  });
  assert.equal(unknownTool.error.code, -32602);
});

test("MCP server falls back to a supported protocol and reports parse errors", async (t) => {
  const harness = createHarness();
  t.after(() => harness.close());

  const initialized = await harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2099-01-01" },
  });
  assert.equal(initialized.result.protocolVersion, "2024-11-05");

  const parseError = await harness.sendRaw("{not json", null);
  assert.equal(parseError.error.code, -32700);
});

test("MCP server turns tool execution failures into isError results", async (t) => {
  const harness = createHarness({
    search: async () => {
      throw new Error("upstream unavailable");
    },
  });
  t.after(() => harness.close());

  const response = await harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "reuse_before_generate", arguments: {} },
  });
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /upstream unavailable/);
});
