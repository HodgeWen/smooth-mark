# 代码地图

## 树

```text
smoth-mark/
├── src/              # 核心流式 Markdown 引擎源码
│   ├── index.ts      # 基础入口：公开 API 与类型，不静态引入可选语法
│   ├── full.ts       # 全功能入口：聚合基础入口与全部可选语法
│   ├── engine.ts     # 引擎生命周期、流式调度接入与渲染分发
│   ├── stream/       # 流式输入缓冲、增量推进与右脊柱冻结
│   ├── parser/       # 行扫描、块级/容器与行内解析核心及扩展挂载点
│   ├── gfm/          # 可选 GFM 扩展：表格/任务列表/删除线/自动链接
│   ├── math/         # 可选 LaTeX 数学：行内 $...$ 与块级 $$...$$
│   ├── html/         # 可选原始 HTML：块级与行内原样透传
│   ├── container/    # 可选自定义块级容器：可配置定界符/名称/参数与嵌套
│   └── model/        # 输出数据结构与公开类型定义
├── scripts/          # 构建后体积测量与可选语法泄漏断言
├── tests/            # 单元测试与边界/一致性用例
├── benchmarks/       # 全量/分片流式性能与冻结复杂度基准，同机对标 marked / markdown-it
└── vite.config.ts    # Vite+ 统一工具链配置：pack / test / lint / fmt
```

## 模块

| 模块 | 路径 | 职责 | 主要入口 |
| --- | --- | --- | --- |
| public-api | `src/index.ts` | 对外暴露基础引擎入口与公开类型，不静态引入可选语法实现 | `src/index.ts` |
| full-api | `src/full.ts` | 聚合基础入口与 GFM/数学/HTML/自定义容器，供全功能消费与体积测量 | `src/full.ts` |
| engine | `src/engine.ts` | 引擎生命周期、调用 stream 执行增量解析、`Renderer<T>` 分发兜底与按节点 id/version 的渲染产物缓存及 `invalidate` | `src/engine.ts` |
| stream | `src/stream/` | 流式输入缓冲、顶层块边界推进、活跃尾块重解析、右脊柱递归冻结、节点稳定 id/version/closed 维护与 `update` 公共前缀快进复用；维护与活跃起点同步的尾段缓冲，避免每次写入切片全量输入 | `src/stream/index.ts` |
| parser | `src/parser/` | 单遍行扫描、块级与容器解析（标题/段落/代码块/分隔线/引用/有序与无序列表）、惰性续行、松紧判定、链接引用定义收集与按标签索引，以及行内解析（强调/加粗定界符栈、行内代码、转义、硬/软换行、链接/图片、引用式链接、CommonMark 自动链接、命名与数字实体解码钩子）；提供可选语法扩展挂载点与 `literal`（默认）/`optimistic` 行内未闭合策略（后者按缓冲区末尾补全强调、行内代码、链接/图片、删除线与行内数学） | `src/parser/index.ts` |
| gfm | `src/gfm/` | 可选 GFM 扩展：表格块（对齐、表头/正文行、单元格行内解析）、任务列表 `checked`、双波浪线删除线、裸 URL/`www.`/邮箱自动链接与尾随标点裁剪 | `src/gfm/index.ts` |
| math | `src/math/` | 可选 LaTeX 数学扩展：行首 `$$` 块级（同行/跨行、转义 `\$`、未闭合流式累积）与行内 `$...$` / 同行 `$$...$$`（空白边界、内容原样保留） | `src/math/index.ts` |
| html | `src/html/` | 可选原始 HTML 扩展：CommonMark 块类型 1-6（script/pre/style/textarea、注释、处理指令、声明、CDATA、块级标签）与行内标签/注释/声明/CDATA 原样透传，不消毒、不渲染 | `src/html/index.ts` |
| container | `src/container/` | 可选自定义块级容器扩展：可配置定界符、名称校验与参数提取，同名/异名嵌套、未闭合延续、裸定界符与非法行确定降级为文本 | `src/container/index.ts` |
| model | `src/model/` | 引擎输出数据结构与共享类型定义（块级与行内节点含自定义容器/表格/任务状态/删除线/链接/图片/自动链接/原始 HTML/数学、渲染器契约、实体解码钩子、解析扩展与 `InlineUnclosedPolicy` 行内未闭合策略类型） | `src/model/index.ts` |
| tests | `tests/` | 单元测试、GFM/数学/原始 HTML/自定义容器语法 fixtures、流式分片一致性、闭合节点冻结、`update` 前缀复用、行内未闭合防闪烁双模式、渲染分发/缓存与语法模块入口 tree-shaking 测试 | `tests/` |
| size-script | `scripts/size.mjs` | 构建后统计基础/全功能 ESM 产物 gzip、校验基础产物不含可选语法块与标记，并检查全功能预算 | `scripts/size.mjs` |
| benchmarks | `benchmarks/` | 10 KB / 50 KB 文档的一次性全量解析与 4/8/16 字符分片流式基准（累计耗时、单片 p50/p95/max），marked / markdown-it 同机对比，以及长思考块/长列表/长引用闭合后写入复杂度验证 | `benchmarks/index.ts` |

## 依赖

```mermaid
graph TD
  public-api --> engine
  public-api --> model
  full-api --> public-api
  full-api --> gfm
  full-api --> math
  full-api --> html
  full-api --> container
  engine --> stream
  engine --> model
  stream --> parser
  stream --> model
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
  tests --> full-api
  tests --> parser
  tests --> stream
  benchmarks --> full-api
  benchmarks --> stream
```

## 关键路径

- 已实现（P8 GFM 核心扩展）：调用方经 `public-api` 创建引擎并可传入 `extensions: [gfm()]`（GFM 工厂经 `gfm` 子入口导入）→ `engine` 把 `write` / `end` / `update` 交给 `stream` → `stream` 维护输入缓冲与顶层块边界，只从活跃尾块起点调用 `parser` 重解析；`parser` 单遍扫描块结构（标题/段落/围栏与缩进代码块/分隔线/引用/有序与无序列表，并登记链接引用定义）→ 每次行首/行内扫描先查询 `ParserExtension`，GFM 模块据此接管表格块（表头与已换行行闭合，活跃行增量更新）、任务列表标记、`~~` 删除线与裸 URL/`www.`/邮箱自动链接 → 容器剥离前缀后递归扫描内部块 → 标题/段落文本交给单遍行内扫描器（强调/加粗定界符栈、行内代码、转义、硬/软换行、链接/图片、引用式链接、CommonMark 自动链接、实体解码）→ `stream` 将新树与旧树逐层对齐，闭合节点保持原引用并只沿活跃右脊柱递增 `version` → `Renderer<T>` 优先按节点类型分发，未命中走 `fallback`，最后按子节点透传或把叶子原始文本交给 `text`；缓存默认开启时按节点 `id` / `version` 复用 `T[]`，`invalidate()` 清空。
- 已实现（P9 LaTeX 数学与原始 HTML）：启用 `math()` / `html()` 后，块级扫描在段落续行前查询 `ParserExtension`，`math` 接管行首 `$$`（同行/跨行至闭合），`html` 按 CommonMark 类型 1-6 接管原始块（结束条件行或空行闭合）；行内扫描在 `$` 与 `<` 位置优先匹配扩展，产出 `mathInline` / `htmlInline` 并保留源码原文；两者复用通用节点对账与右脊柱冻结，未闭合时流式 `closed=false`。
- 已实现（P10 自定义块级容器）：启用 `container()` 后，块级扫描在通用扩展挂载点命中定界符行，`container` 模块校验名称、提取 `key=value` 参数并创建 `container` 节点，经 `ScanState.scan` 递归解析容器体、按裸定界符行闭合；同名/异名嵌套由定界符深度计数，未闭合容器延续到输入结束，非法名称/参数与孤立裸定界符降级为普通段落；容器内已闭合子块沿通用右脊柱冻结保留引用，渲染经 `Renderer<T>.container` 分发，缺失时透传子节点。
- 已实现（P11 行内未闭合防闪烁）：`EngineOptions.inlineUnclosed` 经 `stream` → `parseBlocks` → `ParseContext` 传入行内扫描，默认 `literal` 保持未闭合定界符字面输出；`optimistic` 时强调/加粗按定界符栈在缓冲区末尾补全（含半个闭合串），行内代码、链接/图片目标与行内删除线/数学由各模块在查找闭合失败后按末尾内容产出节点，闭合后节点类型与可见内容保持一致，已闭合块仍按原引用冻结。
- 已实现（P12 模块化入口与体积测量）：`src/index.ts` 只保留 `createMarkdownEngine` 与公开类型，运行时不引用 GFM/数学/HTML/容器；可选语法分别从 `src/gfm/`、`src/math/`、`src/html/`、`src/container/` 子入口导入，`src/full.ts` 聚合全部语法供全功能消费；`vp pack` 以多入口 ESM + 代码分割 + 压缩构建，`scripts/size.mjs` 读取产物依赖图按文件 gzip 统计基础与全功能体积，并断言基础产物不含可选语法块或标记。
- 已实现（P13 性能基准与收口）：`benchmarks/index.ts` 生成 10 KB / 50 KB 全语法文档，测一次性 `update` 与 4/8/16 字符 `write` 流式累计及单片 p50/p95/max，并用 marked / markdown-it 逐片重解析累积全文作同机流式对比；`benchmarks/freeze.ts` 构造长思考块、长列表与长引用，以 `readStreamStats` 内部重算计数和计时斜率验证闭合后单次 `write` 开销不随已闭合长度增长；`stream` 维护与 `activeStart` 同步的尾段缓冲，`write` 不再切片全量 `source`，消除长会话下按已闭合长度增长的隐式开销。
- 一次性路径：`update(fullText)` 计算公共前缀，复用分叉点之前已闭合的顶层节点（引用与 `version` 不变），从分叉点所在块起点以 `closed=true` 重算尾部；无空行分隔的邻接块回退一个节点避免合并残留，文本未变时零变更。
