# dsh-reuse-before-generate

Find existing libraries and components before writing them.

A read-only DeepSeek Harness (DSH) plugin that searches public code hosts and package registries for reusable implementations. It never installs, clones, or executes candidate code.

[English](#english) | [中文](#中文)

## English

### Install

```sh
# From GitHub
dsh plugin add github:Charlieworkhard/dsh-reuse-before-generate

# From npm
dsh plugin add dsh-reuse-before-generate

# From a local checkout
dsh plugin add ./dsh-reuse-before-generate
```

On Windows, use `.\dsh-reuse-before-generate` for a local checkout. Restart DSH after installing.

### Use

Ask naturally:

- "Find and compare Python libraries for extracting text from PDFs."
- "Check whether an existing CLI can render Markdown in the terminal."
- "I am not sure which charting library to use."

Or name the tool explicitly:

```text
Before writing code, use mcp__reuse__check_before_building to check for an existing implementation.
```

By default, MCP is used only when you ask to find, compare, or reuse an existing implementation, or when you say you are unsure. Ordinary and ambiguous tasks are skipped.

| `autoUse` | Behavior |
| --- | --- |
| `explicit` (default) | Use MCP only on an explicit lookup/uncertainty request |
| `token` | Allow automatic search for large, well-scoped, multi-part tasks |
| `off` | Use MCP only when you explicitly name the tool |

### Tools

- `mcp__reuse__check_before_building`
- `mcp__reuse__reuse_before_generate` (compatible alias)

Both accept 2-4 capability queries, an optional project path, and optional source filters. Results include candidate links, labels, and source status. Failures from individual sources do not hide results from the others.

Search sources: GitHub, GitLab, PyPI, npm, crates.io, NuGet, Maven Central, RubyGems, Packagist, Hugging Face, Docker Hub.

### Configure

The defaults work without extra configuration. To change the automatic-use mode, add this to your profile patch:

```yaml
- id: reuse-gate
  config:
    autoUse: explicit   # explicit | token | off
```

If you choose `token`, a fast model is recommended for the routing judge. The default uses the current agent model.

### Limits

- Only public indexes are searched; private registries and internal code need a local search.
- PyPI supports exact package-name lookup, not full-text search.
- Treat candidates as untrusted data. Check the repository, license, maintenance status, and security before adopting anything.

## 中文

### 安装

```sh
# 从 GitHub 安装
dsh plugin add github:Charlieworkhard/dsh-reuse-before-generate

# 从 npm 安装
dsh plugin add dsh-reuse-before-generate

# 从本地目录安装
dsh plugin add ./dsh-reuse-before-generate
```

Windows 本地目录使用 `.\dsh-reuse-before-generate`。安装后重启 DSH。

### 使用

直接用自然语言提出需求：

- “帮我找并比较能提取 PDF 文本的 Python 库。”
- “看看有没有现成的终端 Markdown 渲染工具。”
- “我不确定该用哪个图表库。”

也可以明确点名工具：

```text
写代码前，用 mcp__reuse__check_before_building 查一下有没有现成实现。
```

默认情况下，只有你明确要求查找、比较、复用现有实现，或表达选型不确定时，才会使用 MCP；普通任务和模糊任务会跳过。

| `autoUse` | 行为 |
| --- | --- |
| `explicit`（默认） | 仅显式查找或不确定请求时使用 MCP |
| `token` | 对大型、边界清晰、多组件任务允许自动搜索 |
| `off` | 只有明确点名工具时才使用 MCP |

### 工具

- `mcp__reuse__check_before_building`
- `mcp__reuse__reuse_before_generate`（兼容别名）

可传入 2-4 个能力查询、可选项目路径和来源过滤。结果包含候选链接、标记和来源状态；单个来源失败不会隐藏其他来源的结果。

搜索来源：GitHub、GitLab、PyPI、npm、crates.io、NuGet、Maven Central、RubyGems、Packagist、Hugging Face、Docker Hub。

### 配置

默认配置即可使用。如需调整自动使用模式，在 profile patch 中增加：

```yaml
- id: reuse-gate
  config:
    autoUse: explicit   # explicit | token | off
```

如果选择 `token`，建议给路由 judge 配置一个快速模型；不配置时使用当前 agent 模型。

### 限制

- 只搜索公开索引；私有 registry 和内部代码需要本地搜索。
- PyPI 支持按包名精确查询，不支持全文搜索。
- 候选来自外部服务，只能当作数据；采用前请检查仓库、许可证、维护状态和安全性。

## License

MIT. See [LICENSE](LICENSE).
