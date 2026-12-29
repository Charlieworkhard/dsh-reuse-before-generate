import test from "node:test";
import assert from "node:assert/strict";
import {
  buildQueries,
  cleanQuery,
  escapeMarkdown,
  markdownUrl,
  normalizePackageName,
} from "../src/util.js";

test("cleanQuery removes English request framing", () => {
  assert.equal(
    cleanQuery("I want to build a terminal markdown viewer"),
    "terminal markdown viewer",
  );
  assert.equal(
    cleanQuery("Create a library for parsing PDF files"),
    "parsing PDF files",
  );
});

test("cleanQuery preserves Chinese and technical characters", () => {
  assert.equal(
    cleanQuery("我想开发一个帮助 AI 找轮子的 MCP"),
    "帮助 AI 找轮子的 MCP",
  );
  assert.equal(
    cleanQuery("请帮我实现一个命令行 Markdown 查看器"),
    "命令行 Markdown 查看器",
  );
  assert.equal(cleanQuery("C++ / Rust parser.v2"), "C++ / Rust parser.v2");
});

test("cleanQuery does not strip verbs from capability terms", () => {
  assert.equal(cleanQuery("build system"), "build system");
  assert.equal(cleanQuery("build tool"), "build tool");
  assert.equal(cleanQuery("write file"), "write file");
  assert.equal(cleanQuery("create-react-app"), "create-react-app");
  assert.equal(
    cleanQuery("static site generator build tool"),
    "static site generator build tool",
  );
  assert.equal(cleanQuery("开发工具"), "开发工具");
});

test("cleanQuery handles more conversational prefixes", () => {
  assert.equal(
    cleanQuery("Can you build a terminal markdown viewer"),
    "terminal markdown viewer",
  );
  assert.equal(cleanQuery("I need a library for parsing PDF files"), "parsing PDF files");
  assert.equal(cleanQuery("Please build me a parser"), "parser");
  assert.equal(cleanQuery("开发一个帮助 AI 找轮子的 MCP"), "帮助 AI 找轮子的 MCP");
});

test("composed queries are bounded before they reach a public API", () => {
  const queries = buildQueries({
    query: "x".repeat(300),
    keywords: Array.from({ length: 20 }, () => "y".repeat(100)),
  });
  assert.ok(queries.length > 0);
  for (const query of queries) {
    assert.ok(query.length <= 160, `query is too long (${query.length})`);
  }
});

test("buildQueries accepts explicit queries and ignores lower-priority fields", () => {
  assert.deepEqual(
    buildQueries({
      queries: ["terminal markdown", "Terminal Markdown", "cli markdown viewer", "tui", "extra"],
      query: "ignored query",
      keywords: ["ignored"],
    }),
    ["terminal markdown", "cli markdown viewer", "tui", "extra"],
  );
});

test("buildQueries derives queries from description and keywords", () => {
  const queries = buildQueries({
    description: "I want to build a terminal markdown viewer",
    keywords: ["markdown", "terminal"],
  });
  assert.deepEqual(queries, [
    "terminal markdown viewer",
    "markdown terminal",
    "terminal markdown viewer markdown terminal",
  ]);
});

test("buildQueries falls back to keywords and returns an empty list without input", () => {
  assert.deepEqual(buildQueries({ keywords: "vector database" }), [
    "vector database",
  ]);
  assert.deepEqual(buildQueries({}), []);
});

test("package names are normalized for manifest matching", () => {
  assert.equal(normalizePackageName("Requests"), "requests");
  assert.equal(normalizePackageName("my_package"), "my-package");
  assert.equal(normalizePackageName("serde_json"), "serde-json");
});

test("markdown URLs and text are made safe", () => {
  assert.equal(markdownUrl("javascript:alert(1)"), null);
  assert.equal(markdownUrl("https://example.com/a(b)"), "https://example.com/a%28b%29");
  assert.equal(escapeMarkdown("<script>alert('x')</script>"), "\\<script\\>alert('x')\\</script\\>");
});
