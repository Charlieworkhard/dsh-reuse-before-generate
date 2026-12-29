import { isAbsolute } from "node:path";
import { TtlCache } from "./cache.js";
import { detectProject, annotateDeclaredPackages } from "./project.js";
import {
  attachRelevance,
  compareCandidates,
  mergeCandidates,
  orderSourcesForTask,
} from "./rank.js";
import { getSelectedSources } from "./sources.js";
import {
  buildQueries,
  clampInteger,
  errorMessage,
  isPlainObject,
  truncate,
} from "./util.js";

const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CACHE_ENTRIES = 500;
const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_DEADLINE_MS = 45_000;

let sharedCache;

function getSharedCache(env) {
  if (!sharedCache) {
    sharedCache = new TtlCache({
      ttlMs: clampInteger(
        env.REUSE_MCP_CACHE_TTL_MS,
        DEFAULT_CACHE_TTL_MS,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
      maxEntries: clampInteger(
        env.REUSE_MCP_CACHE_MAX,
        DEFAULT_CACHE_ENTRIES,
        0,
        10_000,
      ),
    });
  }
  return sharedCache;
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    () => run(),
  );
  await Promise.all(workers);
  return results;
}

function buildWebQueries(queries) {
  const primary = queries[0];
  const secondary = queries[1];
  const candidates = [
    `${primary} open source OR self-hosted`,
    `best ${primary} site:reddit.com OR site:news.ycombinator.com`,
    `awesome ${primary}`,
    secondary ? `${secondary} alternatives` : "",
  ];
  return candidates.filter(Boolean).slice(0, 4);
}

function combineSignals(first, second) {
  const controller = new AbortController();
  const cleanups = [];

  for (const signal of [first, second]) {
    if (!signal) continue;
    if (signal.aborted) {
      controller.abort(signal.reason);
      continue;
    }
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    cleanups.push(() => signal.removeEventListener("abort", onAbort));
  }

  return {
    signal: controller.signal,
    cleanup() {
      for (const cleanup of cleanups) cleanup();
    },
  };
}

/**
 * Run a reuse search. Source failures are reported per source instead of being
 * silently converted into "nothing exists".
 */
export async function runResearch(args = {}, deps = {}) {
  if (!isPlainObject(args)) {
    throw new Error("Tool arguments must be a JSON object.");
  }

  const env = deps.env || process.env;
  const queries = buildQueries(args);
  if (queries.length === 0) {
    throw new Error(
      "Please provide at least one query, description, keywords, or queries entry.",
    );
  }

  const selectedSources = deps.sources || getSelectedSources(args.ecosystems);
  if (selectedSources.length === 0) {
    throw new Error("No search sources selected.");
  }

  const hardMaxResults = clampInteger(env.REUSE_MCP_MAX_RESULTS, 8, 1, 8);
  const hardMaxTotalResults = clampInteger(
    env.REUSE_MCP_MAX_TOTAL_RESULTS,
    50,
    1,
    50,
  );
  const maxResults = Math.min(
    clampInteger(args.maxResults, 2, 1, 8),
    hardMaxResults,
  );
  const maxTotalResults = Math.min(
    clampInteger(args.maxTotalResults, 6, 1, 50),
    hardMaxTotalResults,
  );
  const timeoutMs = clampInteger(
    env.REUSE_MCP_TIMEOUT_MS,
    DEFAULT_TIMEOUT_MS,
    1_000,
    30_000,
  );
  const concurrency = clampInteger(
    env.REUSE_MCP_CONCURRENCY,
    DEFAULT_CONCURRENCY,
    1,
    12,
  );
  const deadlineMs = clampInteger(
    env.REUSE_MCP_DEADLINE_MS,
    DEFAULT_DEADLINE_MS,
    5_000,
    55_000,
  );
  const baseFetch = deps.fetchImpl || fetch;
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(
    () => deadlineController.abort(new Error("reuse search deadline exceeded")),
    deadlineMs,
  );
  deadlineTimer.unref?.();

  // Bind one overall deadline to every per-source request. Each adapter still
  // owns its shorter per-request timeout; this wrapper only adds the hard cap
  // so a DSH tool call can return partial results before DSH times it out.
  const fetchImpl = (url, init = {}) => {
    const combined = combineSignals(init.signal, deadlineController.signal);
    return Promise.resolve()
      .then(() => baseFetch(url, { ...init, signal: combined.signal }))
      .finally(() => combined.cleanup());
  };
  const cache = deps.cache === false ? null : deps.cache || getSharedCache(env);
  const now = deps.now || (() => new Date());
  const detectProjectImpl = deps.detectProject || detectProject;
  const projectPath = args.projectPath || env.REUSE_MCP_PROJECT;

  let projectPromise;
  if (!projectPath) {
    projectPromise = Promise.resolve(null);
  } else if (!isAbsolute(String(projectPath))) {
    // Under DSH the MCP process cwd is the server directory, not the user's
    // workspace, so silently resolving a relative path would inspect the wrong
    // project. Refuse to guess.
    projectPromise = Promise.resolve({
      path: String(projectPath),
      ecosystems: [],
      manifests: [],
      packages: [],
      warnings: [],
      error:
        "projectPath 必须是绝对路径；DSH 的 MCP 进程工作目录不是当前工作区。",
    });
  } else {
    projectPromise = detectProjectImpl(projectPath).catch((error) => ({
      path: String(projectPath),
      ecosystems: [],
      manifests: [],
      packages: [],
      warnings: [],
      error: errorMessage(error),
    }));
  }

  const statuses = new Map();
  const buckets = new Map();

  for (const source of selectedSources) {
    statuses.set(source.id, {
      id: source.id,
      label: source.label,
      attempts: 0,
      successes: 0,
      failures: 0,
      errors: [],
      results: 0,
    });
    buckets.set(source.id, new Map());
  }

  const tasks = [];
  for (const query of queries) {
    for (const source of selectedSources) {
      tasks.push({ query, source });
    }
  }

  let taskResults;
  try {
    taskResults = await mapLimit(tasks, concurrency, async ({ query, source }) => {
      const cacheKey = `${source.id}:${query.toLowerCase()}:${maxResults}`;
      const status = statuses.get(source.id);
      status.attempts += 1;

      if (deadlineController.signal.aborted) {
        const message = "整体检索超时，已保留已完成来源的结果";
        status.failures += 1;
        status.errors.push(message);
        return { source, query, results: [], error: message };
      }

      try {
        let results = cache?.get(cacheKey);
        const fromCache = Array.isArray(results);
        if (!fromCache) {
          results = await source.search(query, {
            limit: maxResults,
            timeoutMs,
            fetchImpl,
            env,
          });
          if (!Array.isArray(results)) {
            throw new Error("search source returned a non-array result");
          }
          cache?.set(cacheKey, results);
        }

        results = results.slice(0, maxResults);
        status.successes += 1;
        return { source, query, results, error: null };
      } catch (error) {
        const message = deadlineController.signal.aborted
          ? "整体检索超时，已保留已完成来源的结果"
          : truncate(errorMessage(error), 240);
        status.failures += 1;
        status.errors.push(message);
        return { source, query, results: [], error: message };
      }
    });
  } finally {
    clearTimeout(deadlineTimer);
  }

  for (const taskResult of taskResults) {
    const bucket = buckets.get(taskResult.source.id);
    for (const item of taskResult.results) {
      if (!item || typeof item !== "object") continue;
      if (!item.name) continue;
      const key = `${item.source || taskResult.source.id}:${item.url || item.name}`;
      if (!bucket.has(key)) {
        bucket.set(key, { ...item, source: item.source || taskResult.source.id });
      }
    }
  }

  const project = await projectPromise;

  const sourceOrdering = orderSourcesForTask(selectedSources, {
    project,
    queries,
  });
  const mergeInfo = mergeCandidates(
    buckets,
    selectedSources,
    sourceOrdering.ordered,
  );
  const merged = attachRelevance(mergeInfo.merged, queries);
  const annotated = annotateDeclaredPackages(merged, project);

  const groupOf = (item) => {
    if (item.kind === "repository") return "repositories";
    if (item.kind === "package") return "packages";
    return "assets";
  };

  const queues = new Map(
    sourceOrdering.ordered.map((source) => [source.id, []]),
  );
  for (const item of annotated) {
    const sourceId = item.primarySource || item.source;
    if (queues.has(sourceId)) queues.get(sourceId).push(item);
  }
  for (const queue of queues.values()) queue.sort(compareCandidates);

  const orderedSources = [...sourceOrdering.ordered].sort((left, right) => {
    const leftScore =
      sourceOrdering.scores.get(left.id) +
      Math.min(80, (queues.get(left.id)[0]?.relevance || 0) * 0.5);
    const rightScore =
      sourceOrdering.scores.get(right.id) +
      Math.min(80, (queues.get(right.id)[0]?.relevance || 0) * 0.5);
    if (rightScore !== leftScore) return rightScore - leftScore;
    return 0;
  });
  const groupOrder = [...new Set(orderedSources.map((source) => source.group))];

  const selected = [];
  const selectedSet = new Set();

  // Guarantee that already-declared dependencies and exact name matches are
  // considered before the round-robin fills the remaining global budget.
  for (const item of [...annotated]
    .filter((candidate) => candidate.alreadyDeclared)
    .sort(compareCandidates)
    .slice(0, Math.min(3, maxTotalResults))) {
    if (selected.length >= maxTotalResults) break;
    selected.push(item);
    selectedSet.add(item);
  }
  for (const item of [...annotated]
    .filter((candidate) => candidate.relevance >= 100)
    .sort(compareCandidates)
    .slice(0, Math.min(3, maxTotalResults))) {
    if (selected.length >= maxTotalResults) break;
    if (selectedSet.has(item)) continue;
    selected.push(item);
    selectedSet.add(item);
  }

  for (
    let rank = 0;
    rank < maxResults && selected.length < maxTotalResults;
    rank += 1
  ) {
    for (const source of orderedSources) {
      const item = queues.get(source.id)[rank];
      if (!item) continue;
      if (selectedSet.has(item)) continue;
      if (selected.length >= maxTotalResults) break;
      selected.push(item);
      selectedSet.add(item);
    }
  }

  const groups = {
    repositories: [],
    packages: [],
    assets: [],
  };
  const displayedBySource = new Map();

  for (const item of selected) {
    groups[groupOf(item)].push(item);
    for (const member of item.sources || [item]) {
      displayedBySource.set(
        member.source,
        (displayedBySource.get(member.source) || 0) + 1,
      );
    }
  }

  const sourceStatuses = [];
  for (const source of selectedSources) {
    const status = statuses.get(source.id);
    status.results = buckets.get(source.id).size;
    const state =
      status.failures > 0
        ? status.successes > 0
          ? "partial"
          : "error"
        : "ok";
    sourceStatuses.push({
      id: status.id,
      label: status.label,
      status: state,
      results: status.results,
      shown: displayedBySource.get(status.id) || 0,
      attempts: status.attempts,
      failures: status.failures,
      message:
        status.errors.length > 0
          ? truncate([...new Set(status.errors)].join("; "), 300)
          : "",
    });
  }

  const includeWebQueries = args.includeWebQueries === true;
  const compact = args.compact !== false;
  const timestamp = now();
  const generatedAt =
    timestamp instanceof Date ? timestamp.toISOString() : new Date(timestamp).toISOString();

  return {
    queries,
    ecosystems: selectedSources.map((source) => source.id),
    maxResults,
    maxTotalResults,
    compact,
    groupOrder,
    groups,
    stats: {
      totalBeforeMerge: mergeInfo.totalBeforeMerge,
      totalAfterMerge: mergeInfo.merged.length,
      displayed: selected.length,
      truncated: Math.max(0, mergeInfo.merged.length - selected.length),
      multiSourceDisplayed: selected.filter((item) => item.multiSource).length,
      exactMatches: selected.filter((item) => item.relevance >= 100).length,
      declaredDisplayed: selected.filter((item) => item.alreadyDeclared).length,
    },
    sourceStatuses,
    project,
    webQueries: includeWebQueries ? buildWebQueries(queries) : [],
    generatedAt,
  };
}
