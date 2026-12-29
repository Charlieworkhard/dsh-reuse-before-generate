const EXAMPLES = [
  {
    task: "Fix the off-by-one error in the pagination helper.",
    dependencies: [],
    answer: {
      use: false,
      bounded: true,
      standardLibraryCovers: false,
      queries: [],
      reason: "routine bug fix",
    },
  },
  {
    task: "Find and compare Rust libraries for parsing and validating fillable PDF forms.",
    dependencies: [],
    answer: {
      use: true,
      bounded: true,
      standardLibraryCovers: false,
      queries: ["rust pdf form parser", "pdf form validation rust"],
      reason: "explicit library comparison",
    },
  },
  {
    task: "Build a terminal Markdown viewer with tables, syntax highlighting, links, and width-aware wrapping. The project environment already has rich installed.",
    dependencies: [],
    installed: ["rich"],
    answer: {
      use: false,
      bounded: true,
      standardLibraryCovers: false,
      queries: [],
      reason: "rich is already installed and clearly covers the task",
    },
  },
  {
    task: "Implement a cron helper that returns future run times. The project already declares cron-parser in package.json.",
    dependencies: ["cron-parser"],
    answer: {
      use: false,
      bounded: true,
      standardLibraryCovers: false,
      queries: [],
      reason: "a relevant dependency is already declared",
    },
  },
  {
    task: "Implement CSV validation for a small schema. The project already declares pydantic.",
    dependencies: ["pydantic"],
    answer: {
      use: false,
      bounded: true,
      standardLibraryCovers: false,
      queries: [],
      reason: "a relevant dependency is already declared",
    },
  },
];

function normalizeList(values) {
  return [
    ...new Set(
      (Array.isArray(values) ? values : [])
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
  ];
}

function routeSummary(route) {
  if (!route || typeof route !== "object") return "not provided";
  const features = route.features || {};
  return [
    `action=${route.action || "unknown"}`,
    `explicitSearch=${Boolean(features.explicitSearch)}`,
    `negativeTask=${Boolean(features.negativeTask)}`,
    `uncertainty=${Boolean(features.uncertainty)}`,
    `domain=${Boolean(features.domain)}`,
    `smallTask=${Boolean(features.smallTask)}`,
    `complex=${Boolean(features.complex)}`,
  ].join(", ");
}

/**
 * Build the routing-judge prompt. This is intentionally deterministic and
 * shared by the DSH plugin and the offline evaluation script.
 */
export function buildJudgePrompt(
  task,
  { dependencies = [], installedPackages = [], route = null } = {},
) {
  const deps = normalizeList(dependencies).slice(0, 50);
  const installed = normalizeList(installedPackages).slice(0, 160);
  const examples = EXAMPLES.map((example, index) => {
    const dependencyText = example.dependencies.length
      ? `\nProject dependencies: ${example.dependencies.join(", ")}`
      : "";
    const installedText = example.installed?.length
      ? `\nInstalled packages: ${example.installed.join(", ")}`
      : "";
    return `Example ${index + 1}:\nTask: ${example.task}${dependencyText}${installedText}\nAnswer: ${JSON.stringify(example.answer)}`;
  }).join("\n\n");

  return [
    "You are the routing judge for a coding assistant's reuse-before-generate search.",
    "Decide whether searching public code and package registries is likely to improve the result enough to justify the search.",
    "Return only one JSON object, no markdown, with this shape:",
    '{"use":true|false,"bounded":true|false,"standardLibraryCovers":true|false,"queries":["short capability query", "...",],"reason":"short explanation"}',
    "",
    "Default to use=false.",
    "",
    "Use true when at least one is true:",
    "- the user explicitly asks to find, compare, or reuse an existing implementation;",
    "- the task is substantial and spans several capabilities where multiple libraries or approaches plausibly fit, so choosing and combining existing components is uncertain;",
    "- the user is weighing build-versus-adopt or has no clear preferred library.",
    "",
    "Use false when at least one is true:",
    "- a specific library or tool is already named, already declared in project dependencies, or is the obvious standard choice for a single-purpose task;",
    "- a clearly relevant library is already installed in the project environment (for example rich for a terminal Markdown viewer), even when the task spans several features;",
    "- the task is a single-component utility or a niche-format parser, and the user did not explicitly ask to find or compare libraries; the base model can inspect package registries itself, so automatic search is not clearly net-positive;",
    "- the task is routine (fix, refactor, CRUD, configuration, tests, docs) or small;",
    "- one standard library clearly covers the task with little integration risk;",
    "- the user forbids searching, forbids external/third-party dependencies, or explicitly asks to implement from scratch.",
    "- the request has no concrete deliverable, interface, or acceptance boundary and is an open-ended build (for example 'build a workflow engine with a web UI' with no scope); searching libraries will not solve an unbounded scope;",
    "- a standard library, database built-in, or OS tool clearly covers the core of a single-component task (for example SQLite FTS5 for a local full-text CLI);",
    "",
    "A generic line such as 'prefer a maintained existing library' is not by itself a search request. It matters only when the task is substantial and library choice is uncertain.",
    "A task that is broad and feature-heavy, such as a terminal Markdown viewer with tables, highlighting, links, and wrapping, is more likely to benefit from comparing libraries than a single-purpose helper.",
    "A small self-contained parser or algorithm is still use=false when the only signal is a generic preference for an existing library. Do not use true solely because multiple libraries exist.",
    "Automatic search is reserved for tasks that are clearly multi-component or large enough that discovering an existing implementation can avoid substantial work. Do not use true merely because a library choice is uncertain in a single-component utility; the base model can inspect package registries itself.",
    "When explicitSearch=false and uncertainty=false, require a clearly large multi-component build before choosing use=true; otherwise prefer use=false.",
    "Set bounded=true only when the task has a concrete deliverable or acceptance boundary. Set bounded=false for unscoped platform-wide requests (for example 'build a workflow engine with web UI and pause/resume') whose implementation can expand indefinitely.",
    "Set standardLibraryCovers=true when the standard library, a database built-in, or an OS tool clearly covers the core of a single-component task; in that case prefer use=false even if a third-party library exists.",
    "If project dependencies are supplied, treat a clearly relevant declared dependency as evidence for use=false. Do not invent dependencies that are not listed.",
    "If installed packages are supplied, treat a clearly relevant installed library as evidence for use=false. Do not use true merely because a feature-heavy task could theoretically use other libraries.",
    "",
    "Examples:",
    examples,
    "",
    `Project dependencies already declared: ${deps.length ? deps.join(", ") : "(none detected)"}`,
    `Installed packages in project environment: ${installed.length ? installed.join(", ") : "(none detected)"}`,
    `Router features: ${routeSummary(route)}`,
    "",
    `Task:\n${String(task).slice(0, 6000)}`,
  ].join("\n");
}

export function parseJudgeOutput(raw) {
  const text = String(raw || "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    const queries = Array.isArray(value.queries)
      ? value.queries
          .filter((item) => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 4)
      : [];
    return {
      use: value.use === true || value.use === "true",
      bounded:
        value.bounded === true || value.bounded === "true"
          ? true
          : value.bounded === false || value.bounded === "false"
            ? false
            : undefined,
      standardLibraryCovers:
        value.standardLibraryCovers === true ||
        value.standardLibraryCovers === "true"
          ? true
          : value.standardLibraryCovers === false ||
              value.standardLibraryCovers === "false"
            ? false
            : undefined,
      queries,
      reason:
        typeof value.reason === "string"
          ? value.reason.trim().slice(0, 300)
          : "",
    };
  } catch {
    return null;
  }
}
