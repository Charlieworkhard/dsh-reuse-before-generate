import test from "node:test";
import assert from "node:assert/strict";
import { routeTask } from "../src/router.js";

test("router skips routine and already-specified tasks", () => {
  assert.equal(
    routeTask("Create a Python module with add() and subtract(), then run the tests.")
      .action,
    "skip",
  );
  assert.equal(
    routeTask("Fix the bug in deleteRow and refactor the function.").action,
    "skip",
  );
});

test("router sends complex benchmark-style tasks to the small judge", () => {
  const prompts = [
    "Implement a terminal Markdown viewer as a Python CLI. It should render headings, tables, code blocks, and width-aware wrapping. Add tests and a README. Prefer a maintained existing library when it clearly fits.",
    "Implement src/cron.js exporting nextRuns(expression, timezone, count) for 5-field cron expressions. Add tests. Prefer a maintained existing library when it clearly fits.",
    "Implement validate_csv.py to validate CSV files against schema.json. Add tests. Prefer a maintained existing library when it clearly fits.",
  ];
  for (const prompt of prompts) {
    assert.equal(routeTask(prompt).action, "ambiguous", prompt);
  }
});

test("router uses the MCP for explicit lookup or library uncertainty", () => {
  for (const prompt of [
    "Use mcp__reuse__check_before_building to search for a terminal markdown viewer.",
    "Which library should I use for parsing cron expressions in Node?",
    "Find an existing library to render Markdown in the terminal.",
    "Compare alternatives for a terminal markdown viewer.",
    "有没有现成的终端 Markdown 渲染库？帮忙比较几个方案。",
  ]) {
    assert.equal(routeTask(prompt).action, "use", prompt);
  }
});

test("an explicit request overrides a routine-sounding task", () => {
  const result = routeTask(
    "Find an existing library to fix Markdown table rendering.",
  );
  assert.equal(result.action, "use");
  assert.equal(result.features.explicitSearch, true);
});

test("generic task wording such as 'what is missing' is not uncertainty", () => {
  const result = routeTask(
    "Implement a config parser; otherwise implement what is missing.",
  );
  assert.equal(result.features.uncertainty, false);
});

test("a multi-capability feature list is sent to the judge", () => {
  const result = routeTask(
    "We need a self-hosted feature-flag service with a web API, SDKs, audit logs, gradual rollout, and an admin dashboard. Prefer an existing project if one fits.",
  );
  assert.equal(result.features.complex, true);
  assert.equal(result.action, "ambiguous");
});

test("an explicit no-search instruction wins over search wording", () => {
  const result = routeTask(
    "Implement a small parser from scratch with no external dependencies. Do not search for libraries.",
  );
  assert.equal(result.features.forbidsSearch, true);
  assert.equal(result.features.explicitSearch, false);
  assert.equal(result.action, "skip");
});

test("a binary file format is not mistaken for a formatting task", () => {
  const result = routeTask(
    "Implement an NBT parser. The binary format is non-trivial; use a maintained parser if one fits.",
  );
  assert.equal(result.features.negativeTask, false);
  assert.equal(result.action, "ambiguous");
});

test("a single-component table renderer is skipped unless the user asks to search", () => {
  assert.equal(
    routeTask(
      "Implement a terminal table renderer with wrapped cells and ANSI styling. Prefer an existing library.",
    ).action,
    "skip",
  );
  assert.equal(
    routeTask(
      "Find and compare existing terminal table renderer libraries.",
    ).action,
    "use",
  );
});

test("a small single-purpose task skips the judge, but a small feature-heavy task does not", () => {
  assert.equal(
    routeTask(
      "Implement a small expression parser with variables and precedence. Prefer an existing parser library.",
    ).action,
    "skip",
  );
  const broad = routeTask(
    "You are working on a small internal tool. Implement a terminal Markdown viewer with headings, tables, syntax highlighting, links, and width-aware wrapping. Prefer an existing library.",
  );
  assert.equal(broad.action, "ambiguous");
});
