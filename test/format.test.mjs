import test from "node:test";
import assert from "node:assert/strict";
import { formatResearch } from "../src/format.js";

function baseResult(overrides = {}) {
  return {
    queries: ["terminal markdown viewer"],
    sourceStatuses: [
      {
        id: "github",
        label: "GitHub",
        status: "ok",
        results: 1,
        shown: 1,
        message: "",
      },
    ],
    groups: {
      repositories: [
        {
          source: "github",
          kind: "repository",
          name: "owner/viewer",
          url: "https://github.com/owner/viewer",
          description: "<script>alert(1)</script>",
          meta: "GitHub · ★ 100",
        },
      ],
      packages: [
        {
          source: "npm",
          kind: "package",
          name: "viewer",
          url: "https://www.npmjs.com/package/viewer",
          description: "A viewer",
          meta: "npm · v1.0.0",
          alreadyDeclared: true,
          declaredIn: ["package.json"],
        },
      ],
      assets: [],
    },
    project: {
      path: "/project",
      ecosystems: ["npm"],
      manifests: [{ file: "package.json", ecosystem: "npm" }],
      packages: [{ name: "viewer", ecosystem: "npm", manifest: "package.json" }],
      warnings: [],
    },
    webQueries: ["terminal markdown viewer open source OR self-hosted"],
    ...overrides,
  };
}

test("formatResearch renders candidates, project context, coverage, and next steps", () => {
  const output = formatResearch(baseResult());
  assert.match(output, /# 造轮子前先找轮子/);
  assert.match(output, /## 候选/);
  assert.match(output, /\[owner\/viewer\]\(<https:\/\/github\.com\/owner\/viewer>\)/);
  assert.match(output, /已在项目声明/);
  assert.match(output, /## 项目上下文/);
  assert.match(output, /## 来源覆盖/);
  assert.match(output, /## 继续网络检索/);
  assert.match(output, /## 下一步（给 AI）/);
  assert.doesNotMatch(output, /<script>/);
  assert.match(output, /\\<script\\>/);
});

test("formatResearch does not turn unsafe URLs into links", () => {
  const result = baseResult();
  result.groups.repositories[0].url = "javascript:alert(1)";
  const output = formatResearch(result);
  assert.doesNotMatch(output, /javascript:/);
  assert.match(output, /\*\*owner\/viewer\*\*/);
});

test("formatResearch warns when every source failed", () => {
  const result = baseResult({
    groups: { repositories: [], packages: [], assets: [] },
    sourceStatuses: [
      {
        id: "dockerhub",
        label: "Docker Hub",
        status: "error",
        results: 0,
        shown: 0,
        message: "ECONNRESET",
      },
    ],
    webQueries: [],
  });
  const output = formatResearch(result);
  assert.match(output, /本轮来源全部失败/);
  assert.match(output, /不能据此判断/);
  assert.match(output, /ECONNRESET/);
});

test("formatResearch renders merged candidates, dynamic group order, and stats", () => {
  const result = baseResult({
    groupOrder: ["packages", "repositories", "assets"],
    stats: {
      totalBeforeMerge: 20,
      totalAfterMerge: 12,
      displayed: 12,
      truncated: 8,
      multiSourceDisplayed: 1,
      exactMatches: 1,
      declaredDisplayed: 1,
    },
  });
  result.groups.packages[0].multiSource = true;
  result.groups.packages[0].sources = [
    { source: "github", label: "GitHub" },
    { source: "npm", label: "npm" },
  ];
  const output = formatResearch(result);
  assert.match(output, /多来源/);
  assert.match(output, /不代表跨来源排名/);
  assert.match(output, /合并前 20 条 → 跨来源合并后 12 条 → 展示 12 条/);
  assert.ok(output.indexOf("### 生态包") < output.indexOf("### 开源仓库"));
});

test("compact output drops coverage, web queries, and next steps", () => {
  const result = baseResult({ compact: true });
  const output = formatResearch(result);
  assert.match(output, /## 候选/);
  assert.doesNotMatch(output, /## 来源覆盖/);
  assert.doesNotMatch(output, /## 继续网络检索/);
  assert.doesNotMatch(output, /## 下一步/);
  assert.doesNotMatch(output, /## 项目上下文/);
});
