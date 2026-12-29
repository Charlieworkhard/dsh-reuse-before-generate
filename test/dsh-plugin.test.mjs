import test from "node:test";
import assert from "node:assert/strict";
import { apply } from "../src/dsh-plugin.js";

function createPluginHarness() {
  const handlers = new Map();
  const guards = [];
  let restrictionCount = 0;
  let disposed = 0;

  const ctx = {
    on(event, handler) {
      handlers.set(event, handler);
    },
    tools: {
      guard(guard) {
        guards.push(guard);
      },
    },
  };
  apply(ctx, { serverName: "reuse", mode: "enforce" });

  const agent = {
    ctx: {
      tools: {
        restrict(filter) {
          assert.deepEqual(filter.deny, [
            "mcp__reuse__check_before_building",
            "mcp__reuse__reuse_before_generate",
          ]);
          restrictionCount += 1;
          return () => {
            disposed += 1;
          };
        },
      },
    },
  };

  function message(text) {
    handlers.get("agent/inbox/inserted")({
      agent,
      message: {
        role: "user",
        source: { kind: "user" },
        content: [{ type: "text", text }],
      },
    });
  }

  function guard(name) {
    return guards[0]({ agent, name });
  }

  return {
    message,
    guard,
    stats: () => ({ restrictionCount, disposed }),
  };
}

test("the DSH host plugin hides MCP tools for routine tasks", () => {
  const harness = createPluginHarness();
  harness.message("Fix the typo in the README and refactor this function.");
  assert.equal(harness.stats().restrictionCount, 1);
  assert.match(
    harness.guard("mcp__reuse__check_before_building"),
    /disabled for this task/,
  );
});

test("the DSH host plugin restores tools for an explicit search request", () => {
  const harness = createPluginHarness();
  harness.message("Fix the typo in the README.");
  assert.equal(harness.stats().restrictionCount, 1);

  harness.message(
    "Use mcp__reuse__check_before_building to find an existing library.",
  );
  assert.equal(harness.stats().disposed, 1);
  assert.equal(
    harness.guard("mcp__reuse__check_before_building"),
    undefined,
  );
  assert.match(
    harness.guard("mcp__reuse__check_before_building"),
    /Only one reuse search call/,
  );
});

test("the DSH host plugin ignores non-user or injected messages", () => {
  const handlers = new Map();
  const ctx = {
    on(event, fn) {
      handlers.set(event, fn);
    },
    tools: { guard() {} },
  };
  apply(ctx, { serverName: "reuse", mode: "enforce" });
  let restricted = false;
  handlers.get("agent/inbox/inserted")({
    agent: { ctx: { tools: { restrict() { restricted = true; } } } },
    message: {
      role: "user",
      source: { kind: "agent-instructions" },
      content: [{ type: "text", text: "Use mcp__reuse__check_before_building" }],
    },
  });
  assert.equal(restricted, false);
});

function createJudgeHarness(judgeJson, extraConfig = {}) {
  const handlers = new Map();
  const guards = [];
  let restricted = false;
  let disposed = 0;
  let searchCalls = 0;
  let judgeCalls = 0;
  let lastUserMessage = null;

  const ctx = {
    on(event, handler) {
      handlers.set(event, handler);
    },
    tools: {
      guard(guard) {
        guards.push(guard);
      },
    },
    llm: {
      stream() {
        judgeCalls += 1;
        return (async function* stream() {
          yield { type: "text-delta", text: judgeJson };
          yield {
            type: "usage",
            usage: { inputTokens: 10, outputTokens: 5 },
          };
        })();
      },
    },
  };

  apply(ctx, {
    serverName: "reuse",
    mode: "enforce",
    judge: { provider: "judge-provider", model: "judge-model" },
    async searchImpl() {
      searchCalls += 1;
      return {
        queries: ["markdown viewer"],
        stats: { displayed: 2 },
        groups: {},
      };
    },
    formatImpl() {
      return "SEARCH RESULT TEXT";
    },
    ...extraConfig,
  });

  const agent = {
    session: {
      header: { id: "session-test", cwd: "C:/work", delegationDepth: 0 },
    },
    model: {
      current: () => ({ provider: "judge-provider", model: "judge-model" }),
    },
    ctx: {
      tools: {
        restrict() {
          restricted = true;
          return () => {
            disposed += 1;
          };
        },
      },
    },
  };

  function message(text) {
    lastUserMessage = {
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text }],
    };
    handlers.get("agent/inbox/inserted")({
      agent,
      message: lastUserMessage,
    });
  }

  async function preStep() {
    return handlers.get("agent/pre-step")(
      {
        agent,
        modelSelection: { provider: "judge-provider", model: "judge-model" },
        signal: undefined,
      },
      async () => ({
        kind: "enter",
        messages: lastUserMessage ? [lastUserMessage] : [],
      }),
    );
  }

  return {
    message,
    preStep,
    guard: (name) => guards[0]({ agent, name }),
    stats: () => ({
      restricted,
      disposed,
      searchCalls,
      judgeCalls,
    }),
  };
}

const ambiguousTask =
  "Implement a terminal Markdown viewer as a Python CLI with headings, tables, and code blocks. It should be robust and reusable.";

test("the DSH host plugin lets the small judge ask for an automatic search", async () => {
  const harness = createJudgeHarness(
    '{"use":true,"bounded":true,"standardLibraryCovers":false,"queries":["terminal markdown viewer"]}',
    { autoUse: "token", autoSearch: true },
  );
  harness.message(ambiguousTask);
  assert.equal(harness.stats().restricted, false);

  const decision = await harness.preStep();
  assert.equal(harness.stats().judgeCalls, 1);
  assert.equal(harness.stats().searchCalls, 1);
  assert.equal(harness.stats().disposed, 0);
  assert.equal(decision.messages.length, 2);
  assert.equal(decision.messages[1].source.kind, "reuse-gate");
  assert.match(decision.messages[1].content[0].text, /SEARCH RESULT TEXT/);
  assert.equal(
    harness.guard("mcp__reuse__check_before_building"),
    undefined,
  );
});

test("the DSH host plugin lets the model call the MCP tool when the judge says use", async () => {
  const harness = createJudgeHarness(
    '{"use":true,"bounded":true,"standardLibraryCovers":false,"queries":["terminal markdown viewer"]}',
    { autoUse: "token" },
  );
  harness.message(ambiguousTask);
  assert.equal(harness.stats().restricted, false);

  const decision = await harness.preStep();
  assert.equal(harness.stats().judgeCalls, 1);
  assert.equal(harness.stats().searchCalls, 0);
  assert.equal(decision.messages.length, 1);
  assert.equal(decision.messages[0].source.kind, "user");
  const instructionText = decision.messages[0].content
    .map((block) => block.text)
    .join("\n");
  assert.match(
    instructionText,
    /mcp__reuse__check_before_building/,
  );
  assert.match(instructionText, /Before implementing/);
  assert.match(instructionText, /concise query/);
  assert.equal(
    harness.guard("mcp__reuse__check_before_building"),
    undefined,
  );
});

test("the DSH host plugin keeps the MCP hidden when the small judge says no", async () => {
  const harness = createJudgeHarness(
    '{"use":false,"bounded":true,"standardLibraryCovers":false,"queries":[]}',
    { autoUse: "token" },
  );
  harness.message(ambiguousTask);

  const decision = await harness.preStep();
  assert.equal(harness.stats().judgeCalls, 1);
  assert.equal(harness.stats().searchCalls, 0);
  const noteText = decision.messages
    .map((message) => message.content.map((block) => block.text).join("\n"))
    .join("\n");
  assert.doesNotMatch(noteText, /does not recommend/);
  assert.equal(harness.stats().restricted, true);
  assert.match(
    harness.guard("mcp__reuse__check_before_building"),
    /disabled for this task/,
  );
});

test("default autoUse=explicit skips ambiguous tasks without calling the judge", async () => {
  const harness = createJudgeHarness(
    '{"use":true,"bounded":true,"standardLibraryCovers":false,"queries":["terminal markdown viewer"]}',
  );
  harness.message(ambiguousTask);
  assert.equal(harness.stats().restricted, true);

  const decision = await harness.preStep();
  assert.equal(harness.stats().judgeCalls, 0);
  assert.equal(harness.stats().searchCalls, 0);
  assert.match(
    harness.guard("mcp__reuse__check_before_building"),
    /disabled for this task/,
  );
  assert.equal(decision.kind, "enter");
});

test("autoUse=off only allows an explicit MCP tool name", () => {
  const harness = createJudgeHarness("{}", { autoUse: "off" });
  harness.message("Find and compare existing libraries for this task.");
  assert.equal(harness.stats().restricted, true);

  const explicit = createJudgeHarness("{}", { autoUse: "off" });
  explicit.message("Please use mcp__reuse__check_before_building to check this.");
  assert.equal(explicit.stats().restricted, false);
  assert.equal(
    explicit.guard("mcp__reuse__check_before_building"),
    undefined,
  );
});
