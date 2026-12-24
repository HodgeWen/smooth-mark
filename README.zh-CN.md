# smooth-mark

[![npm version](https://img.shields.io/npm/v/smooth-mark.svg)](https://www.npmjs.com/package/smooth-mark)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-types%20included-3178c6.svg)](https://www.typescriptlang.org/)
[![zero dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)](./package.json)

[English](./README.md) | 简体中文

**smooth-mark** 是超轻量、零运行时依赖、框架无关的 TypeScript **流式与全量 Markdown 解析及渲染分发引擎**。它可以把增量追加的 Markdown 解析为节点树并输出结构化补丁，也可以以单遍零分配方式推送 token 事件流；渲染完全交给调用方提供的共享渲染分发器。

适用于 **AI / LLM 对话流式输出**、实时 Markdown 预览、长文档虚拟化滚动以及一次性 Markdown 解析，可运行在现代浏览器、Node.js 20+、Bun 与 Edge 运行时。项目不内置 HTML 渲染器，也不与 DOM 或任何 UI 框架耦合，可通过自定义适配器接入 React、Vue、Solid、Svelte 或原生 DOM。

## 特性

- **双层流式架构**
  - `createMarkdownEngine`：增量 **Markdown AST** 引擎，只重算活跃尾块、闭合节点冻结并保留稳定 `id` / `version` / `closed`，同步输出结构化 `StreamPatch` 与单调递增的 `revision`，适合 React / Vue / Solid / Svelte 与增量 DOM 适配器。
  - `createMarkdownStream`：底层零分配、单遍乐观 push **事件流**，与 AST 引擎完全隔离，适合极致吞吐直出与零 AST 块级虚拟化。
- **一次性全量解析**：`parseMarkdown` 无流式调度与对账开销，全部节点直接闭合。
- **共享渲染分发器**：`createMarkdownRenderer` 统一承接流式与全量节点树渲染，支持单值分发、类型收窄、`fallback`、`combine`、按节点与版本缓存以及零中间数组 `renderToString`。
- **平台无关合批调度器**：`createStreamCoalescer` 聚合高频小分片，支持 `adaptive` / `fixed` / `manual` 模式、UTF-16 安全预算切片、暂停恢复与运行时 `configure`。
- **按需可选语法与 Tree-shaking**：GFM（`gfm`）、LaTeX 数学（`math`）、原始 HTML（`html`）、自定义块级容器（`container`）均默认不启用，经 `"sideEffects": false` 由打包器自动移除未使用代码。
- **TypeScript 优先、纯 ESM**：内置类型声明，零运行时依赖，不耦合 DOM 或框架，适用于浏览器、Node.js 20+、Bun 与 Edge 运行时。

## 安装

```bash
bun add smooth-mark
# 或
npm install smooth-mark
# 或
pnpm add smooth-mark
# 或
yarn add smooth-mark
```

## 快速上手

### 1. 流式解析 + 共享渲染

```ts
import { createMarkdownEngine, createMarkdownRenderer, gfm, math } from 'smooth-mark'

const engine = createMarkdownEngine({
  extensions: [gfm(), math()],
  inlineUnclosed: 'optimistic', // 防闪烁：未闭合行内语法提前补全
})

const renderer = createMarkdownRenderer<string>({
  renderer: {
    heading: (node, ctx) => `<h${node.level}>${ctx.renderText(node.children)}</h${node.level}>`,
    paragraph: (node, ctx) => `<p>${ctx.renderText(node.children)}</p>`,
    strong: (node, ctx) => `<strong>${ctx.renderText(node.children)}</strong>`,
    text: (node) => node.value,
  },
})

engine.write('# Hello **wor')
console.log(renderer.renderToString(engine.nodes))
// <h1>Hello <strong>wor</strong></h1>

engine.write('ld**\n\nBody')
engine.end()
console.log(renderer.renderToString(engine.nodes))
// <h1>Hello <strong>world</strong></h1><p>Body</p>
```

### 2. 一次性全量解析

```ts
import { gfm, parseMarkdown } from 'smooth-mark'

const nodes = parseMarkdown('# Title\n\nSome **bold** text', {
  extensions: [gfm({ autolink: false })],
})

console.log(nodes[0].type) // 'heading'
console.log(nodes.length) // 2
```

### 3. 消费增量补丁（`StreamPatch`）

```ts
import { createMarkdownEngine } from 'smooth-mark'

const engine = createMarkdownEngine() // 不需要补丁时可传 trackPatches: false

engine.write('Hello')
for (const patch of engine.patches) {
  console.log(patch.op)
}
```

### 4. 零分配事件流（原生直出 / 极限吞吐）

```ts
import { createMarkdownStream, StreamAttr, StreamToken } from 'smooth-mark'

const stream = createMarkdownStream({
  open(token) {
    if (token === StreamToken.Paragraph) console.log('<p>')
  },
  close(token) {
    if (token === StreamToken.Paragraph) console.log('</p>')
  },
  text(value) {
    console.log(value)
  },
  attr(attr, value) {
    if (attr === StreamAttr.Href) console.log('href=', value)
  },
})

stream.write('Hello [smooth-mark](https://example.com)')
stream.end() // 闭合全部 token 并自动重置，可直接复用开始下一篇文档
```

### 5. 流式合批调度器

```ts
import { createMarkdownEngine, createStreamCoalescer } from 'smooth-mark'

const engine = createMarkdownEngine()
const coalescer = createStreamCoalescer({
  mode: 'adaptive',
  onFlush(chunk) {
    engine.write(chunk)
  },
  onEnd() {
    engine.end()
  },
})

coalescer.push('hel')
coalescer.push('lo')
coalescer.end()
```

在把分片交给引擎前先合批，可平滑网络或 LLM token 流的突发小分片。支持 `adaptive`（按实测吞吐自适应调窗）、`fixed`（固定间隔刷出）与 `manual`（仅在调用 `flush()` / `end()` 时刷出）三种模式。

### 6. 按需启用语法扩展

```ts
import { createMarkdownEngine, container, gfm, html, math } from 'smooth-mark'

const engine = createMarkdownEngine({
  extensions: [
    gfm({ table: true, taskList: true, strikethrough: true, autolink: true }),
    math(), // $...$ / $$...$$ / \(...\) / \[...\]
    html(), // 原始 CommonMark HTML 块与行内 HTML
    container({ delimiter: ':::' }), // 自定义块级容器：::: name
  ],
})
```

| 扩展       | 入口               | 语法 / 选项                                                                                                                 |
| ---------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| GFM        | `gfm(options?)`    | 表格、任务列表、删除线 `~~text~~`、裸 URL / 邮箱自动链接。子特性可分别开关，默认全部开启。                                  |
| LaTeX 数学 | `math(options?)`   | 行内 `$...$` / `$$...$$` / `\(...\)` 与块级 `$$...$$` / `\[...\]`。传 `{ brackets: false }` 可关闭 `\(...\)` 与 `\[...\]`。 |
| 原始 HTML  | `html()`           | CommonMark HTML 块类型与行内标签、注释、声明原样透传，安全过滤由渲染层决定。                                                |
| 自定义容器 | `container(rule?)` | 自定义块级容器，可配置定界符、名称校验与参数提取。                                                                          |

## 核心 API

| API                                   | 说明                                                                                                                                                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMarkdownEngine(options?)`      | 增量流式 Markdown AST 引擎。提供 `write(chunk)`、`end()`、`reset()`、`nodes`、`patches` 与 `revision`。选项含 `extensions`、`inlineUnclosed: 'literal' \| 'optimistic'`、`trackPatches` 与 `decodeEntity`。 |
| `createMarkdownStream(handler)`       | 零分配单遍 push token 事件流。回调包括 `open`、`close`、`text`，以及可选的 `attr` 与 `block(phase, token, offset)`。提供 `write`、`end` 与 `reset`。                                                        |
| `parseMarkdown(source, options?)`     | 一次性全量解析，返回全部 `closed: true` 的块节点。支持 `extensions` 与 `decodeEntity`。                                                                                                                     |
| `createMarkdownRenderer<T>(options)`  | 共享渲染分发器。选项：`renderer`、`fallback`、`combine`、`cache`。方法：`render(nodes)`、`renderNode(node)`、`renderToString(nodes)`、`invalidate()`。                                                      |
| `createStreamCoalescer(options)`      | 平台无关分片合批调度器。支持 `adaptive` / `fixed` / `manual` 模式、UTF-16 安全切片、`pause` / `resume` / `end` / `reset` 与 `configure`。                                                                   |
| `gfm` / `math` / `html` / `container` | 可选解析扩展，通过 `extensions: [...]` 传入。                                                                                                                                                               |

### 渲染模型

`createMarkdownRenderer<T>` 把每种 Markdown 节点类型映射到返回单值 `T`（字符串、VNode、DOM 片段等）的渲染函数。缺失的处理函数走 `fallback`；未提供处理函数的容器节点通过 `combine`（或字符串自动拼接）透传子结果。产物以节点对象与 `version` 为键缓存在 `WeakMap` 中，无论输入是静态数组还是原地更新的 `engine.nodes`，未变化节点都能直接命中缓存。

### 节点模型

节点分为块级与行内类型（`heading`、`paragraph`、`strong`、`emphasis`、`codeBlock`、`list`、`table`、`link`、`math`、`html`、`container` 等）。流式节点带有稳定 `id`、单调递增 `version` 与 `closed`；已闭合块冻结后不再被后续写入修改，使增量 DOM 更新与补丁处理保持廉价。

## 示例、基准与开发

- `demo/` 提供浏览器示例：流式交互演示、节点画廊与实时基准页，运行 `bun run dev` 可在本地打开。
- `benchmarks/` 提供独立子进程隔离基准，覆盖全量解析对比 `commonmark`、流式解析对比 `streaming-markdown` 与 `stream-markdown-parser` 解析内核、长活跃块线性度以及冻结 / 渲染缓存开销，运行 `bun run bench`。
- `bun run test` 运行单元测试；`bun run check` 运行 lint、格式与类型检查；`bun run build` 构建 `dist/index.js` 与 `dist/index.d.ts`。

## 兼容性

- 运行时：现代浏览器、Node.js 20+、Bun 与 Edge 运行时。
- 产物：纯 ESM（`dist/index.js`）并内置类型声明（`dist/index.d.ts`）。
- 零运行时依赖；`"sideEffects": false` 支持 tree-shaking；全部语法扩展按需启用。

## 许可证

[MIT](./LICENSE)
