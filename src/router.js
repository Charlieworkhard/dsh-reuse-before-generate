import { collapseWhitespace } from "./util.js";

const EXPLICIT_SEARCH_PATTERNS = [
  /\b(?:find|look for|search for|discover|recommend|suggest|compare|evaluate|choose between)\b[^.!?\n]{0,160}\b(?:library|libraries|package|packages|tool|tools|framework|frameworks|sdk|sdks|project|projects|repo|repos|repository|repositories|implementation|implementations|approach|approaches|alternative|alternatives)\b/i,
  /\b(?:is there|are there|does there exist)\b[^.!?\n]{0,100}\b(?:library|libraries|package|packages|tool|tools|framework|frameworks|implementation|implementations)\b/i,
  /\b(?:which|what)\b[^.!?\n]{0,80}\b(?:library|libraries|package|packages|tool|tools|framework|frameworks)\b[^.!?\n]{0,80}\b(?:use|choose|best|recommend|fits?|should)\b/i,
  /\b(?:should (?:i|we))\b[^.!?\n]{0,80}\b(?:use|build|reuse|adopt|choose)\b/i,
  /\b(?:alternatives?|options)\b[^.!?\n]{0,80}\b(?:to|for)\b/i,
  /\bmcp__reuse__/i,
  /\breuse\s+(?:mcp|search|tool)\b/i,
  /(?:有没有|有哪些|查找|寻找|对比|比较|推荐|替代方案|现成实现|现成.{0,12}(?:库|工具|框架|方案)|找轮子)/,
  /(?:查|搜|找).{0,30}(?:现成|轮子|开源库|现有库|可复用)/,
];

const NEGATIVE_TASK_PATTERNS = [
  /\b(?:fix|repair|debug|refactor|rename|typo|add (?:a )?test|write (?:a )?test|unit test|crud|configure|configuration|glue|boilerplate|small change|upgrade|bump|migrate)\b/i,
  /\b(?:format|lint)\s+(?:the\s+)?(?:code|repository|repo|project|files?)\b/i,
  /\btable\s+(?:renderer|formatter|printer)\b/i,
  /(?:修复|修bug|调试|重构|重命名|格式化|加测试|单元测试|配置|胶水|小改|升级|文档|说明)/,
];

const FORBID_SEARCH_PATTERNS = [
  /\b(?:do not|don't|never)\s+(?:search|look for|find|browse)\b/i,
  /\b(?:no|without)\s+(?:external|third[- ]party|new)\s+(?:dependencies|libraries|packages)\b/i,
  /(?:不要|不用|无需|别)\s*(?:搜索|查找|找)/,
  /(?:不使用|不要使用|不引入|无需使用)\s*(?:外部|第三方|任何)?\s*(?:库|依赖)/,
];

const UNCERTAINTY_PATTERNS = [
  /\b(?:which|what)\s+(?:library|libraries|package|packages|tool|tools|framework|sdk|approach|option|options|implementation)\b/i,
  /\b(?:not sure|uncertain|unsure|pros and cons|should (?:i|we) (?:use|build|choose|reuse|adopt)|alternatives? to|options? for)\b/i,
  /(?:哪个库|哪种库|什么库|用什么库|应该用|不确定|备选|替代方案|对比|比较|推荐)/,
];

const DOMAIN_PATTERNS = [
  /\b(?:parser|renderer|rendering|scheduler|validator|validation|protocol|adapter|compiler|converter|serializer|cli|framework|engine|plugin|integration|migration|sdk|sdk(?:s)|markdown|csv|cron|http|queue|search|terminal|tui|pdf|docx|middleware|redis|auth|authentication|oidc|saml|passkey|passkeys|sso|workflow|dashboard|feature[- ]flag|feature[- ]flags)\b/i,
  /(?:解析|渲染|调度|校验|协议|适配|编译|转换|序列化|插件|集成)/,
];

function matches(patterns, text) {
  return patterns.some((pattern) => pattern.test(text));
}

/**
 * Deterministic first-pass router. It is intentionally conservative: routine
 * tasks and tasks where the model already knows a library are skipped, while
 * an explicit request to look for alternatives always wins.
 */
export function routeTask(value) {
  const raw = collapseWhitespace(value);
  const text = raw.toLowerCase();
  const forbidsSearch = matches(FORBID_SEARCH_PATTERNS, raw);
  const explicitSearch =
    !forbidsSearch && matches(EXPLICIT_SEARCH_PATTERNS, raw);
  const negativeTask =
    matches(NEGATIVE_TASK_PATTERNS, raw) || forbidsSearch;
  const uncertainty = matches(UNCERTAINTY_PATTERNS, raw);
  const domain = matches(DOMAIN_PATTERNS, raw);
  const smallTask =
    /^(?:implement|build|create|write|add|make)\s+(?:a\s+)?(?:tiny|small|minimal|simple|basic)\b/i.test(
      raw,
    );
  const separators = (raw.match(/[;\n]/g) || []).length;
  const commas = (raw.match(/,/g) || []).length;
  const complex =
    raw.length >= 260 ||
    separators >= 3 ||
    (raw.length >= 140 && commas >= 4);

  let score = 0;
  if (explicitSearch) score += 6;
  if (uncertainty) score += 2;
  if (domain) score += 1;
  if (complex) score += 1;
  if (negativeTask) score -= 6;

  const use =
    !forbidsSearch &&
    (explicitSearch || (!negativeTask && uncertainty && (domain || complex)));
  const ambiguous =
    !use &&
    !forbidsSearch &&
    !negativeTask &&
    !explicitSearch &&
    (complex || (domain && !smallTask));

  return {
    action: use ? "use" : ambiguous ? "ambiguous" : "skip",
    score,
    features: {
      explicitSearch,
      forbidsSearch,
      negativeTask,
      uncertainty,
      domain,
      smallTask,
      complex,
    },
  };
}
