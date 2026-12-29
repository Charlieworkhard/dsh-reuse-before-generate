import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  annotateDeclaredPackages,
  detectProject,
} from "../src/project.js";

test("detectProject reads common dependency manifests", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "reuse-project-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "fixture",
      dependencies: { "left-pad": "1.0.0" },
      devDependencies: { typescript: "5.0.0" },
    }),
  );
  await writeFile(
    join(dir, "requirements.txt"),
    "# comment\nrequests>=2.0\n-r other.txt\nhttps://example.com/x.whl\nnumpy\n",
  );
  await writeFile(
    join(dir, "pyproject.toml"),
    [
      "[project]",
      'dependencies = ["pydantic>=2", "httpx"]',
      "[tool.poetry.dependencies]",
      "python = '^3.12'",
      "beautifulsoup4 = '^4'",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "Cargo.toml"),
    [
      "[dependencies]",
      'serde = "1"',
      "[dev-dependencies]",
      'pretty_assertions = "1"',
    ].join("\n"),
  );
  await writeFile(
    join(dir, "go.mod"),
    [
      "module example.com/fixture",
      "",
      "require (",
      "  github.com/stretchr/testify v1.9.0",
      ")",
      "require golang.org/x/sync v0.7.0",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "pom.xml"),
    [
      "<project>",
      "<dependencies>",
      "<dependency><groupId>org.example</groupId><artifactId>jackson-databind</artifactId></dependency>",
      "</dependencies>",
      "</project>",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "Fixture.csproj"),
    '<Project><ItemGroup><PackageReference Include="Newtonsoft.Json" Version="13" /></ItemGroup></Project>',
  );

  const project = await detectProject(dir);
  assert.deepEqual(
    [...project.ecosystems].sort(),
    ["cargo", "go", "maven", "npm", "nuget", "pypi"],
  );
  const names = new Set(project.packages.map((pkg) => pkg.name));
  for (const name of [
    "left-pad",
    "typescript",
    "requests",
    "numpy",
    "pydantic",
    "httpx",
    "beautifulsoup4",
    "serde",
    "pretty_assertions",
    "github.com/stretchr/testify",
    "golang.org/x/sync",
    "jackson-databind",
    "Newtonsoft.Json",
  ]) {
    assert.ok(names.has(name), `missing dependency ${name}`);
  }
  assert.ok(!names.has("python"));
  assert.equal(project.warnings.length, 0);
});

test("detectProject reports malformed manifests without failing the whole scan", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "reuse-project-invalid-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "package.json"), "{ not valid json");

  const project = await detectProject(dir);
  assert.deepEqual(project.manifests, [{ file: "package.json", ecosystem: "npm" }]);
  assert.equal(project.packages.length, 0);
  assert.equal(project.warnings.length, 1);
});

test("annotateDeclaredPackages marks only declared package candidates", () => {
  const project = {
    packages: [
      { name: "left-pad", ecosystem: "npm", manifest: "package.json" },
      { name: "requests", ecosystem: "pypi", manifest: "requirements.txt" },
    ],
  };
  const items = annotateDeclaredPackages(
    [
      { kind: "package", name: "left-pad", source: "npm" },
      { kind: "package", name: "unknown", source: "npm" },
      { kind: "repository", name: "left-pad", source: "github" },
      { kind: "package", name: "left-pad", source: "crates" },
      {
        kind: "repository",
        name: "owner/repo",
        source: "github",
        sources: [
          { kind: "repository", name: "owner/repo", source: "github" },
          { kind: "package", name: "left-pad", source: "npm" },
        ],
      },
    ],
    project,
  );
  assert.equal(items[0].alreadyDeclared, true);
  assert.deepEqual(items[0].declaredIn, ["package.json"]);
  assert.equal(items[1].alreadyDeclared, undefined);
  assert.equal(items[2].alreadyDeclared, undefined);
  assert.equal(items[3].alreadyDeclared, undefined);
  assert.equal(items[4].alreadyDeclared, true);
});
