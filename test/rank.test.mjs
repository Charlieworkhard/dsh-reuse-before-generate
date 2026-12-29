import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalizeRepoUrl,
  compareCandidates,
  mergeCandidates,
  orderSourcesForTask,
  scoreRelevance,
} from "../src/rank.js";
import { SOURCES } from "../src/sources.js";

test("repository URLs are canonicalized across package metadata spellings", () => {
  assert.equal(
    canonicalizeRepoUrl("git+https://github.com/Owner/Repo.git"),
    "https://github.com/owner/repo",
  );
  assert.equal(
    canonicalizeRepoUrl("git@github.com:Owner/Repo.git"),
    "https://github.com/owner/repo",
  );
  assert.equal(canonicalizeRepoUrl("javascript:alert(1)"), null);
});

test("relevance prefers exact and name matches over description-only matches", () => {
  const exact = scoreRelevance(
    { name: "markdown-it", description: "Markdown parser" },
    "markdown-it",
  );
  const nameOnly = scoreRelevance(
    { name: "markdown-it-extra", description: "something else" },
    "markdown-it",
  );
  const descriptionOnly = scoreRelevance(
    { name: "unrelated", description: "render markdown tables" },
    "markdown-it",
  );
  assert.ok(exact > nameOnly);
  assert.ok(nameOnly > descriptionOnly);
});

test("project ecosystem and query hints reorder sources and groups", () => {
  const npmProject = orderSourcesForTask(SOURCES, {
    project: { ecosystems: ["npm"] },
    queries: ["markdown viewer"],
  });
  assert.equal(npmProject.ordered[0].id, "npm");
  assert.equal(npmProject.groupOrder[0], "packages");

  const cargoProject = orderSourcesForTask(SOURCES, {
    project: { ecosystems: ["cargo"] },
    queries: ["parser"],
  });
  assert.equal(cargoProject.ordered[0].id, "crates");

  const npmQuery = orderSourcesForTask(SOURCES, {
    project: null,
    queries: ["npm package for markdown"],
  });
  assert.equal(npmQuery.ordered[0].id, "npm");
});

test("same-repository results merge into one multi-source candidate", () => {
  const githubItem = {
    source: "github",
    kind: "repository",
    name: "owner/repo",
    url: "https://github.com/owner/repo",
    repositoryUrl: "https://github.com/owner/repo",
    meta: "GitHub · ★ 100",
    popularity: 100,
  };
  const npmItem = {
    source: "npm",
    kind: "package",
    name: "pkg",
    url: "https://www.npmjs.com/package/pkg",
    repositoryUrl: "git+https://github.com/owner/repo.git",
    meta: "npm · v1.0.0",
    popularity: 10,
  };
  const buckets = new Map([
    ["github", new Map([[githubItem.url, githubItem]])],
    ["npm", new Map([[npmItem.url, npmItem]])],
  ]);
  const merged = mergeCandidates(buckets, SOURCES, [SOURCES[0], SOURCES[2]]);
  assert.equal(merged.merged.length, 1);
  const item = merged.merged[0];
  assert.equal(item.multiSource, true);
  assert.equal(item.sources.length, 2);
  assert.match(item.meta, /GitHub/);
  assert.match(item.meta, /npm/);
});

test("archived repositories sort after equally relevant active ones", () => {
  const active = { relevance: 10, popularity: 100, archived: false };
  const archived = { relevance: 10, popularity: 1000, archived: true };
  assert.ok(compareCandidates(active, archived) < 0);
});
