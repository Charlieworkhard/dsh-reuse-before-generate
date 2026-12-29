import test from "node:test";
import assert from "node:assert/strict";
import { TtlCache } from "../src/cache.js";
import { runResearch } from "../src/research.js";

function fakeProject() {
  return {
    path: "/project",
    ecosystems: ["npm"],
    manifests: [{ file: "package.json", ecosystem: "npm" }],
    packages: [{ name: "left-pad", ecosystem: "npm", manifest: "package.json" }],
    warnings: [],
  };
}

test("runResearch combines sources, deduplicates, annotates, and reports failures", async () => {
  let githubCalls = 0;
  const sources = [
    {
      id: "github",
      label: "GitHub",
      group: "repositories",
      async search() {
        githubCalls += 1;
        return [
          {
            source: "github",
            kind: "repository",
            name: "owner/reuse-lib",
            url: "https://github.com/owner/reuse-lib",
            meta: "GitHub · ★ 10",
          },
        ];
      },
    },
    {
      id: "npm",
      label: "npm",
      group: "packages",
      async search() {
        return [
          {
            source: "npm",
            kind: "package",
            name: "left-pad",
            url: "https://www.npmjs.com/package/left-pad",
            meta: "npm · v1.0.0",
          },
          {
            source: "npm",
            kind: "package",
            name: "other",
            url: "https://www.npmjs.com/package/other",
            meta: "npm · v2.0.0",
          },
        ];
      },
    },
    {
      id: "crates",
      label: "crates.io",
      group: "packages",
      async search() {
        throw new Error("HTTP 503: unavailable");
      },
    },
  ];

  const result = await runResearch(
    {
      queries: ["markdown viewer", "terminal markdown"],
      projectPath: "/project",
      maxResults: 2,
    },
    {
      sources,
      cache: false,
      detectProject: async () => fakeProject(),
      env: {},
      fetchImpl: async () => {
        throw new Error("network must not be used by the fake sources");
      },
    },
  );

  assert.equal(githubCalls, 2);
  assert.equal(result.queries.length, 2);
  assert.equal(result.groups.repositories.length, 1);
  assert.equal(result.groups.packages.length, 2);
  assert.equal(result.groups.packages[0].alreadyDeclared, true);
  assert.equal(result.groups.packages[1].alreadyDeclared, undefined);

  const statuses = Object.fromEntries(
    result.sourceStatuses.map((status) => [status.id, status]),
  );
  assert.equal(statuses.github.status, "ok");
  assert.equal(statuses.github.results, 1);
  assert.equal(statuses.github.shown, 1);
  assert.equal(statuses.github.attempts, 2);
  assert.equal(statuses.crates.status, "error");
  assert.match(statuses.crates.message, /HTTP 503/);
  assert.equal(result.project.packages.length, 1);
});

test("runResearch uses the cache between calls", async () => {
  let calls = 0;
  const source = {
    id: "npm",
    label: "npm",
    group: "packages",
    async search() {
      calls += 1;
      return [
        {
          source: "npm",
          kind: "package",
          name: "cached",
          url: "https://www.npmjs.com/package/cached",
          meta: "npm",
        },
      ];
    },
  };
  const cache = new TtlCache({ ttlMs: 60_000, maxEntries: 10 });
  const options = {
    sources: [source],
    cache,
    env: {},
    detectProject: async () => fakeProject(),
  };

  const first = await runResearch({ queries: ["cached"] }, options);
  const second = await runResearch({ queries: ["cached"] }, options);

  assert.equal(calls, 1);
  assert.equal(first.groups.packages.length, 1);
  assert.equal(second.groups.packages.length, 1);
});

test("runResearch reports all-source failure without throwing", async () => {
  const source = {
    id: "npm",
    label: "npm",
    group: "packages",
    async search() {
      throw new Error("ECONNRESET");
    },
  };
  const result = await runResearch(
    { queries: ["anything"], includeWebQueries: false },
    { sources: [source], cache: false, env: {} },
  );
  assert.equal(result.sourceStatuses[0].status, "error");
  assert.equal(result.groups.packages.length, 0);
  assert.deepEqual(result.webQueries, []);
});

test("results are interleaved by source so one registry cannot hide another", async () => {
  const makeSource = (id, prefix) => ({
    id,
    label: id,
    group: "repositories",
    async search() {
      return [
        { source: id, kind: "repository", name: `${prefix}-high`, url: `https://example.com/${prefix}/high`, popularity: 100 },
        { source: id, kind: "repository", name: `${prefix}-low`, url: `https://example.com/${prefix}/low`, popularity: 1 },
      ];
    },
  });
  const result = await runResearch(
    { queries: ["anything"], maxResults: 2 },
    {
      sources: [makeSource("one", "a"), makeSource("two", "b"), makeSource("three", "c")],
      cache: false,
      env: {},
      detectProject: async () => fakeProject(),
    },
  );
  assert.deepEqual(
    result.groups.repositories.map((item) => item.name),
    ["a-high", "b-high", "c-high", "a-low", "b-low", "c-low"],
  );
  assert.deepEqual(
    result.sourceStatuses.map((status) => [status.id, status.shown]),
    [["one", 2], ["two", 2], ["three", 2]],
  );
});

test("runResearch refuses to guess a relative projectPath", async () => {
  let detectCalls = 0;
  const source = {
    id: "npm",
    label: "npm",
    group: "packages",
    async search() {
      return [];
    },
  };
  const result = await runResearch(
    { queries: ["anything"], projectPath: "relative/project" },
    {
      sources: [source],
      cache: false,
      env: {},
      detectProject: async () => {
        detectCalls += 1;
        return fakeProject();
      },
    },
  );
  assert.equal(detectCalls, 0);
  assert.match(result.project.error, /绝对路径/);
  assert.deepEqual(result.project.packages, []);
});

test("runResearch validates empty queries and invalid ecosystems", async () => {
  await assert.rejects(() => runResearch({}, { cache: false }), /provide at least one query/);
  await assert.rejects(
    () => runResearch({ query: "x", ecosystems: ["not-a-source"] }, { cache: false }),
    /No valid ecosystem/,
  );
});

const npmProject = {
  path: "/project",
  ecosystems: ["npm"],
  manifests: [{ file: "package.json", ecosystem: "npm" }],
  packages: [{ name: "left-pad", ecosystem: "npm", manifest: "package.json" }],
  warnings: [],
};

test("runResearch merges the same repository from package and code hosts", async () => {
  const sources = [
    {
      id: "github",
      label: "GitHub",
      group: "repositories",
      async search() {
        return [
          {
            source: "github",
            kind: "repository",
            name: "owner/repo",
            url: "https://github.com/owner/repo",
            repositoryUrl: "https://github.com/owner/repo",
            description: "A repo",
            meta: "GitHub · ★ 10",
            popularity: 10,
          },
        ];
      },
    },
    {
      id: "npm",
      label: "npm",
      group: "packages",
      async search() {
        return [
          {
            source: "npm",
            kind: "package",
            name: "repo-package",
            url: "https://www.npmjs.com/package/repo-package",
            repositoryUrl: "git+https://github.com/owner/repo.git",
            description: "A package",
            meta: "npm · v1.0.0",
            popularity: 5,
          },
        ];
      },
    },
  ];
  const result = await runResearch(
    { queries: ["repo"], projectPath: "/project" },
    {
      sources,
      cache: false,
      env: {},
      detectProject: async () => npmProject,
    },
  );
  assert.equal(result.groups.packages.length, 1);
  assert.equal(result.groups.repositories.length, 0);
  assert.equal(result.groups.packages[0].multiSource, true);
  assert.equal(result.groups.packages[0].sources.length, 2);
  assert.equal(result.stats.totalBeforeMerge, 2);
  assert.equal(result.stats.totalAfterMerge, 1);
  assert.equal(result.stats.displayed, 1);
  assert.equal(result.sourceStatuses.find((s) => s.id === "github").shown, 1);
  assert.equal(result.sourceStatuses.find((s) => s.id === "npm").shown, 1);
});

test("runResearch enforces the global candidate cap", async () => {
  const makeSource = (id, group) => ({
    id,
    label: id,
    group,
    async search() {
      return [0, 1, 2].map((index) => ({
        source: id,
        kind: "package",
        name: `${id}-${index}`,
        url: `https://example.com/${id}/${index}`,
        description: "candidate",
        meta: id,
        popularity: 10 - index,
      }));
    },
  });
  const result = await runResearch(
    {
      queries: ["anything"],
      maxResults: 3,
      maxTotalResults: 2,
    },
    {
      sources: [
        makeSource("github", "packages"),
        makeSource("npm", "packages"),
        makeSource("crates", "packages"),
        makeSource("nuget", "packages"),
      ],
      cache: false,
      env: {},
    },
  );
  assert.equal(result.stats.totalAfterMerge, 12);
  assert.equal(result.stats.displayed, 2);
  assert.equal(result.stats.truncated, 10);
  assert.equal(result.groups.packages.length, 2);
});

test("runResearch keeps a declared dependency visible even under a tight cap", async () => {
  const sources = [
    {
      id: "npm",
      label: "npm",
      group: "packages",
      async search() {
        return [
          {
            source: "npm",
            kind: "package",
            name: "left-pad",
            url: "https://www.npmjs.com/package/left-pad",
            description: "padding helpers",
            meta: "npm",
            popularity: 1,
          },
          {
            source: "npm",
            kind: "package",
            name: "padding",
            url: "https://www.npmjs.com/package/padding",
            description: "padding helpers",
            meta: "npm",
            popularity: 1000,
          },
        ];
      },
    },
  ];
  const result = await runResearch(
    {
      queries: ["padding"],
      projectPath: "/project",
      maxResults: 2,
      maxTotalResults: 1,
    },
    {
      sources,
      cache: false,
      env: {},
      detectProject: async () => npmProject,
    },
  );
  assert.equal(result.groups.packages.length, 1);
  assert.equal(result.groups.packages[0].name, "left-pad");
  assert.equal(result.groups.packages[0].alreadyDeclared, true);
  assert.equal(result.stats.declaredDisplayed, 1);
});

test("runResearch prefers an exact name match inside a source over high heat", async () => {
  const sources = [
    {
      id: "npm",
      label: "npm",
      group: "packages",
      async search() {
        return [
          {
            source: "npm",
            kind: "package",
            name: "unrelated-hot-package",
            url: "https://www.npmjs.com/package/unrelated-hot-package",
            description: "nothing relevant",
            meta: "npm",
            popularity: 10_000_000,
          },
          {
            source: "npm",
            kind: "package",
            name: "markdown-viewer",
            url: "https://www.npmjs.com/package/markdown-viewer",
            description: "terminal markdown renderer",
            meta: "npm",
            popularity: 1,
          },
        ];
      },
    },
  ];
  const result = await runResearch(
    { queries: ["markdown viewer"], maxResults: 2 },
    { sources, cache: false, env: {} },
  );
  assert.equal(result.groups.packages[0].name, "markdown-viewer");
});
