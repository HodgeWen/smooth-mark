# 代码地图

## 树

```text
smooth-mark/
├── src/              # 核心 Markdown 引擎源码
│   ├── index.ts      # 唯一公开入口：底层事件流、两种节点树形态、共享渲染、全部扩展工厂与精简公开类型
│   ├── event-stream/ # 独立底层零分配单遍乐观 push 事件流
│   ├── coalescer/    # 平台无关流式合批调度器：窗口合批、自适应速率、安全切片与 pause/resume/end
│   ├── engine.ts     # 流式引擎生命周期、patches 与 revision（与渲染器解耦）
│   ├── parse.ts      # 全量解析 parseMarkdown
│   ├── render.ts     # 共享渲染器：单值分发、fallback、combine、按节点版本缓存与 renderToString
│   ├── stream/       # 追加式流式调度、追加快路径、活跃尾块续解析与右脊柱冻结
│   ├── parser/       # 行扫描、块级/容器与行内解析核心及扩展挂载点
│   ├── gfm/          # 可选 GFM 扩展：表格/任务列表/删除线/自动链接
│   ├── math/         # 可选 LaTeX 数学：行内 $...$ 与块级 $$...$$
│   ├── html/         # 可选原始 HTML：块级与行内原样透传
│   ├── container/    # 可选自定义块级容器：可配置定界符/名称/参数与嵌套
│   └── model/        # 输出数据结构与公开类型定义
├── demo/             # 浏览器示例、节点画廊与性能基准页
├── scripts/          # 构建后验证 tree-shaking 与消费者、发布产物的 gzip 预算
├── tests/            # 单元测试与边界/一致性用例
├── benchmarks/       # 单库独立子进程顺序隔离性能基准（全量、流式、markstream 对比、长活跃块、冻结/渲染缓存）与基线对照脚本
└── vite.config.ts    # Vite+ 统一工具链配置：pack / test / lint / fmt
```

## 模块

| 模块 | 路径 | 职责 | 主要入口 |
| --- | --- | --- | --- |
| public-api | `src/index.ts` | 唯一公开入口：导出 `createMarkdownStream`、`StreamToken`、`StreamAttr`、`createStreamCoalescer`、`createMarkdownEngine`、`parseMarkdown`、`createMarkdownRenderer`、GFM/数学/HTML/容器工厂与精简公开类型 | `src/index.ts` |
| event-stream | `src/event-stream/` | 独立零分配单遍乐观 push 事件流，与 AST 引擎完全隔离，服务原生 Web 直出与极限流式场景；可选 `block` 顶层块开闭偏移钩子（分片无关、支持块切片重放） | `src/event-stream/index.ts`、`src/event-stream/types.ts` |
| coalescer | `src/coalescer/` | 平台无关流式合批调度器，与引擎/事件流/解析器完全隔离：`adaptive`/`fixed`/`manual` 模式、EWMA 速率升降档、按字符预算换行与 UTF-16 代理对安全切片、自动预算续排、`pause`/`resume`/`end`/`reset`/`configure` 与实时统计 | `src/coalescer/index.ts`、`src/coalescer/types.ts` |
| engine | `src/engine.ts` | 将 `write` / `end` / `reset` 交给 stream，暴露 `nodes`、`patches` 与 `revision`，与渲染器及测试统计完全解耦 | `src/engine.ts` |
| parse | `src/parse.ts` | 一次性全量解析；全部节点 `closed=true`，不维护流式调度、版本与节点对账状态 | `src/parse.ts` |
| render | `src/render.ts` | 按节点类型分发单值产物，缺失时走 `fallback`、`combine`/字符串自动拼接或文本兜底。按节点对象与 `version`（`WeakMap`）缓存单节点结果，天然兼容全量数组与原地更新的 `engine.nodes`；`renderToString` 直连拼接字符串 | `src/render.ts` |
| stream | `src/stream/` | 追加式流式调度：行状态增量跟踪、围栏代码逐行续接（含缩进空白续行）、数学/HTML 块原样追加（顶层 `$$` 仅遇 `$` 回退）、无正则非 ASCII 惰性分片追加、标题与顶层表格单元格 `optimistic` 快路径、活跃窗口收敛、段落行内直接续接、活跃尾块重解析与长容器块续解析提示、跨写入 `ParseContext` 复用、闭合右脊柱冻结、修订号、节点稳定 id/version/closed、`StreamPatch` 增量产出与对账（`trackPatches` 开关） | `src/stream/stream.ts` |
| parser | `src/parser/` | 单遍行扫描、块级与容器解析、惰性续行、松紧判定、链接引用定义、行内解析（强调/代码/链接/实体等）；提供扩展挂载点、行内触发字符/候选字符单遍扫描（`candidateTriggers`/`checkCandidate`/`checkAhead`/`matchTriggers`）、块首字符分派、叶子源码记录、子块边界记录（供流式续解析）、稳定前缀检查点与 `streamState` 流式记账开关 | `src/parser/index.ts` |
| gfm | `src/gfm/` | 可选 GFM 扩展：支持 `gfm(options)` 按需开关表格、任务列表、删除线与自动链接；声明块级触发字符与行内候选字符确认 | `src/gfm/index.ts` |
| math | `src/math/` | 可选 LaTeX 数学：块级 `$$` 与行内 `$...$` / 同行 `$$...$$`；声明 `$` 触发字符 | `src/math/index.ts` |
| html | `src/html/` | 可选原始 HTML：CommonMark 块类型 1-6 与行内标签/注释/声明/CDATA 原样透传；声明 `<` 触发字符 | `src/html/index.ts` |
| container | `src/container/` | 可选自定义块级容器：可配置定界符、名称校验与参数提取、嵌套与未闭合延续 | `src/container/index.ts` |
| model | `src/model/` | 节点类型、不透明 `ParserExtension` 句柄、`StreamPatch`、`ParseOptions` / `RenderOptions`（含 `combine`） / `EngineOptions`（含 `trackPatches`）、`MarkdownEngine`、`MarkdownRenderer`、单值渲染器契约等共享类型 | `src/model/index.ts` |
| tests | `tests/` | 单元测试、GFM/数学/原始 HTML/自定义容器 fixtures、流式分片一致性（含随机文档中间态不变量）、追加快路径与中间态回归、块级续解析与窗口复杂度、闭合节点冻结、行内未闭合双模式、渲染分发/缓存、消费者入口导出测试 | `tests/` |
| size-script | `scripts/size.mjs` | `bun run size` 验证可选语法、`event-stream` 与 `coalescer` 的 tree-shaking 隔离、节点树消费者产物的体积递增关系和防爆上限，详见[发布边界](ARCHITECTURE.md#技术架构) | `scripts/size.mjs` |
| benchmarks | `benchmarks/` | 单库独立子进程顺序隔离基准（任务间冷却，独占 CPU 与堆）：全量（`smooth-mark` 全扩展 vs `commonmark`，纯核心 + HTML 端到端）、流式（`createMarkdownStream` vs `streaming-markdown`，4/8/16 分片纯事件流 + HTML 端到端 + 长活跃块线性度，附 `createMarkdownEngine` 参考）、vs `markstream-vue` 解析内核 `stream-markdown-parser`（全量解析、16 字符/不定长/120 等分流式追加与单片写入延迟）、`commonmark` 逐片重解析、冻结复杂度与渲染缓存，支持 `--only`/`--sizes`/`--cooldown` 筛选；以及 `compare.ts` 基线对照 | `benchmarks/index.ts`、`benchmarks/runner.ts`、`benchmarks/html-render.ts`、`benchmarks/compare.ts`、`benchmarks/baseline.ts`、`benchmarks/summarize.ts` |
| demo | `demo/` | `renderer.js` 提供返回单值字符串的轻量化无正则转义语义 HTML 渲染；`chat-renderer.js` 封装面向 `createMarkdownEngine` 的 `patches` 回放局部更新（`Text.appendData`/`replaceData`、容器子块 `id` 复用）、闭合块 `content-visibility: auto`、DocumentFragment 连续批提交、ResizeObserver 高度自愈、智能贴底、方向感知 overscan 与块级虚拟化；`stream-virtualizer.js` 基于 `createMarkdownStream` 顶层 `block` 偏移钩子与 `createStreamCoalescer` 实现零 AST 块级虚拟化（离屏 DocumentFragment 挂载、`rawSource.slice` 单块重放）并同步支持高亮/贴底/方向 overscan/高度自愈；`parser-worker.js` 与 `worker-client.js` 提供 Worker 异步解析、轻量补丁序列化（文本增量优先、复杂块附带预渲染 HTML 兜底）与主线程零解析 rAF 批回放虚拟化；`highlight-worker.js` 与 `css-highlighter.js` 提供零 `<span>` 的 CSS Custom Highlight 代码高亮（词法 Worker、Range 生命周期、版本校验与降级）；`virtual-core.js` 收敛共享高度估算/滚动/贴底/批提交/ResizeObserver/帧统计工具；`main.js` 由 `patches` 驱动编辑与流式演示，`nodes.js` 展示节点，`bench.html` 以双 Tab 隔离实景流式与纯性能基准：`live-arena.js` 配合 `ai-corpus.js` 在单一舞台按顺序逐库独占运行实景 AI 流（跑完销毁并冷却 400 ms，实时更新排行榜与可点击回放），`bench.js` 通过每次新建并销毁的独立 `bench-worker.js` 与顺序离屏 DOM 运行纯性能基准（含 `commonmark`、`streaming-markdown` 与 `markstream-vue` 解析内核对比） | `demo/index.html`、`demo/nodes.html`、`demo/bench.html` |

## 依赖

```mermaid
graph TD
  public-api --> event-stream
  public-api --> coalescer
  public-api --> engine
  public-api --> parse
  public-api --> render
  public-api --> gfm
  public-api --> math
  public-api --> html
  public-api --> container
  public-api -. 类型 .-> model
  engine --> stream
  engine --> model
  parse --> parser
  parse --> model
  stream --> parser
  stream --> model
  render --> model
  parser --> model
  gfm --> parser
  gfm --> model
  math --> parser
  math --> model
  html --> parser
  html --> model
  container --> parser
  container --> model
  tests --> public-api
  tests --> parser
  tests --> stream
  tests -. 类型 .-> model
  tests --> gfm
  tests --> math
  tests --> html
  tests --> container
  benchmarks --> public-api
  benchmarks --> stream
  demo --> public-api
  demo --> stream
  demo -->|documents.ts、timing.ts、html-render.ts| benchmarks
  size-script -->|dist/index.js| public-api
```

## 关键路径

- 流式追加从 `createMarkdownEngine(options)` 进入。`write(chunk)` 在 `src/stream/stream.ts` 中更新行状态，先尝试围栏代码块续接，再对无换行分片尝试数学或 HTML 块原样追加、纯文本追加和段落行内续接。`inlineUnclosed` 的两种策略及适用路径见[技术架构](ARCHITECTURE.md#技术架构)。
- 快路径未命中时，`parseTail` 经 `src/parser/block.ts` 重解析活跃尾段。列表、引用、容器和表格满足条件时可复用已闭合的子块前缀。`src/stream/provisional.ts` 处理暂定闭合状态，`src/stream/reconcile.ts` 复用节点、更新 `version` 并采集内容/直接子项变化供 `StreamPatch` 生成。`end()` 解析剩余尾段并闭合节点。
- 全量解析由 `src/parse.ts` 的 `parseMarkdown(source, options)` 调用 `parseBlocks`，返回全部闭合的 `readonly BlockNode[]`。编辑器替换全文时重新调用 `parseMarkdown` 并重建渲染树。
- 流式合批由 `createStreamCoalescer(options)` 进入，`push(chunk)` 仅入队与按 `now()` 更新 EWMA 速率，由 `fixed`/`adaptive` 定时器或 `manual` 主动 `flush()`/`end()` 触发 `onFlush(chunk, reason)`；超出 `maxCharsPerFlush` 时按换行或 UTF-16 代理对边界安全切片并自动续排剩余预算帧。
- 浏览器增量渲染见 `demo/main.js`。`collectPatches()` 从 `engine.patches` 收集本次受影响的顶层块，`scheduleRender()` 按动画帧合并更新。`render()` 遍历 `engine.nodes`，按顶层块 `id` 复用 DOM，用单值 `renderNode()` 更新变化的块，并移除已消失的块。`demo/chat-renderer.js` 则逐条回放 `StreamPatch` 局部写入文本与块 DOM；`demo/stream-virtualizer.js` 消费事件流 `block` 偏移与合批器做零 AST 块级虚拟化及切片重放。
