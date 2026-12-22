# smooth-mark

超轻量、零运行时依赖、框架无关的流式与全量 Markdown 解析及渲染分发引擎。

- **双层流式架构**：
  - `createMarkdownEngine`：增量 AST 引擎，只重算活跃尾块、闭合节点冻结并保留稳定 `id` / `version`，同步输出结构化 `patches` 与单调 `revision`，适合 React / Vue / Solid / Svelte 与增量 DOM 适配器。
  - `createMarkdownStream`：底层零分配、单遍乐观 push 事件流，与 AST 引擎完全隔离，适合极致吞吐直出与零 AST 块级虚拟化。
- **一次性全量解析**：`parseMarkdown` 无流式调度与对账开销，全部节点直接闭合。
- **共享渲染分发器**：`createMarkdownRenderer` 统一承接流式与全量节点树渲染，支持单值分发、类型收窄、`fallback`、`combine`、按节点与版本缓存以及零中间数组 `renderToString`。
- **平台无关合批调度器**：`createStreamCoalescer` 聚合高频小分片，支持 `adaptive` / `fixed` / `manual` 模式与 UTF-16 安全预算切片。
- **按需可选语法与 Tree-shaking**：GFM（`gfm`）、LaTeX 数学（`math`）、原始 HTML（`html`）、自定义容器（`container`）均默认不启用，经 `"sideEffects": false` 由打包器自动移除未使用代码。

## 安装

```bash
bun add smooth-mark
# 或
npm install smooth-mark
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
import { createMarkdownRenderer, gfm, parseMarkdown } from 'smooth-mark'

const nodes = parseMarkdown('# Title\n\n~~old~~ **new**', {
  extensions: [gfm({ autolink: false })],
})

const renderer = createMarkdownRenderer<string>({
  renderer: { text: (node) => node.value },
})

console.log(renderer.render(nodes))
```

### 3. 消费增量补丁（`StreamPatch`）

```ts
import { createMarkdownEngine } from 'smooth-mark'

const engine = createMarkdownEngine() // 不需要补丁时可传 trackPatches: false

engine.write('Hello')
for (const patch of engine.patches) {
  console.log(patch)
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

## 许可证

MIT
