import { SOURCE_IDS, SOURCE_LABELS } from "./constants.js";
import { collapseWhitespace, normalizePackageName } from "./util.js";

const STALE_AFTER_MS = 2 * 365 * 24 * 60 * 60 * 1000;

const SOURCE_TO_ECOSYSTEM = {
  npm: "npm",
  crates: "cargo",
  nuget: "nuget",
  maven: "maven",
  rubygems: "rubygems",
  packagist: "packagist",
  pypi: "pypi",
};

const PROJECT_TO_SOURCE = {
  npm: "npm",
  cargo: "crates",
  nuget: "nuget",
  maven: "maven",
  rubygems: "rubygems",
  packagist: "packagist",
  pypi: "pypi",
};

const BASE_SOURCE_SCORE = {
  github: 60,
  gitlab: 50,
  npm: 40,
  crates: 40,
  nuget: 40,
  maven: 40,
  rubygems: 40,
  packagist: 40,
  pypi: 40,
  huggingface: 30,
  dockerhub: 30,
};

export function sourceToEcosystem(sourceId) {
  return SOURCE_TO_ECOSYSTEM[sourceId] || null;
}

/**
 * Normalize a repository URL so a GitHub result and an npm package that point
 * at the same repository receive the same key. Only http(s) and common git/ssh
 * spellings are accepted.
 */
export function canonicalizeRepoUrl(value) {
  if (!value) return null;
  let text = collapseWhitespace(value);
  if (!text) return null;

  text = text.replace(/^git\+/i, "");
  const scp = text.match(/^(?:ssh:\/\/)?git@([^/:]+)[:/](.+)$/i);
  if (scp) text = `https://${scp[1]}/${scp[2]}`;
  text = text.replace(/^git:\/\//i, "https://");
  text = text.replace(/^ssh:\/\/git@/i, "https://");

  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const path = url.pathname.replace(/\.git$/i, "").replace(/\/+$/g, "");
    if (!path) return null;
    return `${url.protocol}//${url.host.toLowerCase()}${path.toLowerCase()}`;
  } catch {
    return null;
  }
}

export function mergeKeyForItem(item) {
  const repoUrl = canonicalizeRepoUrl(item.repositoryUrl);
  if (repoUrl) return `repo:${repoUrl}`;
  if (item.kind === "package" && item.name) {
    return `pkg:${item.source}:${normalizePackageName(item.name)}`;
  }
  return `src:${item.source}:${item.url || item.name}`;
}

function textTokens(value) {
  const text = collapseWhitespace(value).toLowerCase();
  const tokens = new Set();
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = match[0];
    if (token.length >= 2) tokens.add(token);
    if (/[\u3400-\u9fff]/u.test(token)) {
      for (let index = 0; index < token.length - 1; index += 1) {
        tokens.add(token.slice(index, index + 2));
      }
    }
  }
  return tokens;
}

/**
 * Small, deterministic relevance signal. Exact/name matches dominate, while
 * description overlap is only a weak hint. Popularity is applied separately.
 */
export function scoreRelevance(item, query) {
  const queryText = collapseWhitespace(query).toLowerCase();
  const queryTokens = textTokens(queryText);
  if (queryTokens.size === 0) return 0;

  const nameText = collapseWhitespace(item.name).toLowerCase();
  const shortName = nameText.split("/").pop() || nameText;
  const descriptionText = collapseWhitespace(item.description).toLowerCase();
  const nameTokens = textTokens(nameText);
  const descriptionTokens = textTokens(descriptionText);

  let score = 0;
  if (nameText === queryText || shortName === queryText) score += 100;
  if (queryText.length >= 3 && nameText.includes(queryText)) score += 30;
  if (queryText.length >= 3 && descriptionText.includes(queryText)) score += 8;

  for (const token of queryTokens) {
    if (nameTokens.has(token)) score += 8;
    if (descriptionTokens.has(token)) score += 2;
  }

  return score;
}

export function attachRelevance(items, queries) {
  for (const item of items) {
    let best = 0;
    for (const query of queries) {
      best = Math.max(best, scoreRelevance(item, query));
    }
    item.relevance = best;
    const updatedAt = item.updatedAt ? Date.parse(item.updatedAt) : NaN;
    item.stale =
      Number.isFinite(updatedAt) &&
      !item.archived &&
      Date.now() - updatedAt > STALE_AFTER_MS;
  }
  return items;
}

export function compareCandidates(left, right) {
  const relevance = (right.relevance || 0) - (left.relevance || 0);
  if (relevance !== 0) return relevance;

  const archived = Number(Boolean(left.archived)) - Number(Boolean(right.archived));
  if (archived !== 0) return archived;

  const popularity = (Number(right.popularity) || 0) - (Number(left.popularity) || 0);
  if (popularity !== 0) return popularity;

  const leftTime = left.updatedAt ? Date.parse(left.updatedAt) : 0;
  const rightTime = right.updatedAt ? Date.parse(right.updatedAt) : 0;
  return (rightTime || 0) - (leftTime || 0);
}

function sourceHintScore(sourceId, queryText) {
  const patterns = {
    npm: /\b(?:npm|node(?:\.js)?|javascript|typescript|js package)\b/,
    crates: /\b(?:crate|rust|cargo)\b/,
    nuget: /\b(?:nuget|dotnet|\.net|c#)\b/,
    maven: /\b(?:maven|java|spring)\b/,
    rubygems: /\b(?:ruby|rubygems|gem)\b/,
    packagist: /\b(?:php|packagist|composer)\b/,
    pypi: /\b(?:python|pip|pypi|python package|python library)\b/,
    huggingface: /\b(?:hugging ?face|model|llm|transformer)\b/,
    dockerhub: /\b(?:docker|container image|container)\b/,
  };
  const pattern = patterns[sourceId];
  return pattern && pattern.test(queryText) ? 70 : 0;
}

/**
 * Return source priority and display-group order for the current project and
 * query text. Project ecosystems are a priority hint, never a hard filter.
 */
export function orderSourcesForTask(sources, { project, queries }) {
  const queryText = queries.join(" ").toLowerCase();
  const projectEcosystems = new Set(project?.ecosystems || []);
  const scores = new Map();

  for (const source of sources) {
    let score = BASE_SOURCE_SCORE[source.id] ?? 30;
    const directEcosystem = Object.entries(PROJECT_TO_SOURCE).find(
      ([ecosystem, sourceId]) =>
        sourceId === source.id && projectEcosystems.has(ecosystem),
    );
    if (directEcosystem) score += 100;

    if (
      (projectEcosystems.has("pypi") || projectEcosystems.has("go")) &&
      (source.id === "github" || source.id === "gitlab")
    ) {
      score += 30;
    }

    if (source.id === "github" || source.id === "gitlab") score += 10;
    score += sourceHintScore(source.id, queryText);
    scores.set(source.id, score);
  }

  const ordered = [...sources].sort((left, right) => {
    const difference = scores.get(right.id) - scores.get(left.id);
    if (difference !== 0) return difference;
    return SOURCE_IDS.indexOf(left.id) - SOURCE_IDS.indexOf(right.id);
  });

  return {
    ordered,
    scores,
    groupOrder: [...new Set(ordered.map((source) => source.group))],
  };
}

/**
 * Merge candidates that represent the same repository/package. The primary
 * member is the highest-priority source, while every member stays attached so
 * the output can show "多来源" and source-specific metrics.
 */
export function mergeCandidates(buckets, sources, sourceOrder) {
  const membersByKey = new Map();

  for (const source of sources) {
    const bucket = buckets.get(source.id);
    if (!bucket) continue;
    for (const item of bucket.values()) {
      const key = mergeKeyForItem(item);
      if (!membersByKey.has(key)) membersByKey.set(key, []);
      membersByKey.get(key).push(item);
    }
  }

  const orderIndex = new Map(sourceOrder.map((source, index) => [source.id, index]));
  const merged = [];

  for (const members of membersByKey.values()) {
    const sortedMembers = [...members].sort((left, right) => {
      const difference =
        (orderIndex.get(left.source) ?? Number.MAX_SAFE_INTEGER) -
        (orderIndex.get(right.source) ?? Number.MAX_SAFE_INTEGER);
      if (difference !== 0) return difference;
      return String(left.name).localeCompare(String(right.name));
    });
    const primary = sortedMembers[0];
    const metas = [...new Set(sortedMembers.map((member) => member.meta).filter(Boolean))];
    const description =
      sortedMembers.find((member) => member.description)?.description || "";
    const license =
      sortedMembers.find((member) => member.license)?.license || "";

    merged.push({
      ...primary,
      description,
      license,
      meta: metas.join(" / "),
      archived: sortedMembers.some((member) => member.archived === true),
      multiSource: sortedMembers.length > 1,
      primarySource: primary.source,
      sources: sortedMembers.map((member) => ({
        source: member.source,
        label: SOURCE_LABELS[member.source] || member.source,
        name: member.name,
        url: member.url,
        meta: member.meta,
        kind: member.kind,
        popularity: member.popularity,
        archived: member.archived,
      })),
    });
  }

  return {
    merged,
    totalBeforeMerge: [...buckets.values()].reduce((sum, bucket) => sum + bucket.size, 0),
  };
}
