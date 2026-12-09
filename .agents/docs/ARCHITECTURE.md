# 架构

## 业务架构

- **产品定位**：极致性能、框架无关、无内置渲染的 Markdown 引擎，提供「流式追加」与「一次性全量」两种形态。
- **目标用户**：各类前端框架（React、Vue、Svelte、Solid、原生 DOM 等）的渲染层封装者，以及需要高性能 Markdown 解析的上层应用。
- **核心场景**：AI/LLM 对话流式输出、通用实时文档解析，以及编辑器/静态内容的一次性全量解析。
- **核心域**：追加式增量流式解析、一次性全量解析、面向外部渲染层消费的结构化数据输出与增量渲染支持。

## 技术架构

- **运行与依赖边界**：单包纯 TypeScript 库；零运行时外部依赖、零平台 API 耦合，产出纯 ESM 与 `.d.ts`，通用于现代浏览器、Node 20+、Bun 与 Edge 运行时。
- **双形态边界**：`createMarkdownEngine`（`src/engine.ts`）只处理 append-only 流式输入，维护节点稳定 `id` / 单调 `version` / `closed` 状态与闭合冻结；`parseMarkdown`（`src/parse.ts`）无状态地一次解析完整文档，全部节点 `closed=true`，不承担流式调度、节点对账与版本维护开销。
- **渲染解耦边界**：引擎不提供内置渲染实现，不触碰 DOM 或任何 UI 框架 API。`createMarkdownRenderer`（`src/render.ts`）提供共享的 `Renderer<T>` 分发、fallback 与按节点 `version` 缓存；流式引擎额外暴露 `changes` 与 `renderNode(node)`，供适配器只更新发生变化的活跃路径。
- **输出数据模型**：块级/行内节点树；流式节点暴露稳定 `id`、单调 `version` 与 `closed`，闭合后冻结；全量节点一次性产出且全部闭合。对外经 `MarkdownEngine.nodes`、`MarkdownEngine.changes`、`MarkdownRenderer.render` / `renderNode` 消费。
- **分层**：`src/index.ts` 是唯一公开入口，导出两种引擎、共享渲染器、全部可选语法工厂与公开类型；内部由 `src/engine.ts`（流式生命周期）与 `src/parse.ts`（全量解析）分别驱动 `src/stream/`（流式调度、活跃尾块、冻结与对账）和 `src/parser/`（块级/行内解析核心及扩展挂载点），共享 `src/render.ts`（渲染分发与缓存）与 `src/model/`（输出数据结构与公开类型）。
- **流式追加快路径**：`src/stream/stream.ts` 逐字符维护行状态（行尾空白、末字符、单元格计数、链接引用定义状态机等），快路径不读取不断增长的活跃尾段；尾段按分片存储，只在完整解析时拼接。围栏代码块逐行续接；数学块与 HTML 块在块值与当前行同步时原样追加（顶层数学块在新行开头补换行）；只含惰性字符（字母、数字、空白与白名单标点，减去行内扩展声明的触发字符）的分片直接扩展末尾文本节点，尾部词、实体候选与末尾反斜杠由增量状态跟踪；活跃叶子为段落且当前行可续接时，基于 `src/parser/node-source.ts` 记录的规范化源码续接行内解析，跳过整块扫描。`src/parser/reuse.ts` 与 `src/parser/inline.ts` 记录每个叶子的稳定前缀检查点（提示按源码前缀对齐，不按序号），跨写入只重解析最后一个检查点之后的后缀。完整解析时，列表/引用/容器/表格经 `src/parser/block-bounds.ts` 的续解析提示只重解析末尾窗口（最后 1–2 个子块），此前的子块复用旧对象。未命中或涉及链接定义、自动链接前缀、围栏起始行等边界时退回完整解析。流式引擎还跨 `write` 复用 `ParseContext`，避免重复构建扩展查找表。
- **可选语法边界**：GFM、LaTeX 数学、原始 HTML 与自定义块级容器等扩展语法实现位于 `src/gfm/`、`src/math/`、`src/html/`、`src/container/`，通过 `ParserExtension` 在块首与行内扫描挂载。全部扩展工厂直接从根入口导出；扩展模块保持顶层无副作用，配合 `package.json` 的 `"sideEffects": false` 由消费者 bundler tree-shaking 移除未使用语法。基础引擎不会自动启用任何扩展，调用方按需显式传入 `extensions: [gfm(), math(), html(), container()]`。
- **发布边界**：`package.json` 的 `exports` 仅暴露 `.`；构建只保留 `src/index.ts` 单一入口，产出纯 ESM 与 `.d.ts`（压缩）。`scripts/size.mjs` 在构建后用 Bun 生成消费者入口，分别打包「仅引擎」「引擎 + GFM」「全部扩展」并统计 gzip，断言基础消费者产物不含可选语法标记、产物按语法规模递增且各口径 gzip 不超体积预算（预算为性能基线提交 + 1 KB）。

### 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 语言 / runtime | TypeScript 7.x（ES2022+） | 零外部与平台依赖，纯 ESM；现代浏览器、Node 20+、Bun、Edge 通用 |
| 构建 / 包管理 | Bun + Vite+（`vite-plus` / `vp pack`） | 包管理采用 Bun；库构建基于内置 tsdown，单入口输出 ESM 与 `.d.ts` |
| 测试 | Vite+（`vp test` / `vite-plus/test`） | 内置 Vitest，统一承载单元测试与性能基准（benchmark） |
| 代码质量 | Vite+（`vp check` / `vp lint` / `vp fmt`） | 一站式集成 Oxlint、Oxfmt 与类型检查，统一配置于 `vite.config.ts` |

## 未决

- CI 与 npm 发版流水线细节
- 流式的行边界仍是「重解析活跃块 + 对账」：每条行边界至少一次完整解析，短块文档的每片开销受此约束；含真正行内语法的分片仍需从最后一个检查点重扫后缀，并克隆与对账前缀节点
