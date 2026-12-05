# 架构

## 业务架构

- **产品定位**：极致性能、框架无关、无内置渲染的流式 Markdown 引擎。
- **目标用户**：各类前端框架（React、Vue、Svelte、Solid、原生 DOM 等）的渲染层封装者，以及需要高性能流式 Markdown 解析的上层应用。
- **核心场景**：兼顾 AI/LLM 对话流式输出与通用实时文档解析。
- **核心域**：增量流式输入调度、Markdown 词法与语法解析、面向外部渲染层消费的结构化数据输出。

## 技术架构

- **运行与依赖边界**：单包纯 TypeScript 库；零运行时外部依赖、零平台 API 耦合，产出纯 ESM 与 `.d.ts`，通用于现代浏览器、Node 20+、Bun 与 Edge 运行时。
- **渲染解耦边界**：引擎严格不提供内置渲染实现，不触碰 DOM 或任何 UI 框架 API；只负责流式解析与结构化数据产出，由调用方自行对接渲染层。
- **输出数据模型**：流式块级/行内节点树；每个节点暴露稳定 `id`、单调 `version` 与 `closed` 状态，闭合后冻结，对外经 `MarkdownEngine.nodes` 与 `Renderer<T>` 消费。
- **分层**：对外由 `src/index.ts` 暴露基础引擎与公开类型；内部分为 `src/stream/`（流式调度、增量缓冲与闭合冻结）→ `src/parser/`（词法与块级/行内解析核心及扩展挂载点）→ `src/model/`（输出数据结构与公开类型）。
- **可选语法边界**：GFM、LaTeX 数学、原始 HTML 与自定义块级容器等扩展语法置于独立子入口（`smoth-mark/gfm`、`smoth-mark/math`、`smoth-mark/html`、`smoth-mark/container`），通过 `src/parser/extension.ts` 的 `ParserExtension` 在块首与行内扫描挂载；基础入口 `src/index.ts` 不静态引入具体扩展实现，调用方按需显式传入 `extensions: [gfm(), math(), html(), container()]` 启用。`smoth-mark/full`（`src/full.ts`）聚合基础入口与全部可选语法，供全功能消费与体积测量。
- **发布边界**：`package.json` 的 `exports` 暴露 `.`、`./full`、`./gfm`、`./math`、`./html`、`./container`，构建仅产出纯 ESM 与 `.d.ts`（多入口代码分割 + 压缩）；`scripts/size.mjs` 在构建后按依赖图统计基础与全功能产物 gzip，并断言基础产物不含可选语法实现。

### 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 语言 / runtime | TypeScript 7.x（ES2022+） | 零外部与平台依赖，纯 ESM；现代浏览器、Node 20+、Bun、Edge 通用 |
| 构建 / 包管理 | Bun + Vite+（`vite-plus` / `vp pack`） | 包管理采用 Bun；库构建基于内置 tsdown，输出 ESM 与 `.d.ts` |
| 测试 | Vite+（`vp test` / `vite-plus/test`） | 内置 Vitest，统一承载单元测试与性能基准（benchmark） |
| 代码质量 | Vite+（`vp check` / `vp lint` / `vp fmt`） | 一站式集成 Oxlint、Oxfmt 与类型检查，统一配置于 `vite.config.ts` |

## 未决

- 支持的 Markdown 方言范围与扩展机制（CommonMark / GFM / 插件边界，留待 `/settle` 收敛）
- CI 与 npm 发版流水线细节
