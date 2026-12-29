import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { routeTask } from "../src/router.js";
import { buildJudgePrompt, parseJudgeOutput } from "../src/judge.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next && !next.startsWith("--")) {
      args[key] = next;
      index += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function numberOption(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const casesPath =
    args.cases || process.env.REUSE_JUDGE_CASES || resolve(ROOT, "dsh/judge-cases.json");
  const cases = JSON.parse(
    (await readFile(casesPath, "utf8")).replace(/^\uFEFF/, ""),
  );
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error("judge case file must contain a non-empty array");
  }

  const baseUrl = String(
    args["base-url"] ||
      process.env.REUSE_JUDGE_BASE_URL ||
      process.env.OPENAI_BASE_URL ||
      "",
  ).replace(/\/+$/g, "");
  const model =
    args.model || process.env.REUSE_JUDGE_MODEL || "";
  const apiKey =
    args["api-key"] ||
    process.env.REUSE_JUDGE_API_KEY ||
    "";
  if (!baseUrl || !model) {
    throw new Error(
      "set --base-url/--model or REUSE_JUDGE_BASE_URL/REUSE_JUDGE_MODEL",
    );
  }

  const concurrency = numberOption(args.concurrency, 2);
  const timeoutMs = numberOption(args["timeout-ms"], 180000);
  const maxTokens = numberOption(args["max-tokens"], 8192);
  const retries = numberOption(args.retries, 2);

  async function callJudge(judgeCase, route) {
    const prompt = buildJudgePrompt(judgeCase.prompt, {
      dependencies: judgeCase.projectDependencies || [],
      installedPackages: judgeCase.installedPackages || [],
      route,
    });
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const started = Date.now();
    let last = {
      parsed: null,
      error: "judge call was not attempted",
      latencyMs: 0,
    };
    for (let attempt = 1; attempt <= retries; attempt += 1) {
      try {
        const response = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: prompt }],
            max_tokens: maxTokens,
            temperature: 0,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const bodyText = await response.text();
        if (!response.ok) {
          last = {
            parsed: null,
            error: `HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
            latencyMs: Date.now() - started,
            attempt,
          };
          continue;
        }
        const body = JSON.parse(bodyText);
        const message = body.choices?.[0]?.message || {};
        const content = typeof message.content === "string" ? message.content : "";
        const reasoning =
          typeof message.reasoning_content === "string"
            ? message.reasoning_content
            : typeof message.reasoning === "string"
              ? message.reasoning
              : "";
        const parsed = parseJudgeOutput(content) || parseJudgeOutput(reasoning);
        last = {
          parsed,
          error: parsed ? null : "judge response did not contain parseable JSON",
          content: content.slice(0, 2000),
          reasoning: reasoning.slice(0, 2000),
          usage: body.usage || null,
          latencyMs: Date.now() - started,
          attempt,
        };
        if (parsed) break;
      } catch (error) {
        last = {
          parsed: null,
          error: String(error?.message || error),
          latencyMs: Date.now() - started,
          attempt,
        };
      }
    }
    return last;
  }

  const results = await mapLimit(cases, concurrency, async (judgeCase) => {
    const route = routeTask(judgeCase.prompt);
    let judge = null;
    let finalAction = route.action;
    let source = "rules";

    if (route.action === "ambiguous") {
      judge = await callJudge(judgeCase, route);
      const eligible =
        judge.parsed?.use === true &&
        judge.parsed?.bounded === true &&
        judge.parsed?.standardLibraryCovers !== true;
      finalAction = eligible ? "use" : "skip";
      source = judge.parsed
        ? judge.parsed.use && !eligible
          ? "judge-policy"
          : "judge"
        : "judge-error";
    }

    return {
      id: judgeCase.id,
      expected: judgeCase.expected,
      routeAction: route.action,
      routeFeatures: route.features,
      finalAction,
      source,
      correct: finalAction === judgeCase.expected,
      judgeUse: judge?.parsed?.use ?? null,
      judgeBounded: judge?.parsed?.bounded ?? null,
      judgeStandardLibraryCovers:
        judge?.parsed?.standardLibraryCovers ?? null,
      judgeReason: judge?.parsed?.reason || "",
      queries: judge?.parsed?.queries || [],
      judgeError: judge?.error || null,
      judgeLatencyMs: judge?.latencyMs ?? null,
      judgeUsage: judge?.usage || null,
    };
  });

  const summary = {
    cases: results.length,
    correct: results.filter((result) => result.correct).length,
    accuracy: results.filter((result) => result.correct).length / results.length,
    judgeCalled: results.filter((result) => result.source !== "rules").length,
    judgeCorrect: results.filter(
      (result) => result.source === "judge" && result.correct,
    ).length,
    judgeErrors: results.filter((result) => result.source === "judge-error").length,
    falsePositives: results.filter(
      (result) => result.expected === "skip" && result.finalAction === "use",
    ).length,
    falseNegatives: results.filter(
      (result) => result.expected === "use" && result.finalAction === "skip",
    ).length,
  };

  for (const result of results) {
    console.log(
      [
        result.correct ? "PASS" : "FAIL",
        result.id.padEnd(28),
        `expected=${result.expected}`,
        `route=${result.routeAction}`,
        `judge=${result.judgeUse ?? "-"}`,
        `final=${result.finalAction}`,
        result.judgeReason ? `reason=${result.judgeReason}` : "",
      ].join(" "),
    );
  }
  console.log("\nSUMMARY", JSON.stringify(summary, null, 2));

  if (args.out) {
    await writeFile(
      args.out,
      `${JSON.stringify({ summary, results }, null, 2)}\n`,
      "utf8",
    );
    console.log(`wrote ${args.out}`);
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
