# smooth-mark

[![npm version](https://img.shields.io/npm/v/smooth-mark.svg)](https://www.npmjs.com/package/smooth-mark)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-types%20included-3178c6.svg)](https://www.typescriptlang.org/)
[![zero dependencies](https://img.shields.io/badge/runtime%20dependencies-0-brightgreen.svg)](./package.json)

English | [简体中文](./README.zh-CN.md)

**smooth-mark** is a lightweight, zero-runtime-dependency, framework-agnostic **streaming Markdown parser and rendering dispatch engine** written in TypeScript. It incrementally parses appended Markdown into a node tree and emits structured patches, or pushes a zero-allocation token event stream in a single pass — while leaving rendering to a shared renderer dispatcher that you supply.

It is built for **AI / LLM chat streaming UIs**, real-time Markdown previews, virtualized long documents, and one-shot Markdown parsing in browsers, Node.js 20+, Bun, and edge runtimes. There is no built-in HTML renderer and no coupling to DOM or UI frameworks: use it with React, Vue, Solid, Svelte, or vanilla DOM through the adapter you prefer.

## Features

- **Two streaming architectures**
  - `createMarkdownEngine`: incremental **Markdown AST** engine. It re-parses only the active tail block, freezes closed blocks, keeps stable node `id` / `version` / `closed` state, and synchronously outputs structured `StreamPatch` items with a monotonically increasing `revision`. Ideal for React / Vue / Solid / Svelte and incremental DOM adapters.
  - `createMarkdownStream`: low-level, zero-allocation, single-pass optimistic push **event stream**, fully isolated from the AST engine. Ideal for maximum-throughput direct output and zero-AST block-level virtualization.
- **One-shot full parsing**: `parseMarkdown` has no streaming scheduling or reconciliation overhead; every node is returned already closed.
- **Shared renderer dispatcher**: `createMarkdownRenderer` handles both streaming and full node trees with per-type dispatch, type narrowing, `fallback`, `combine`, cache keyed by node object and version, and zero-intermediate-array `renderToString`.
- **Platform-agnostic stream coalescer**: `createStreamCoalescer` batches high-frequency small chunks with `adaptive` / `fixed` / `manual` modes, UTF-16-safe budget slicing, pause/resume, and runtime `configure`.
- **Opt-in syntax extensions with tree-shaking**: GFM (`gfm`), LaTeX math (`math`), raw HTML (`html`), and custom block containers (`container`) are disabled by default and removed by bundlers when unused via `"sideEffects": false`.
- **TypeScript-first, pure ESM**: bundled type declarations, zero runtime dependencies, no DOM/framework coupling. Works in browsers, Node.js 20+, Bun, and edge runtimes.

## Installation

```bash
bun add smooth-mark
# or
npm install smooth-mark
# or
pnpm add smooth-mark
# or
yarn add smooth-mark
```

## Quick Start

### 1. Streaming parsing with a shared renderer

```ts
import { createMarkdownEngine, createMarkdownRenderer, gfm, math } from 'smooth-mark'

const engine = createMarkdownEngine({
  extensions: [gfm(), math()],
  inlineUnclosed: 'optimistic', // avoid flicker while streaming unclosed inline syntax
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

### 2. One-shot full parsing

```ts
import { gfm, parseMarkdown } from 'smooth-mark'

const nodes = parseMarkdown('# Title\n\nSome **bold** text', {
  extensions: [gfm({ autolink: false })],
})

console.log(nodes[0].type) // 'heading'
console.log(nodes.length) // 2
```

### 3. Consuming incremental patches (`StreamPatch`)

```ts
import { createMarkdownEngine } from 'smooth-mark'

const engine = createMarkdownEngine() // pass trackPatches: false to skip patch recording

engine.write('Hello')
for (const patch of engine.patches) {
  console.log(patch.op)
}
```

### 4. Zero-allocation event stream (direct output / maximum throughput)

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
stream.end() // closes all open tokens and resets, ready to reuse for the next document
```

### 5. Stream coalescer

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

Batch streamed chunks before feeding them to the engine to smooth out bursts from network or LLM token streams. Modes: `adaptive` adjusts the flush window from measured throughput, `fixed` flushes on a fixed interval, `manual` flushes only when you call `flush()` / `end()`.

### 6. Opt-in syntax extensions

```ts
import { createMarkdownEngine, container, gfm, html, math } from 'smooth-mark'

const engine = createMarkdownEngine({
  extensions: [
    gfm({ table: true, taskList: true, strikethrough: true, autolink: true }),
    math(), // $...$ / $$...$$ / \(...\) / \[...\]
    html(), // raw CommonMark HTML blocks and inline HTML
    container({ delimiter: ':::' }), // custom block containers: ::: name
  ],
})
```

| Extension         | Entry              | Syntax / options                                                                                                                               |
| ----------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| GFM               | `gfm(options?)`    | Tables, task lists, strikethrough `~~text~~`, bare URL / email autolinks. Each sub-feature can be toggled individually; all default to `true`. |
| LaTeX math        | `math(options?)`   | Inline `$...$` / `$$...$$` / `\(...\)` and block `$$...$$` / `\[...\]`. Pass `{ brackets: false }` to disable `\(...\)` and `\[...\]`.         |
| Raw HTML          | `html()`           | CommonMark HTML block types and inline tags, comments, and declarations pass through untouched. Sanitization is left to the rendering layer.   |
| Custom containers | `container(rule?)` | Custom block containers with configurable delimiter, name validation, and parameter extraction.                                                |

## Core API

| API                                   | Description                                                                                                                                                                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMarkdownEngine(options?)`      | Incremental streaming Markdown AST engine. Exposes `write(chunk)`, `end()`, `reset()`, `nodes`, `patches`, and `revision`. Options include `extensions`, `inlineUnclosed: 'literal' \| 'optimistic'`, `trackPatches`, and `decodeEntity`. |
| `createMarkdownStream(handler)`       | Zero-allocation single-pass push token stream. Handler callbacks: `open`, `close`, `text`, optional `attr` and `block(phase, token, offset)`. Exposes `write`, `end`, and `reset`.                                                        |
| `parseMarkdown(source, options?)`     | One-shot full parse returning all blocks with `closed: true`. Supports `extensions` and `decodeEntity`.                                                                                                                                   |
| `createMarkdownRenderer<T>(options)`  | Shared renderer dispatcher. Options: `renderer`, `fallback`, `combine`, `cache`. Methods: `render(nodes)`, `renderNode(node)`, `renderToString(nodes)`, `invalidate()`.                                                                   |
| `createStreamCoalescer(options)`      | Platform-agnostic chunk batching scheduler. Supports `adaptive` / `fixed` / `manual` modes, UTF-16-safe slicing, `pause` / `resume` / `end` / `reset`, and `configure`.                                                                   |
| `gfm` / `math` / `html` / `container` | Opt-in parser extensions, passed through `extensions: [...]`.                                                                                                                                                                             |

### Renderer model

`createMarkdownRenderer<T>` maps each Markdown node type to a render function returning a single value `T` (string, VNode, DOM fragment, etc.). Missing handlers fall back to `fallback`; container nodes without a handler pass through children via `combine` (or automatic string concatenation). Results are cached per node object and `version` in a `WeakMap`, so unchanged nodes reuse previous results against both static arrays and an in-place updating `engine.nodes`.

### Node model

Nodes are typed block and inline nodes (`heading`, `paragraph`, `strong`, `emphasis`, `codeBlock`, `list`, `table`, `link`, `math`, `html`, `container`, and more). Streaming nodes expose a stable `id`, a monotonically increasing `version`, and `closed`. Closed blocks are frozen and untouched by later writes, which keeps incremental DOM updates and patches cheap.

## Demos, Benchmarks & Development

- `demo/` contains browser demos: an interactive streaming playground, a node gallery, and a live benchmark page. Run `bun run dev` to open them locally.
- `benchmarks/` contains isolated benchmarks comparing full parsing vs `commonmark`, streaming vs `streaming-markdown`, and vs the `stream-markdown-parser` kernel, plus long-active-block linearity and freeze/render-cache costs. Run `bun run bench`.
- `bun run test` runs the unit test suite; `bun run check` runs lint, format, and type checks; `bun run build` builds `dist/index.js` and `dist/index.d.ts`.

## Compatibility

- Runtime: modern browsers, Node.js 20+, Bun, and edge runtimes.
- Output: pure ESM (`dist/index.js`) with bundled type declarations (`dist/index.d.ts`).
- Zero runtime dependencies; `"sideEffects": false` for tree-shaking; all syntax extensions are opt-in.

## License

[MIT](./LICENSE)
