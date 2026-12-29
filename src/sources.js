import {
  SOURCE_LABELS,
  SOURCE_IDS,
} from "./constants.js";
import {
  collapseWhitespace,
  formatNumber,
  shortDate,
  truncate,
} from "./util.js";

const USER_AGENT = "dsh-reuse-before-generate/1.0 (DSH MCP server)";

function licenseName(value) {
  if (!value) return "";
  if (typeof value === "string") return value === "NOASSERTION" ? "" : value;
  if (typeof value === "object") {
    return licenseName(value.spdx_id || value.type || value.name || value.key);
  }
  return "";
}

function describe(value, maxChars = 400) {
  return truncate(collapseWhitespace(value), maxChars);
}

function metaLine(parts) {
  return parts.filter((part) => Boolean(part)).join(" · ");
}

async function fetchJson(url, options = {}) {
  const {
    headers = {},
    timeoutMs = 8000,
    fetchImpl = fetch,
  } = options;

  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "User-Agent": USER_AGENT,
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });

  if (!response.ok) {
    let detail = "";
    try {
      detail = collapseWhitespace(await response.text()).slice(0, 180);
    } catch {
      // The status code is still useful when the body cannot be read.
    }
    throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }

  try {
    return await response.json();
  } catch (error) {
    if (
      error?.name === "TimeoutError" ||
      error?.name === "AbortError" ||
      error?.code === "UND_ERR_ABORTED"
    ) {
      throw new Error(`request timed out after ${timeoutMs}ms`);
    }
    if (error instanceof SyntaxError) {
      throw new Error(`HTTP ${response.status}: response is not valid JSON`);
    }
    throw error;
  }
}

async function searchGitHub(query, { limit, timeoutMs, fetchImpl, env }) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = env?.GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;

  const url = new URL("https://api.github.com/search/repositories");
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", String(limit));

  const data = await fetchJson(url, { headers, timeoutMs, fetchImpl });
  const items = Array.isArray(data?.items) ? data.items : [];

  return items.map((repo) => {
    const license = licenseName(repo.license?.spdx_id);
    const description = describe(repo.description);
    const language = repo.language || "";
    const updated = shortDate(repo.pushed_at || repo.updated_at);
    return {
      source: "github",
      kind: "repository",
      name: repo.full_name,
      url: repo.html_url,
      repositoryUrl: repo.html_url,
      description,
      license,
      popularity: Number(repo.stargazers_count) || 0,
      meta: metaLine([
        "GitHub",
        repo.stargazers_count !== undefined
          ? `★ ${formatNumber(repo.stargazers_count)}`
          : "",
        language,
        updated ? `更新 ${updated}` : "",
        license,
        repo.archived ? "已归档" : "",
      ]),
      updatedAt: repo.pushed_at || repo.updated_at || null,
      archived: Boolean(repo.archived),
    };
  });
}

async function searchGitLab(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://gitlab.com/api/v4/projects");
  url.searchParams.set("search", query);
  url.searchParams.set("simple", "true");
  url.searchParams.set("per_page", String(limit));
  url.searchParams.set("order_by", "star_count");
  url.searchParams.set("sort", "desc");

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  if (!Array.isArray(data)) return [];

  return data.map((project) => {
    const updated = shortDate(project.last_activity_at);
    return {
      source: "gitlab",
      kind: "repository",
      name: project.path_with_namespace,
      url: project.web_url,
      repositoryUrl: project.web_url,
      description: describe(project.description),
      // The projects list endpoint does not include license or archived.
      license: "",
      popularity: Number(project.star_count) || 0,
      meta: metaLine([
        "GitLab",
        project.star_count !== undefined
          ? `★ ${formatNumber(project.star_count)}`
          : "",
        updated ? `更新 ${updated}` : "",
      ]),
      updatedAt: project.last_activity_at || null,
    };
  });
}

async function searchNpm(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://registry.npmjs.org/-/v1/search");
  url.searchParams.set("text", query);
  url.searchParams.set("size", String(limit));

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const objects = Array.isArray(data?.objects) ? data.objects : [];

  return objects.map((result) => {
    const pkg = result.package || {};
    const monthly = Number(result.downloads?.monthly);
    const license = licenseName(pkg.license);
    const updated = shortDate(pkg.date || result.updated);
    return {
      source: "npm",
      kind: "package",
      name: pkg.name,
      url: pkg.links?.npm || `https://www.npmjs.com/package/${pkg.name}`,
      repositoryUrl: pkg.links?.repository || "",
      description: describe(pkg.description),
      license,
      popularity: Number.isFinite(monthly) ? monthly : 0,
      meta: metaLine([
        "npm",
        pkg.version ? `v${pkg.version}` : "",
        Number.isFinite(monthly) ? `月下载 ${formatNumber(monthly)}` : "",
        updated ? `更新 ${updated}` : "",
        license,
      ]),
      updatedAt: pkg.date || result.updated || null,
    };
  });
}

async function searchCrates(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://crates.io/api/v1/crates");
  url.searchParams.set("q", query);
  url.searchParams.set("per_page", String(limit));
  url.searchParams.set("sort", "relevance");

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const crates = Array.isArray(data?.crates) ? data.crates : [];

  return crates.map((crate) => ({
    source: "crates",
    kind: "package",
    name: crate.name,
    url: `https://crates.io/crates/${encodeURIComponent(crate.name)}`,
    repositoryUrl: crate.repository || "",
    description: describe(crate.description),
    license: licenseName(crate.license),
    popularity: Number(crate.downloads) || 0,
    meta: metaLine([
      "crates.io",
      crate.max_version ? `v${crate.max_version}` : "",
      crate.downloads !== undefined
        ? `下载 ${formatNumber(crate.downloads)}`
        : "",
      shortDate(crate.updated_at) ? `更新 ${shortDate(crate.updated_at)}` : "",
    ]),
    updatedAt: crate.updated_at || null,
  }));
}

async function searchNuGet(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://azuresearch-usnc.nuget.org/query");
  url.searchParams.set("q", query);
  url.searchParams.set("take", String(limit));
  url.searchParams.set("prerelease", "false");

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const packages = Array.isArray(data?.data) ? data.data : [];

  return packages.map((pkg) => ({
    source: "nuget",
    kind: "package",
    name: pkg.id,
    url: pkg.projectUrl || `https://www.nuget.org/packages/${pkg.id}`,
    repositoryUrl: pkg.projectUrl || "",
    description: describe(pkg.description || pkg.summary),
    license: "",
    popularity: Number(pkg.totalDownloads) || 0,
    meta: metaLine([
      "NuGet",
      pkg.version ? `v${pkg.version}` : "",
      pkg.totalDownloads !== undefined
        ? `下载 ${formatNumber(pkg.totalDownloads)}`
        : "",
      pkg.verified ? "已验证" : "",
    ]),
  }));
}

async function searchHuggingFace(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://huggingface.co/api/models");
  url.searchParams.set("search", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("sort", "downloads");
  url.searchParams.set("direction", "-1");
  url.searchParams.set("full", "true");

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  if (!Array.isArray(data)) return [];

  return data.map((model) => ({
    source: "huggingface",
    kind: "model",
    name: model.id,
    url: `https://huggingface.co/${model.id}`,
    description: describe(
      model.pipeline_tag ? `Pipeline: ${model.pipeline_tag}` : "",
    ),
    license: licenseName(model.cardData?.license),
    popularity: Number(model.downloads) || 0,
    meta: metaLine([
      "Hugging Face",
      model.downloads !== undefined
        ? `下载 ${formatNumber(model.downloads)}`
        : "",
      model.likes !== undefined ? `♥ ${formatNumber(model.likes)}` : "",
      model.pipeline_tag || "",
      shortDate(model.lastModified) ? `更新 ${shortDate(model.lastModified)}` : "",
    ]),
    updatedAt: model.lastModified || null,
  }));
}

async function searchDockerHub(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://hub.docker.com/v2/search/repositories/");
  url.searchParams.set("query", query);
  url.searchParams.set("page_size", String(limit));

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const results = Array.isArray(data?.results) ? data.results : [];

  return results.map((repo) => ({
    source: "dockerhub",
    kind: "container",
    name: repo.repo_name,
    url: `https://hub.docker.com/r/${repo.repo_name}`,
    description: describe(repo.short_description),
    license: "",
    popularity: Number(repo.pull_count) || 0,
    meta: metaLine([
      "Docker Hub",
      repo.pull_count !== undefined
        ? `拉取 ${formatNumber(repo.pull_count)}`
        : "",
      repo.star_count !== undefined
        ? `★ ${formatNumber(repo.star_count)}`
        : "",
      repo.is_official ? "官方镜像" : "",
      repo.is_automated ? "自动构建" : "",
    ]),
    updatedAt: repo.last_updated || null,
  }));
}

async function searchMaven(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://search.maven.org/solrsearch/select");
  url.searchParams.set("q", query);
  url.searchParams.set("rows", String(limit));
  url.searchParams.set("wt", "json");

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const docs = Array.isArray(data?.response?.docs) ? data.response.docs : [];

  return docs.map((artifact) => {
    const timestamp = Number(artifact.timestamp);
    const updatedAt =
      Number.isFinite(timestamp) && !Number.isNaN(new Date(timestamp).getTime())
        ? new Date(timestamp).toISOString()
        : null;
    return {
      source: "maven",
      kind: "package",
      name: artifact.id,
      url: `https://central.sonatype.com/artifact/${artifact.id}`,
      description: "",
      license: "",
      popularity: Number(artifact.versionCount) || 0,
      meta: metaLine([
        "Maven Central",
        artifact.latestVersion ? `v${artifact.latestVersion}` : "",
        artifact.versionCount !== undefined
          ? `${formatNumber(artifact.versionCount)} 个版本`
          : "",
        updatedAt ? `更新 ${shortDate(updatedAt)}` : "",
      ]),
      updatedAt,
    };
  });
}

async function searchRubyGems(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://rubygems.org/api/v1/search.json");
  url.searchParams.set("query", query);

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  if (!Array.isArray(data)) return [];

  return data.slice(0, limit).map((gem) => ({
    source: "rubygems",
    kind: "package",
    name: gem.name,
    url: gem.project_uri || `https://rubygems.org/gems/${gem.name}`,
    repositoryUrl: gem.source_code_uri || gem.homepage_uri || "",
    description: describe(gem.info),
    license: Array.isArray(gem.licenses) ? gem.licenses.join(", ") : "",
    popularity: Number(gem.downloads) || 0,
    meta: metaLine([
      "RubyGems",
      gem.version ? `v${gem.version}` : "",
      gem.downloads !== undefined
        ? `下载 ${formatNumber(gem.downloads)}`
        : "",
    ]),
  }));
}

async function searchPackagist(query, { limit, timeoutMs, fetchImpl }) {
  const url = new URL("https://packagist.org/search.json");
  url.searchParams.set("q", query);

  const data = await fetchJson(url, { timeoutMs, fetchImpl });
  const results = Array.isArray(data?.results) ? data.results : [];

  return results.slice(0, limit).map((pkg) => ({
    source: "packagist",
    kind: "package",
    name: pkg.name,
    url: pkg.url || `https://packagist.org/packages/${pkg.name}`,
    repositoryUrl: pkg.repository || "",
    description: describe(pkg.description),
    license: "",
    popularity: Number(pkg.downloads) || 0,
    meta: metaLine([
      "Packagist",
      pkg.downloads !== undefined
        ? `下载 ${formatNumber(pkg.downloads)}`
        : "",
      pkg.abandoned ? "已废弃" : "",
    ]),
    updatedAt: null,
  }));
}

const PYPI_STOP_WORDS = new Set([
  "python",
  "library",
  "libraries",
  "package",
  "packages",
  "for",
  "the",
  "a",
  "an",
  "open",
  "source",
  "maintained",
]);

function pypiCandidateNames(query, limit) {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9._-]+/)
    .map((token) => token.replace(/^[-.]+|[-.]+$/g, ""))
    .filter(Boolean);
  if (tokens.length === 0) return [];

  const candidates = new Set();
  candidates.add(tokens.join("-"));
  const significant = tokens.filter((token) => !PYPI_STOP_WORDS.has(token));
  if (significant.length > 0) candidates.add(significant.join("-"));
  return [...candidates].slice(0, Math.max(1, Math.min(limit, 3)));
}

function pypiRepositoryUrl(info) {
  const urls = info?.project_urls;
  if (urls && typeof urls === "object") {
    for (const [label, value] of Object.entries(urls)) {
      if (
        typeof value === "string" &&
        value &&
        /repo|source|code|homepage|github|gitlab/i.test(label)
      ) {
        return value;
      }
    }
  }
  return typeof info?.home_page === "string" ? info.home_page : "";
}

async function searchPyPI(query, { limit, timeoutMs, fetchImpl }) {
  const candidates = pypiCandidateNames(query, limit);
  const items = [];
  for (const packageName of candidates) {
    try {
      const data = await fetchJson(
        `https://pypi.org/pypi/${encodeURIComponent(packageName)}/json`,
        {
          timeoutMs,
          fetchImpl,
          headers: { Accept: "application/json" },
        },
      );
      const info = data?.info;
      if (!info?.name) continue;
      const versionCount = data?.releases
        ? Object.keys(data.releases).length
        : 0;
      const license = licenseName(info.license);
      const requiresPython = info.requires_python || "";
      items.push({
        source: "pypi",
        kind: "package",
        name: info.name,
        url: `https://pypi.org/project/${encodeURIComponent(info.name)}/`,
        repositoryUrl: pypiRepositoryUrl(info),
        description: describe(info.summary),
        license,
        popularity: versionCount,
        meta: metaLine([
          "PyPI",
          info.version ? `v${info.version}` : "",
          requiresPython ? `Python ${requiresPython}` : "",
          versionCount ? `${formatNumber(versionCount)} 个版本` : "",
          license,
        ]),
        updatedAt: null,
      });
      if (items.length >= limit) break;
    } catch {
      // Exact-name lookup is best-effort; missing names are normal.
    }
  }
  return items;
}

export const SOURCES = [
  {
    id: "github",
    label: SOURCE_LABELS.github,
    group: "repositories",
    search: searchGitHub,
  },
  {
    id: "gitlab",
    label: SOURCE_LABELS.gitlab,
    group: "repositories",
    search: searchGitLab,
  },
  {
    id: "npm",
    label: SOURCE_LABELS.npm,
    group: "packages",
    search: searchNpm,
  },
  {
    id: "crates",
    label: SOURCE_LABELS.crates,
    group: "packages",
    search: searchCrates,
  },
  {
    id: "nuget",
    label: SOURCE_LABELS.nuget,
    group: "packages",
    search: searchNuGet,
  },
  {
    id: "maven",
    label: SOURCE_LABELS.maven,
    group: "packages",
    search: searchMaven,
  },
  {
    id: "rubygems",
    label: SOURCE_LABELS.rubygems,
    group: "packages",
    search: searchRubyGems,
  },
  {
    id: "packagist",
    label: SOURCE_LABELS.packagist,
    group: "packages",
    search: searchPackagist,
  },
  {
    id: "pypi",
    label: SOURCE_LABELS.pypi,
    group: "packages",
    search: searchPyPI,
  },
  {
    id: "huggingface",
    label: SOURCE_LABELS.huggingface,
    group: "assets",
    search: searchHuggingFace,
  },
  {
    id: "dockerhub",
    label: SOURCE_LABELS.dockerhub,
    group: "assets",
    search: searchDockerHub,
  },
];

export function getSelectedSources(ecosystems) {
  const requested = Array.isArray(ecosystems)
    ? ecosystems
    : typeof ecosystems === "string"
      ? ecosystems.split(",")
      : [];

  const aliases = {
    docker: "dockerhub",
    hf: "huggingface",
    crate: "crates",
    ruby: "rubygems",
    composer: "packagist",
  };

  const normalized = requested
    .map((id) => String(id).trim().toLowerCase())
    .map((id) => aliases[id] || id)
    .filter((id) => SOURCE_IDS.includes(id));

  if (requested.length > 0 && normalized.length === 0) {
    throw new Error(
      `No valid ecosystem/source. Use one or more of: ${SOURCE_IDS.join(", ")}`,
    );
  }

  if (normalized.length === 0) return SOURCES;
  const wanted = new Set(normalized);
  return SOURCES.filter((source) => wanted.has(source.id));
}

export { fetchJson };
