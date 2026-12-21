# 代码地图

## 树

```text
smoth-mark/
├── src/              # 核心 Markdown 引擎源码
│   ├── index.ts      # 唯一公开入口：底层事件流、两种节点树形态、共享渲染、全部扩展工厂与类型
│   ├── event-stream/ # 独立底层零分配单遍乐观 push 事件流
│   ├── engine.ts     # 流式引擎生命周期、changes 与渲染分发
│   ├── parse.ts      # 全量解析 parseMarkdown
│   ├── render.ts     # 共享渲染器：分发、fallback、按节点缓存与 renderNode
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
├── benchmarks/       # 双雄双口径性能基准（commonmark 全量 + streaming-markdown 流式，含 HTML/DOM 序列化）、冻结复杂度基准与基线稳态对照脚本
└── vite.config.ts    # Vite+ 统一工具链配置：pack / test / lint / fmt
```

## 模块

| 模块 | 路径 | 职责 | 主要入口 |
| --- | --- | --- | --- |
| public-api | `src/index.ts` | 唯一公开入口：导出 `createMarkdownStream`、`StreamToken`、`StreamAttr`、`createMarkdownEngine`、`parseMarkdown`、`createMarkdownRenderer`、GFM/数学/HTML/容器工厂与全部公开类型 | `src/index.ts` |
| event-stream | `src/event-stream/` | 独立零分配单遍乐观 push 事件流，与 AST 引擎完全隔离，服务原生 Web 直出与极限流式场景 | `src/event-stream/index.ts`、`src/event-stream/types.ts` |
| engine | `src/engine.ts` | 将 `write` / `end` / `reset` 交给 stream，暴露节点树和 `changes`。`render()` 按流修订号缓存整树结果，`renderNode()` 和 `invalidate()` 调用共享渲染器 | `src/engine.ts` |
| parse | `src/parse.ts` | 一次性全量解析；全部节点 `closed=true`，不维护流式调度、版本与节点对账状态 | `src/parse.ts` |
| render | `src/render.ts` | 按节点类型分发，缺失时走 `fallback`、子树透传或文本兜底。默认按输入数组引用缓存整树结果，按节点对象与 `version` 缓存单节点结果 | `src/render.ts` |
| stream | `src/stream/` | 追加式流式调度：行状态增量跟踪、围栏代码逐行续接（含缩进空白续行）、数学/HTML 块原样追加（顶层 `$$` 仅遇 `$` 回退）、无正则非 ASCII 惰性分片追加、标题与顶层表格单元格 `optimistic` 快路径、活跃窗口收敛、段落行内直接续接、活跃尾块重解析与长容器块续解析提示、跨写入 `ParseContext` 复用、闭合右脊柱冻结、修订号、节点稳定 id/version/closed、`changes` 收集与对账 | `src/stream/stream.ts` |
| parser | `src/parser/` | 单遍行扫描、块级与容器解析、惰性续行、松紧判定、链接引用定义、行内解析（强调/代码/链接/实体等）；提供扩展挂载点、行内触发字符/候选字符单遍扫描（`candidateTriggers`/`checkCandidate`/`checkAhead`/`matchTriggers`）、块首字符分派、叶子源码记录、子块边界记录（供流式续解析）、稳定前缀检查点与 `streamState` 流式记账开关 | `src/parser/index.ts` |
| gfm | `src/gfm/` | 可选 GFM 扩展：表格块、任务列表 `checked`、删除线、裸 URL/`www.`/邮箱自动链接；声明块级触发字符与行内候选字符确认 | `src/gfm/index.ts` |
| math | `src/math/` | 可选 LaTeX 数学：块级 `$$` 与行内 `$...$` / 同行 `$$...$$`；声明 `$` 触发字符 | `src/math/index.ts` |
| html | `src/html/` | 可选原始 HTML：CommonMark 块类型 1-6 与行内标签/注释/声明/CDATA 原样透传；声明 `<` 触发字符 | `src/html/index.ts` |
| container | `src/container/` | 可选自定义块级容器：可配置定界符、名称校验与参数提取、嵌套与未闭合延续 | `src/container/index.ts` |
| model | `src/model/` | 节点类型、`ParseOptions` / `RenderOptions` / `EngineOptions`、`MarkdownEngine`、`MarkdownRenderer`、渲染器契约等共享类型 | `src/model/index.ts` |
| tests | `tests/` | 单元测试、GFM/数学/原始 HTML/自定义容器 fixtures、流式分片一致性（含随机文档中间态不变量）、追加快路径与中间态回归、块级续解析与窗口复杂度、闭合节点冻结、行内未闭合双模式、渲染分发/缓存、消费者入口导出测试 | `tests/` |
| size-script | `scripts/size.mjs` | `bun run size` 验证可选语法与 `event-stream` 的 tree-shaking 隔离、节点树消费者产物的体积递增关系和防爆上限，详见[发布边界](ARCHITECTURE.md#技术架构) | `scripts/size.mjs` |
| benchmarks | `benchmarks/` | 双雄双口径稳态交替基准：全量（`smoth-mark` 全扩展 vs `commonmark`，纯核心 + HTML 端到端）、流式（`createMarkdownStream` vs `streaming-markdown`，4/8/16 分片纯事件流 + HTML 端到端 + 长活跃块线性度，附 `createMarkdownEngine` 参考）、`commonmark` 逐片重解析、冻结复杂度与渲染缓存，以及 `compare.ts` 基线稳态对照 | `benchmarks/index.ts`、`benchmarks/competitors.ts`、`benchmarks/html-render.ts`、`benchmarks/compare.ts`、`benchmarks/baseline.ts`、`benchmarks/summarize.ts` |
| demo | `demo/` | `renderer.js` 提供轻量化无正则转义语义 HTML 渲染；`chat-renderer.js` 封装面向 `createMarkdownEngine` 的活跃块局部更新（`Text.appendData`/`replaceData`、容器子块 `id` 复用）、闭合块 `content-visibility: auto` 与块级虚拟化及读写分离。`main.js` 驱动编辑与流式演示，`nodes.js` 展示节点，`bench.js` 通过 `bench-worker.js` 运行双雄浏览器基准，并由 `live-arena.js` 与 `ai-corpus.js` 驱动 4 路实景 AI 回复流对比（`rAF` 合批与严格读写分离） | `demo/index.html`、`demo/nodes.html`、`demo/bench.html` |

## 依赖

```mermaid
graph TD
  public-api --> event-stream
  public-api --> engine
  public-api --> parse
  public-api --> render
  public-api --> gfm
  public-api --> math
  public-api --> html
  public-api --> container
  public-api -. 类型 .-> model
  public-api -. 类型 .-> parser
  engine --> stream
  engine --> render
  engine --> model
  parse --> parser
  parse --> model
  stream --> parser
  stream --> model
  render --> model
  parser --> model
  model -. ParserExtension .-> parser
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
- 快路径未命中时，`parseTail` 经 `src/parser/block.ts` 重解析活跃尾段。列表、引用、容器和表格满足条件时可复用已闭合的子块前缀。`src/stream/provisional.ts` 处理暂定闭合状态，`src/stream/reconcile.ts` 复用节点、更新 `version` 并收集 `changes`。`end()` 解析剩余尾段并闭合节点。
- 全量解析由 `src/parse.ts` 的 `parseMarkdown(source, options)` 调用 `parseBlocks`，返回全部闭合的 `readonly BlockNode[]`。编辑器替换全文时重新调用 `parseMarkdown` 并重建渲染树。
- 浏览器增量渲染见 `demo/main.js`。`collectChanges()` 收集新建或版本变化的节点，`scheduleRender()` 按动画帧合并更新。`render()` 遍历 `engine.nodes`，按顶层块 `id` 复用 DOM，用 `renderNode()` 更新变化的块，并移除已消失的块。
