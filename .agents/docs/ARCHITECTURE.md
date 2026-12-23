# 架构

## 业务架构

- **产品定位**：极致性能、框架无关、无内置渲染的 Markdown 引擎，提供「流式追加」与「一次性全量」两种形态。
- **目标用户**：各类前端框架（React、Vue、Svelte、Solid、原生 DOM 等）的渲染层封装者，以及需要高性能 Markdown 解析的上层应用。
- **核心场景**：AI/LLM 对话流式输出、通用实时文档解析，以及编辑器/静态内容的一次性全量解析。
- **核心域**：追加式增量流式解析、一次性全量解析、面向外部渲染层消费的结构化数据输出与增量渲染支持。

## 技术架构

- **运行与依赖边界**：单包纯 TypeScript 库；零运行时外部依赖、零平台 API 耦合，产出纯 ESM 与 `.d.ts`，通用于现代浏览器、Node 20+、Bun 与 Edge 运行时。
- **双层流式与全量边界**：`createMarkdownStream`（`src/event-stream/`）是底层零分配单遍乐观 push 事件流，与 AST 引擎完全隔离，专供原生 Web 直出与极限流式场景；可选 `block(phase, token, offset)` 钩子仅在顶层块开闭时通知原始输入偏移，供零 AST 块级虚拟化与切片重放；`createMarkdownEngine`（`src/engine.ts`）专注流式节点树解析，维护节点稳定 `id` / 单调 `version` / `closed` 状态、闭合冻结、结构化 `patches` 与流 `revision`，不耦合渲染器；`parseMarkdown`（`src/parse.ts`）无状态地一次解析完整文档，全部节点 `closed=true`，不承担流式调度、节点对账与版本维护开销。
- **渲染分发与缓存** `createMarkdownRenderer`（`src/render.ts`）调用外部提供的单值 `Renderer<T>` 或 `fallback`，缺失容器渲染函数时按 `combine` 或字符串自动拼接透传子结果，默认按节点对象与 `version`（`WeakMap`）缓存单值结果。`render(nodes)` 逐节点命中版本缓存，兼容全量静态数组与原地更新的 `engine.nodes`；`renderNode(node)` 与 `renderToString(nodes)` 提供单节点/零数组字符串出口。适配器也可结合结构化 `patches`（`StreamPatch`）和 `renderNode(node)` 增量更新视图。
- **输出数据模型**：块级/行内节点树（`ListItemNode` / `TableRowNode` / `TableCellNode` 仅归入 `MarkdownNode`，不混入顶层 `BlockNode`）；流式节点暴露稳定 `id`、单调 `version` 与 `closed`，闭合后冻结；全量节点一次性产出且全部闭合。对外经 `MarkdownEngine.nodes`、`MarkdownEngine.patches`、`MarkdownEngine.revision`、`MarkdownRenderer.render` / `renderNode` / `renderToString` 消费。
- **分层**：`src/index.ts` 是唯一公开入口，导出底层事件流（`createMarkdownStream`/`StreamToken`/`StreamAttr`）、平台无关合批调度器（`createStreamCoalescer`）、两种节点树引擎、共享渲染器、全部可选语法工厂与精简公开类型（`ParserExtension` 为不透明句柄，隐藏内部解析器状态与内部碎片类型）。内部 `src/event-stream/` 独立实现零分配事件流且不被 AST 引擎引用，`src/coalescer/` 独立实现平台无关流式合批且不依赖引擎/事件流/解析器，`src/engine.ts`（流式节点树生命周期，与 `src/render.ts` 解耦）与 `src/parse.ts`（全量解析）分别驱动 `src/stream/`（流式调度、活跃尾块、冻结与对账）和 `src/parser/`（块级/行内解析核心及扩展挂载点），共享 `src/render.ts`（渲染分发与缓存）与 `src/model/`（输出数据结构与公开类型）。
- **流式追加** `src/stream/stream.ts` 分片保存活跃尾段，增量维护行尾空白、末字符、表格列数与链接定义状态，跨 `write` 复用 `ParseContext`，并按发生顺序产出 `StreamPatch`（文本追加/替换、顶层块增删替换更新与闭合；`trackPatches: false` 可关闭记录且不分配指令对象）。无正则单遍码点判定放行安全 ASCII 标点与非 ASCII 文本/标点（如中文标点及中英混排，若行内扩展声明非 ASCII 触发字符则自动收紧），并放行不可能演化为块标记的段落末行及 `optimistic` 下的标题与顶层表格单元格惰性追加。`parseTail` 在前驱块已闭合且末块已跨过首行换行时立即将活跃窗口收敛为 1 块。顶层围栏代码块能逐行判定内容（含缩进空白续行）时可直接续接含换行的分片；对于无换行分片，顶层 `$$` 数学块仅遇 `$` 退回重解析，HTML 块可在块值与当前行同步时原样追加。
- **行内解析** 默认策略 `inlineUnclosed: 'literal'` 按字面保留未闭合语法。安全的纯文本分片可直接追加到末尾文本节点。段落、标题与顶层表格单元格可续接时，解析器使用 `src/parser/node-source.ts` 记录的规范化源码，按源码前缀匹配 `src/parser/reuse.ts` 和 `src/parser/inline.ts` 维护的检查点，零克隆共享稳定前缀节点并在修改边界写时复制，从最后一个可用检查点重算后缀；open 提示在终态闭合时走冷路径深克隆切换 `closed`。`optimistic` 在缓冲区末尾尝试补全行内语法，同样启用行内检查点复用；仅在 `inertAppendSafe` 为真（无未闭合构造、残留定界符或末尾扩展）时放行段落纯文本直接追加，否则退回检查点续接。
- **尾段重解析** 快路径未命中时，`parseTail(false)` 解析活跃尾段并对账。若尾段只有一个列表、引用、容器或表格，且块内未登记链接定义，`prepareResume` 可利用 `src/parser/block-bounds.ts` 记录的边界复用已闭合的子块。窗口从末尾 1–2 个子块起步，向前扩至闭合边界。`end()` 调用 `parseTail(true)` 解析整个活跃尾段并闭合节点。
- **可选语法** `src/gfm/`、`src/math/`、`src/html/`、`src/container/` 分别实现 GFM（支持 `gfm(options)` 子特性开关）、LaTeX 数学、原始 HTML 和自定义块级容器。内部 `InternalParserExtension` 提供块级、行内和任务列表三个挂载点，对外暴露不透明 `ParserExtension` 句柄。调用方从根入口导入工厂，通过 `extensions: [gfm(), math(), html(), container()]` 按需启用。扩展模块保持顶层无副作用，配合 `package.json` 的 `"sideEffects": false` 供打包器移除未使用的扩展。
- **发布边界** `package.json` 仅导出 `.`，对应未预压缩的纯 ESM `dist/index.js` 与 `dist/index.d.ts`（由应用侧打包器统一压缩，保障最佳 tree-shaking 与堆栈可读性）。`bun run size` 先构建库，再由 `scripts/size.mjs` 用 Bun 打包全量解析、仅渲染器、仅流式引擎、引擎加 GFM、全部扩展、仅事件流、仅合批器七个消费者入口，验证可选语法、渲染器、事件流与合批器的隔离、体积递增关系与宽松防爆上限。

### 技术栈

| 层 | 选型 | 备注 |
| --- | --- | --- |
| 语言 / runtime | TypeScript 7.x（ES2022+） | 零外部与平台依赖，纯 ESM；现代浏览器、Node 20+、Bun、Edge 通用 |
| 构建 / 包管理 | Bun + Vite+（`vite-plus` / `vp pack`） | 包管理采用 Bun；库构建基于内置 tsdown，单入口输出未预压缩 ESM 与 `.d.ts` |
| 单元测试 | Vite+（`vp test` / `vite-plus/test`） | Vitest 收集 `tests/**/*.test.ts` |
| 性能基准 | Bun | `bun run bench` 通过 `benchmarks/index.ts` 与 `benchmarks/runner.ts` 按单库独立子进程顺序执行（任务间冷却，独占 CPU 与堆），覆盖全量 vs `commonmark`、流式 vs `streaming-markdown`、vs `markstream-vue` 解析内核 `stream-markdown-parser`（全量、16 字符/不定长/120 等分流式与单片写入延迟）、长活跃块线性度、冻结复杂度与渲染缓存，并输出对齐汇总表。版本回归对照单独使用 `benchmarks/compare.ts` |
| 代码质量 | Vite+（`vp check` / `vp lint` / `vp fmt`） | 一站式集成 Oxlint、Oxfmt 与类型检查，统一配置于 `vite.config.ts` |

## 未决

- CI 与 npm 发版流水线细节
- 普通段落写入含换行的分片时，每次 `write` 触发一次尾段重解析与对账。短块密集时这部分开销仍影响吞吐量。
