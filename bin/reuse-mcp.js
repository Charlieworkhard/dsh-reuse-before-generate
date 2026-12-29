#!/usr/bin/env node
import { formatResearch } from "../src/format.js";
import { runResearch } from "../src/research.js";
import { startMcpServer } from "../src/server.js";
import { errorMessage } from "../src/util.js";

const argv = process.argv.slice(2);

function printHelp() {
  process.stdout.write(
    [
      "Usage:",
      "  dsh-reuse [query] [--json]   Run one search in the terminal.",
      "  dsh-reuse                    Start the MCP server over stdio.",
      "  dsh-reuse --mcp              Force MCP server mode.",
      "",
      "Examples:",
      '  dsh-reuse "terminal markdown viewer"',
      "  dsh-reuse --json vector database",
      "",
      "MCP mode normally needs no arguments and is started by DSH.",
      "",
    ].join("\n"),
  );
}

if (argv.includes("--help") || argv.includes("-h")) {
  printHelp();
  process.exit(0);
}

if (argv.length === 0 || argv.includes("--mcp")) {
  startMcpServer();
} else {
  const jsonMode = argv.includes("--json");
  const query = argv.filter((arg) => arg !== "--json").join(" ").trim();

  if (!query) {
    printHelp();
    process.exit(0);
  }

  try {
    const research = await runResearch({
      query,
      compact: false,
      includeWebQueries: true,
      maxResults: 3,
      maxTotalResults: 12,
    });
    process.stdout.write(
      jsonMode ? `${JSON.stringify(research, null, 2)}\n` : formatResearch(research),
    );
  } catch (error) {
    process.stderr.write(`Search failed: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
