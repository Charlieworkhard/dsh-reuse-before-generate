const MAX_QUERY_CHARS = 160;

export function collapseWhitespace(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function truncate(value, maxChars) {
  const text = collapseWhitespace(value);
  if (!Number.isFinite(maxChars) || text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Strip conversational framing while preserving CJK text and technical terms.
 * Unicode letters are kept so Chinese and mixed-language prompts remain usable.
 */
export function cleanQuery(value) {
  let text = collapseWhitespace(value);

  const fillerPatterns = [
    // Conversational, subject-led prefixes. These are safe to remove because
    // the subject explicitly marks a request rather than a capability term.
    /^\s*(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:(?:i|we)\s+(?:want|need|would like)\s+to\s+|(?:i|we)(?:'m|'re| am| are)\s+(?:looking|trying)\s+to\s+|how\s+(?:do\s+i|to)\s+|help\s+me(?:\s+to)?\s+)(?:make|build|create|write|develop|implement)\b/gi,
    /^\s*(?:please\s+)?(?:(?:i|we)\s+(?:want|need|would like)|(?:i|we)(?:'m|'re| am| are)\s+looking\s+for)\s+(?=(?:a|an|the)\b)/gi,
    // A bare English verb is only framing when followed by an article. This
    // keeps capability terms such as "build system" and "create-react-app".
    /^\s*(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:make|build|create|write|develop|implement)\s+(?:me\s+)?(?=(?:a|an|the)\b)/gi,
    /\b(?:a|an)\s+(?:cli\s+)?(?:tool|app|application|library|service|module|component)s?\s+(?:that|which)\s+(?:(?:does|do|can|will)\s+)?/gi,
    /\b(?:a|an)\s+(?:cli\s+)?(?:tool|app|application|library|service|module|component)s?\s+(?:to|for)\s+/gi,
    // Chinese subject-led and help-me forms.
    /^\s*我(?:想要|需要|想|要)\s*(?:开发|实现|编写|写|做)?\s*(?:一个|个|一款|套)?/g,
    /^\s*(?:请|麻烦)?\s*帮我\s*(?:开发|实现|编写|写|做)\s*(?:一个|个|一款|套)?/g,
    // "开发一个..." needs a classifier, so "开发工具" is preserved.
    /^\s*(?:请|麻烦)?\s*(?:开发|实现|编写|写|做)\s*(?:一个|个|一款|套)/g,
    /^\s*需要\s*(?:一个|个|一款|套)/g,
    /^\s*(?:一个|个|一款|套)?用于/g,
  ];

  for (const pattern of fillerPatterns) {
    text = text.replace(pattern, " ");
  }

  text = text.replace(/^\s*(?:a|an|the)\s+/i, "");

  text = text
    .replace(/[^\p{L}\p{N}\s+#._/-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_QUERY_CHARS);

  return text;
}

export function toQueryList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string") return [value];
  return [];
}

export function keywordText(keywords) {
  const values = toQueryList(keywords).slice(0, 8);
  return values.map(cleanQuery).filter(Boolean).join(" ").slice(0, MAX_QUERY_CHARS).trim();
}

export function buildQueries(args = {}) {
  const explicit = toQueryList(args.queries)
    .map(cleanQuery)
    .filter(Boolean);

  const queryList = [];

  if (explicit.length > 0) {
    queryList.push(...explicit);
  } else {
    const cleaned = [
      cleanQuery(args.query),
      cleanQuery(args.description),
    ].filter(Boolean);
    const keywords = keywordText(args.keywords);

    for (const item of cleaned) queryList.push(item);
    if (keywords) queryList.push(keywords);
    if (cleaned[0] && keywords) queryList.push(`${cleaned[0]} ${keywords}`);
  }

  const seen = new Set();
  const deduped = [];
  for (const item of queryList) {
    const limited = item.slice(0, MAX_QUERY_CHARS).trim();
    const key = limited.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(limited);
    if (deduped.length >= 4) break;
  }

  return deduped;
}

export function normalizePackageName(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[_.]+/g, "-");
}

export function formatNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "";
  return new Intl.NumberFormat("en-US").format(Math.round(number));
}

export function shortDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 10);
}

export function errorMessage(error) {
  if (!error) return "unknown error";
  if (typeof error === "string") return error;
  return error.message || String(error);
}

export function clampInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function markdownUrl(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString().replace(/\(/g, "%28").replace(/\)/g, "%29");
  } catch {
    return null;
  }
}

export function escapeMarkdown(value) {
  return collapseWhitespace(value).replace(/[\\`*_{}\[\]<>#|]/g, "\\$&");
}

export function escapeLinkLabel(value) {
  return collapseWhitespace(value).replace(/[\\\[\]]/g, "\\$&");
}

export function inlineCode(value) {
  const text = collapseWhitespace(value).replace(/`/g, "'");
  return text ? `\`${text}\`` : "";
}
