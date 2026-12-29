import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { sourceToEcosystem } from "./rank.js";
import { normalizePackageName } from "./util.js";

async function readTextIfExists(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

function tomlSections(text) {
  const sections = new Map([["", []]]);
  let current = "";
  for (const line of String(text).split(/\r?\n/)) {
    const header = line.match(/^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/);
    if (header) {
      current = header[1].trim().toLowerCase();
      if (!sections.has(current)) sections.set(current, []);
      continue;
    }
    sections.get(current)?.push(line);
  }
  return sections;
}

function requirementName(spec) {
  const value = String(spec).trim();
  if (!value || value.startsWith("-") || value.includes("://")) return "";
  const match = value.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)/);
  return match ? match[1] : "";
}

function dependencyNameFromTomlLine(line) {
  const trimmed = String(line).trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) return "";
  const match = trimmed.match(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=/);
  if (!match) return "";
  return match[1] || match[2] || match[3] || "";
}

function dependencyNamesFromArrayText(text) {
  const names = [];
  const arrays = String(text).matchAll(
    /(?:^|\n)\s*dependencies\s*=\s*\[([\s\S]*?)\]/g,
  );
  for (const array of arrays) {
    for (const quoted of array[1].matchAll(/["']([^"']+)["']/g)) {
      const name = requirementName(quoted[1]);
      if (name) names.push(name);
    }
  }
  return names;
}

function parsePackageJson(text) {
  const json = JSON.parse(text);
  const names = [];
  for (const field of [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ]) {
    if (json?.[field] && typeof json[field] === "object") {
      names.push(...Object.keys(json[field]));
    }
  }
  return names;
}

function parseRequirements(text) {
  const names = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line || line.startsWith("-") || line.includes("://")) continue;
    const name = requirementName(line);
    if (name) names.push(name);
  }
  return names;
}

function parsePyproject(text) {
  const names = dependencyNamesFromArrayText(text);
  const sections = tomlSections(text);
  for (const [section, lines] of sections) {
    if (!section.endsWith(".dependencies")) continue;
    for (const line of lines) {
      const name = dependencyNameFromTomlLine(line);
      if (name && name.toLowerCase() !== "python") names.push(name);
    }
  }
  return names;
}

function parseCargo(text) {
  const names = [];
  const sections = tomlSections(text);
  for (const [section, lines] of sections) {
    if (
      section !== "dependencies" &&
      !section.endsWith("-dependencies") &&
      !section.endsWith(".dependencies")
    ) {
      continue;
    }
    for (const line of lines) {
      const name = dependencyNameFromTomlLine(line);
      if (name) names.push(name);
    }
  }
  return names;
}

function parseGoMod(text) {
  const names = [];
  let inRequireBlock = false;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;
    if (/^require\s*\(/.test(line)) {
      inRequireBlock = true;
      continue;
    }
    if (inRequireBlock && line === ")") {
      inRequireBlock = false;
      continue;
    }
    const direct = line.match(/^require\s+(\S+)\s+v/);
    if (direct) {
      names.push(direct[1]);
      continue;
    }
    if (inRequireBlock) {
      const block = line.match(/^(\S+)\s+v/);
      if (block) names.push(block[1]);
    }
  }
  return names;
}

function parsePom(text) {
  const names = [];
  for (const block of String(text).matchAll(
    /<dependency>([\s\S]*?)<\/dependency>/g,
  )) {
    const artifact = block[1].match(/<artifactId>\s*([^<]+?)\s*<\/artifactId>/);
    if (artifact) names.push(artifact[1]);
  }
  return names;
}

function parseComposer(text) {
  const json = JSON.parse(text);
  const names = [];
  for (const field of ["require", "require-dev"]) {
    if (!json?.[field] || typeof json[field] !== "object") continue;
    for (const name of Object.keys(json[field])) {
      if (
        name === "php" ||
        name.startsWith("ext-") ||
        name.startsWith("lib-") ||
        !name.includes("/")
      ) {
        continue;
      }
      names.push(name);
    }
  }
  return names;
}

function parseGemfile(text) {
  const names = [];
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.match(/^\s*gem\s+["']([^"']+)["']/);
    if (match) names.push(match[1]);
  }
  return names;
}

function parseCsproj(text) {
  const names = [];
  const references = String(text).matchAll(
    /<PackageReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["']/gi,
  );
  for (const reference of references) names.push(reference[1]);
  return names;
}

export async function detectProject(projectPath) {
  const root = resolve(String(projectPath));
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw new Error(`Project path is not a directory: ${root}`);
  }

  const entries = await readdir(root, { withFileTypes: true });
  const fileNames = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  const csprojFiles = [...fileNames].filter((name) => name.toLowerCase().endsWith(".csproj"));

  const packages = [];
  const manifests = [];
  const warnings = [];
  const seen = new Set();

  function addPackages(names, ecosystem, manifest) {
    for (const rawName of names) {
      const name = String(rawName).trim();
      if (!name) continue;
      const key = `${ecosystem}:${normalizePackageName(name)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      packages.push({ name, ecosystem, manifest });
    }
  }

  async function processFile(file, ecosystem, parser) {
    let text;
    try {
      text = await readTextIfExists(join(root, file));
    } catch (error) {
      warnings.push(`${file}: ${error.message}`);
      return;
    }
    if (text === null) return;
    manifests.push({ file, ecosystem });
    try {
      addPackages(parser(text), ecosystem, file);
    } catch (error) {
      warnings.push(`${file}: ${error.message}`);
    }
  }

  const fileJobs = [
    ["package.json", "npm", parsePackageJson],
    ["requirements.txt", "pypi", parseRequirements],
    ["pyproject.toml", "pypi", parsePyproject],
    ["Cargo.toml", "cargo", parseCargo],
    ["go.mod", "go", parseGoMod],
    ["pom.xml", "maven", parsePom],
    ["composer.json", "packagist", parseComposer],
    ["Gemfile", "rubygems", parseGemfile],
  ];

  await Promise.all(fileJobs.map(([file, ecosystem, parser]) =>
    fileNames.has(file) ? processFile(file, ecosystem, parser) : Promise.resolve()));

  await Promise.all(csprojFiles.map((file) =>
    processFile(file, "nuget", parseCsproj)));

  manifests.sort((a, b) => a.file.localeCompare(b.file));
  packages.sort(
    (a, b) =>
      a.manifest.localeCompare(b.manifest) || a.name.localeCompare(b.name),
  );
  const ecosystems = [...new Set(manifests.map((manifest) => manifest.ecosystem))];

  return {
    path: root,
    ecosystems,
    manifests,
    packages,
    warnings,
  };
}

export function buildDeclaredPackageIndex(project) {
  const index = new Map();
  for (const pkg of project?.packages || []) {
    const ecosystem = pkg.ecosystem ? String(pkg.ecosystem).toLowerCase() : "";
    const key = `${ecosystem}:${normalizePackageName(pkg.name)}`;
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(pkg);
  }
  return index;
}

export function annotateDeclaredPackages(items, project) {
  const index = buildDeclaredPackageIndex(project);
  if (index.size === 0) return items;

  return items.map((item) => {
    const members = Array.isArray(item.sources) ? item.sources : [item];
    const matches = [];

    for (const member of members) {
      if (member.kind !== "package") continue;
      const ecosystem = sourceToEcosystem(member.source);
      if (!ecosystem) continue;
      const key = `${ecosystem}:${normalizePackageName(member.name)}`;
      if (index.has(key)) matches.push(...index.get(key));
    }

    if (matches.length === 0) return { ...item };
    const manifests = [...new Set(matches.map((match) => match.manifest))];
    return {
      ...item,
      alreadyDeclared: true,
      declaredIn: manifests,
    };
  });
}
