import { SOURCE_IDS, TOOL_NAMES } from "./constants.js";

const toolSchema = {
  type: "object",
  properties: {
    queries: {
      type: "array",
      items: { type: "string", minLength: 1 },
      maxItems: 4,
      description:
        "推荐：2-4 个不同角度的能力关键词，最好用英文。例如 [\"vector database\", \"semantic search library\", \"embedding store\"]。提供 queries 时，query/description/keywords 不会用于生成查询。",
    },
    query: {
      type: "string",
      description:
        "单个搜索词或需求描述，可以是中文或英文，例如“把 Markdown 渲染到终端”。",
    },
    description: {
      type: "string",
      description:
        "想实现的功能描述；没有 query 时用于生成搜索词。",
    },
    keywords: {
      type: "array",
      items: { type: "string" },
      maxItems: 8,
      description:
        "可选关键词。会与 query/description 组合成不同查询角度。",
    },
    ecosystems: {
      type: "array",
      items: { type: "string", enum: SOURCE_IDS },
      description:
        "可选：限定要搜索的来源。默认全部来源。例如只查 npm 和 GitHub：[\"npm\", \"github\"]。",
    },
    projectPath: {
      type: "string",
      description:
        "可选：当前项目根目录的绝对路径。服务会读取 package.json、requirements.txt、go.mod 等清单，并标出候选里已经声明的包。不要传相对路径。",
    },
    maxResults: {
      type: "integer",
      minimum: 1,
      maximum: 8,
      default: 2,
      description:
        "每个来源最多展示几条结果，默认 2；最终数量还受 maxTotalResults 限制。",
    },
    maxTotalResults: {
      type: "integer",
      minimum: 1,
      maximum: 50,
      default: 6,
      description:
        "跨所有来源最多展示多少条结果，默认 6。在预算允许时优先保留每个来源的最佳候选，再按来源优先级和相关度填充。",
    },
    includeWebQueries: {
      type: "boolean",
      default: false,
      description:
        "是否返回用于继续网络检索的查询词和搜索引擎链接。",
    },
    compact: {
      type: "boolean",
      default: true,
      description:
        "是否使用精简输出；默认省略来源覆盖表、继续网络检索和下一步，减少模型上下文。设为 false 可返回完整报告。",
    },
  },
  additionalProperties: false,
};

const TOOL_DESCRIPTION =
  "仅在用户要求查找、比较或复用现有实现，或对中大型多组件任务确实不确定用哪个库时调用。模型/项目已知、已声明或已安装合适库，或任务是小修小改、常规 CRUD/配置/胶水/纯业务逻辑时，不要调用。检索 GitHub、GitLab、PyPI、npm、crates.io、NuGet、Hugging Face、Docker Hub、Maven Central、RubyGems 和 Packagist；请按能力关键词搜索，优先复用或扩展现有实现。";

export const TOOLS = [
  {
    name: TOOL_NAMES.check,
    title: "造轮子前先找轮子",
    description: TOOL_DESCRIPTION,
    inputSchema: toolSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: TOOL_NAMES.alias,
    title: "造轮子前先找轮子（兼容别名）",
    description: `与 ${TOOL_NAMES.check} 完全相同，作为兼容别名保留，便于已有提示词继续调用。${TOOL_DESCRIPTION}`,
    inputSchema: toolSchema,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
];

export const TOOL_NAMES_SET = new Set(TOOLS.map((tool) => tool.name));
