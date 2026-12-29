import test from "node:test";
import assert from "node:assert/strict";
import { SOURCES, fetchJson } from "../src/sources.js";

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(data);
    },
    async json() {
      return data;
    },
  };
}

const options = { limit: 2, timeoutMs: 1_000 };

test("GitHub adapter maps repository metadata, auth, and request signal", async () => {
  let captured;
  const github = SOURCES.find((source) => source.id === "github");
  const [item] = await github.search("markdown viewer", {
    ...options,
    env: { GITHUB_TOKEN: "test-token" },
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return jsonResponse({
        items: [
          {
            full_name: "owner/viewer",
            html_url: "https://github.com/owner/viewer",
            description: "A viewer",
            stargazers_count: 1234,
            language: "Rust",
            updated_at: "2026-12-01T00:00:00Z",
            license: { spdx_id: "MIT" },
            archived: true,
          },
        ],
      });
    },
  });

  assert.equal(item.name, "owner/viewer");
  assert.equal(item.kind, "repository");
  assert.equal(item.license, "MIT");
  assert.equal(item.archived, true);
  assert.match(item.meta, /★ 1,234/);
  assert.match(item.meta, /已归档/);
  assert.equal(captured.init.headers.Authorization, "Bearer test-token");
  assert.ok(captured.init.signal instanceof AbortSignal);
});

test("npm and NuGet adapters use the fields each API actually returns", async () => {
  const npm = SOURCES.find((source) => source.id === "npm");
  const [npmItem] = await npm.search("markdown", {
    ...options,
    fetchImpl: async () =>
      jsonResponse({
        objects: [
          {
            package: {
              name: "markdown-it",
              version: "14.0.0",
              description: "Markdown parser",
              license: "MIT",
              date: "2026-01-01T00:00:00Z",
              links: { npm: "https://www.npmjs.com/package/markdown-it" },
            },
            downloads: { monthly: 12345678 },
          },
        ],
      }),
  });
  assert.equal(npmItem.name, "markdown-it");
  assert.equal(npmItem.license, "MIT");
  assert.match(npmItem.meta, /月下载 12,345,678/);

  const nuget = SOURCES.find((source) => source.id === "nuget");
  const [nugetItem] = await nuget.search("markdown", {
    ...options,
    fetchImpl: async () =>
      jsonResponse({
        data: [
          {
            id: "Markdig",
            version: "0.40.0",
            description: "Markdown processor",
            projectUrl: "https://example.com/markdig",
            totalDownloads: 98765,
            licenseUrl: "https://example.com/license",
          },
        ],
      }),
  });
  assert.equal(nugetItem.name, "Markdig");
  assert.equal(nugetItem.license, "");
  assert.match(nugetItem.meta, /下载 98,765/);
});

test("PyPI adapter performs exact-name lookup and reports install metadata", async () => {
  const pypi = SOURCES.find((source) => source.id === "pypi");
  const requested = [];
  const [item] = await pypi.search("hwp hwpx python parser", {
    ...options,
    fetchImpl: async (url) => {
      requested.push(String(url));
      if (String(url).includes("/pypi/hwp-hwpx-parser/json")) {
        return jsonResponse({
          info: {
            name: "hwp-hwpx-parser",
            version: "1.0.0",
            summary: "HWP/HWPX parser",
            license: "Apache-2.0",
            requires_python: ">=3.8",
            project_urls: {
              Source: "https://github.com/example/hwp-hwpx-parser",
            },
          },
          releases: { "0.9.0": [], "1.0.0": [] },
        });
      }
      return jsonResponse({ error: "not found" }, 404);
    },
  });
  assert.equal(item.source, "pypi");
  assert.equal(item.name, "hwp-hwpx-parser");
  assert.equal(item.kind, "package");
  assert.equal(item.repositoryUrl, "https://github.com/example/hwp-hwpx-parser");
  assert.match(item.meta, /PyPI/);
  assert.match(item.meta, /2 个版本/);
  assert.ok(requested.some((url) => url.includes("hwp-hwpx-parser")));
});

test("Maven adapter tolerates a missing timestamp", async () => {
  const maven = SOURCES.find((source) => source.id === "maven");
  const [item] = await maven.search("markdown", {
    ...options,
    fetchImpl: async () =>
      jsonResponse({
        response: {
          docs: [{ id: "org.example:viewer", latestVersion: "1.0.0" }],
        },
      }),
  });
  assert.equal(item.name, "org.example:viewer");
  assert.equal(item.updatedAt, null);
  assert.doesNotMatch(item.meta, /Invalid Date/);
});

test("every source returns an empty list for an empty JSON object", async () => {
  for (const source of SOURCES) {
    const results = await source.search("anything", {
      ...options,
      fetchImpl: async () => jsonResponse({}),
    });
    assert.deepEqual(results, [], `${source.id} should tolerate an empty payload`);
  }
});

test("HTTP errors include the status and response body", async () => {
  const github = SOURCES.find((source) => source.id === "github");
  await assert.rejects(
    () =>
      github.search("anything", {
        ...options,
        fetchImpl: async () =>
          jsonResponse({ message: "API rate limit exceeded" }, 403),
      }),
    /HTTP 403.*API rate limit exceeded/,
  );
});

test("a timeout while reading a response body is not reported as malformed JSON", async () => {
  await assert.rejects(
    () =>
      fetchJson("https://example.com/stalled", {
        timeoutMs: 1234,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          async json() {
            const error = new Error("operation aborted");
            error.name = "TimeoutError";
            throw error;
          },
        }),
      }),
    /timed out after 1234ms/,
  );
  await assert.rejects(
    () =>
      fetchJson("https://example.com/bad-json", {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          async json() {
            throw new SyntaxError("unexpected end of JSON input");
          },
        }),
      }),
    /response is not valid JSON/,
  );
});
