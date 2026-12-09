# 代码地图

## 树

```text
smoth-mark/
├── src/              # 核心 Markdown 引擎源码
│   ├── index.ts      # 唯一公开入口：两种形态、共享渲染、全部扩展工厂与类型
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
├── scripts/          # 构建后消费者 tree-shaken 产物测量与可选语法泄漏断言
├── tests/            # 单元测试与边界/一致性用例
├── benchmarks/       # 全量/分片流式性能与冻结复杂度基准、基线稳态对照脚本，同机对标 marked / markdown-it / remark / lezer / commonmark / streaming-markdown 等
└── vite.config.ts    # Vite+ 统一工具链配置：pack / test / lint / fmt
```

## 模块

| 模块 | 路径 | 职责 | 主要入口 |
| --- | --- | --- | --- |
| public-api | `src/index.ts` | 唯一公开入口：导出 `createMarkdownEngine`、`parseMarkdown`、`createMarkdownRenderer`、GFM/数学/HTML/容器工厂与全部公开类型 | `src/index.ts` |
| engine | `src/engine.ts` | 流式引擎生命周期：把 `write` / `end` / `reset` 交给 stream，暴露稳定节点树、`changes`、`render()` / `renderNode()` / `invalidate()` | `src/engine.ts` |
| parse | `src/parse.ts` | 一次性全量解析；全部节点 `closed=true`，不维护流式调度、版本与节点对账状态 | `src/parse.ts` |
| render | `src/render.ts` | 共享渲染器：按节点类型分发、fallback、缺失渲染器透传/文本兜底、按节点对象与 `version` 缓存、`renderNode` | `src/render.ts` |
| stream | `src/stream/` | 追加式流式调度：行状态增量跟踪、围栏代码逐行续接、数学/HTML 块原样追加、惰性分片直接追加、段落行内直接续接、活跃尾块重解析与长容器块续解析提示、跨写入 `ParseContext` 复用、闭合右脊柱冻结、修订号、节点稳定 id/version/closed、`changes` 收集与对账 | `src/stream/stream.ts` |
| parser | `src/parser/` | 单遍行扫描、块级与容器解析、惰性续行、松紧判定、链接引用定义、行内解析（强调/代码/链接/实体等）；提供扩展挂载点、行内触发字符/候选字符单遍扫描（`candidateTriggers`/`checkCandidate`/`checkAhead`/`matchTriggers`）、块首字符分派、叶子源码记录、子块边界记录（供流式续解析）、稳定前缀检查点与 `streamState` 流式记账开关 | `src/parser/index.ts` |
| gfm | `src/gfm/` | 可选 GFM 扩展：表格块、任务列表 `checked`、删除线、裸 URL/`www.`/邮箱自动链接；声明块级触发字符与行内候选字符确认 | `src/gfm/index.ts` |
| math | `src/math/` | 可选 LaTeX 数学：块级 `$$` 与行内 `$...$` / 同行 `$$...$$`；声明 `$` 触发字符 | `src/math/index.ts` |
| html | `src/html/` | 可选原始 HTML：CommonMark 块类型 1-6 与行内标签/注释/声明/CDATA 原样透传；声明 `<` 触发字符 | `src/html/index.ts` |
| container | `src/container/` | 可选自定义块级容器：可配置定界符、名称校验与参数提取、嵌套与未闭合延续 | `src/container/index.ts` |
| model | `src/model/` | 节点类型、`ParseOptions` / `RenderOptions` / `EngineOptions`、`MarkdownEngine`、`MarkdownRenderer`、渲染器契约等共享类型 | `src/model/index.ts` |
| tests | `tests/` | 单元测试、GFM/数学/原始 HTML/自定义容器 fixtures、流式分片一致性（含随机文档中间态不变量）、追加快路径与中间态回归、块级续解析与窗口复杂度、闭合节点冻结、行内未闭合双模式、渲染分发/缓存、消费者入口导出测试 | `tests/` |
| size-script | `scripts/size.mjs` | 构建后生成消费者入口，用 Bun 分别打包 base / +GFM / 全部扩展，统计 gzip 并断言基础产物不含可选语法标记、体积递增且各口径不超预算（基线 + 1 KB） | `scripts/size.mjs` |
| benchmarks | `benchmarks/` | 10 KB / 50 KB 文档的一次性 `parseMarkdown` 与 4/8/16 字符分片流式基准（累计耗时、单片 p50/p95/max），同机对比 marked / markdown-it / markdown-it-ts / remark / lezer / commonmark / streaming-markdown，长活跃块线性度（围栏/列表/容器/长段落的 2N/N 门槛），以及闭合后写入复杂度与渲染缓存随文档增长验证；基线稳态对照（性能验收唯一测法）：基线提交 src 副本导出到仓库外（副本不进仓库）、同进程多版本动态导入对照（8 场景、1200 批中位加速比、单片采样）与 3 遍结果 JSON 汇总 | `benchmarks/index.ts`、`benchmarks/competitors.ts`、`benchmarks/compare.ts`、`benchmarks/baseline.ts`、`benchmarks/summarize.ts` |
| demo | `demo/` | 流式播放、节点画廊、性能基准页面；流式预览用 `changes` + `renderNode` 按顶层块增量更新 DOM，编辑态使用 `parseMarkdown` | `demo/main.js` |

## 依赖

```mermaid
graph TD
  public-api --> engine
  public-api --> parse
  public-api --> render
  public-api --> gfm
  public-api --> math
  public-api --> html
  public-api --> container
  engine --> stream
  engine --> render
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
  tests --> render
  benchmarks --> public-api
  benchmarks --> stream
```

## 关键路径

- 流式：调用方经根入口创建 `createMarkdownEngine` 并显式传入 `extensions` → `engine` 把 `write` / `end` / `reset` 交给 `stream` → `stream` 逐字符维护行状态与活跃尾块（分段存储）；围栏代码逐行续接，数学/HTML 块原样追加，惰性分片与可续接段落的行中分片直接扩展活跃叶子并收集 `changes`，否则从活跃尾块起点调用 `parser` 重解析（列表/引用/容器/表格带续解析提示，只重解析末尾窗口）→ `parser` 单遍扫描块结构并查询 `ParserExtension`（块级按触发字符跳过、行内按触发字符与候选字符确认批量复制普通文本），行内解析按源码前缀对齐稳定前缀检查点，只重算最后一个检查点之后的后缀 → 新树与旧树逐层对齐，闭合节点保持原引用，只沿活跃右脊柱递增 `version` 并写入 `changes` → `createMarkdownRenderer` 优先按节点类型分发，未命中走 `fallback`，最后按子节点透传或把叶子原始文本交给 `text`；缓存按节点对象与 `version` 复用 `T[]`，`invalidate()` 清空。
- 全量：调用方经根入口调用 `parseMarkdown(source, options)` → 直接驱动 `parser` 一次扫描完整文档，全部节点 `closed=true`，不经过 stream、provisional、reconcile 或版本维护 → 返回 `readonly BlockNode[]`，由调用方用 `createMarkdownRenderer` 一次渲染或复用缓存反复渲染。
- 浏览器增量渲染：流式引擎每次 `write` / `end` 暴露本次新建或版本变化的 `changes`；适配器可按节点 id 保存 DOM/视图，用 `renderNode(node)` 只重新渲染变化节点，并在动画帧批量提交；闭合子树命中缓存，不随文档增长重复渲染。
- 可选语法 tree-shaking：根入口静态导出全部扩展工厂，但扩展模块保持顶层无副作用，`package.json` 设置 `"sideEffects": false`；消费者 bundler（Vite/Rollup/esbuild）可按实际导入移除未使用扩展。`scripts/size.mjs` 用消费者入口 + `Bun.build` 验证 base 产物不含 GFM/数学/HTML/容器标记。
- 一次性全量路径：`parseMarkdown` 不保留任意全文替换入口；编辑器态全量替换由调用方重新解析并重建渲染树，流式引擎只处理 append-only。
