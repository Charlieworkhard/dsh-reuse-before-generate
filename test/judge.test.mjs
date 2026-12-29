import test from "node:test";
import assert from "node:assert/strict";
import { buildJudgePrompt, parseJudgeOutput } from "../src/judge.js";

test("judge prompt carries task, dependencies, installed packages, and router features", () => {
  const prompt = buildJudgePrompt("Implement a terminal table renderer.", {
    dependencies: ["rich", "pandas"],
    installedPackages: ["rich", "tabulate"],
    route: {
      action: "ambiguous",
      features: {
        explicitSearch: false,
        negativeTask: false,
        uncertainty: false,
        domain: true,
        complex: true,
      },
    },
  });
  assert.match(prompt, /Project dependencies already declared: rich, pandas/);
  assert.match(prompt, /Installed packages in project environment: rich, tabulate/);
  assert.match(prompt, /Router features: action=ambiguous/);
  assert.match(prompt, /Implement a terminal table renderer\./);
  assert.match(prompt, /Set bounded=true/);
  assert.match(prompt, /Set standardLibraryCovers=true/);
});

test("judge output accepts JSON embedded in a longer response", () => {
  const parsed = parseJudgeOutput(
    'Reasoning...\n{"use":true,"bounded":true,"standardLibraryCovers":false,"queries":["terminal table renderer"],"reason":"multiple libraries"}',
  );
  assert.deepEqual(parsed, {
    use: true,
    bounded: true,
    standardLibraryCovers: false,
    queries: ["terminal table renderer"],
    reason: "multiple libraries",
  });
  assert.equal(parseJudgeOutput("no JSON here"), null);
});
