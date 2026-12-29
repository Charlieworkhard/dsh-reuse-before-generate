import readline from "node:readline";
import {
  SERVER_INSTRUCTIONS,
  SERVER_NAME,
  VERSION,
} from "./constants.js";
import { formatResearch } from "./format.js";
import { runResearch } from "./research.js";
import { TOOLS, TOOL_NAMES_SET } from "./tools.js";
import { errorMessage, isPlainObject, truncate } from "./util.js";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const FALLBACK_PROTOCOL_VERSION = "2024-11-05";

function hasId(message) {
  return Object.prototype.hasOwnProperty.call(message, "id");
}

export function createMcpServer(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const search = options.search || runResearch;
  const format = options.format || formatResearch;
  const debug = options.debug ?? process.env.REUSE_MCP_DEBUG === "1";

  function send(message) {
    if (!message || output.destroyed) return;
    output.write(`${JSON.stringify(message)}\n`);
  }

  function sendResult(id, result) {
    send({ jsonrpc: "2.0", id, result });
  }

  function sendError(id, code, message) {
    send({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message },
    });
  }

  async function handleToolCall(id, params) {
    const name = params?.name;
    const args = params?.arguments ?? {};

    if (typeof name !== "string" || !TOOL_NAMES_SET.has(name)) {
      sendError(id, -32602, `Unknown tool: ${String(name)}`);
      return;
    }

    if (!isPlainObject(args)) {
      sendError(id, -32602, "Tool arguments must be a JSON object.");
      return;
    }

    try {
      const research = await search(args);
      const text = format(research);
      sendResult(id, {
        content: [{ type: "text", text }],
      });
    } catch (error) {
      sendResult(id, {
        content: [
          {
            type: "text",
            text: `复用检索失败：${truncate(errorMessage(error), 500)}`,
          },
        ],
        isError: true,
      });
    }
  }

  async function handleMessage(message) {
    if (!isPlainObject(message)) {
      sendError(null, -32600, "Invalid JSON-RPC request.");
      return;
    }

    const { id, method, params } = message;
    const isRequest = hasId(message);

    if (method === "initialize") {
      if (!isRequest) return;
      const requested = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : FALLBACK_PROTOCOL_VERSION;
      sendResult(id, {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: SERVER_NAME,
          version: VERSION,
        },
        instructions: SERVER_INSTRUCTIONS,
      });
      return;
    }

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return;
    }

    if (method === "ping") {
      if (isRequest) sendResult(id, {});
      return;
    }

    if (method === "tools/list") {
      if (isRequest) sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === "tools/call") {
      if (isRequest) await handleToolCall(id, params);
      return;
    }

    if (isRequest) {
      sendError(id, -32601, `Method not found: ${String(method)}`);
    }
  }

  const rl = readline.createInterface({
    input,
    crlfDelay: Infinity,
    terminal: false,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch (error) {
      sendError(null, -32700, `Parse error: ${truncate(errorMessage(error), 200)}`);
      return;
    }

    handleMessage(message).catch((error) => {
      if (debug) {
        process.stderr.write(`[reuse-mcp] request failed: ${errorMessage(error)}\n`);
      }
      if (isPlainObject(message) && hasId(message)) {
        sendError(message.id, -32603, "Internal error");
      }
    });
  });

  rl.on("close", () => {
    if (debug) process.stderr.write("[reuse-mcp] stdin closed\n");
  });

  return {
    close() {
      rl.close();
    },
  };
}

export function startMcpServer(options = {}) {
  const server = createMcpServer(options);
  const shutdown = () => {
    server.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}
