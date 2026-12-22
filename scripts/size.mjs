import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const entry = join(dist, 'index.js')

/** 性能绝对优先于体积：保留 tree-shaking 隔离与单调递增校验，体积仅设宽松防爆上限。 */
const parseBudget = 16 * 1024
const rendererBudget = 3 * 1024
const baseBudget = 25 * 1024
const gfmBudget = 28 * 1024
const fullBudget = 32 * 1024
const eventStreamBudget = 10 * 1024
const coalescerBudget = 8 * 1024
const packageBudget = 80 * 1024

/** 事件流消费者产物中出现以下 AST 引擎独有标记即说明未隔离成功。 */
const astEngineMarkers = ['thematicBreak', 'codeBlock', 'codeSpan', 'listItem']

/** 渲染器独有的错误字符串标记；纯解析/引擎消费者产物中出现即说明未解耦成功。 */
const rendererMarker = 'No renderer or fallback'

/** 可选语法实现独有的字符串标记；消费者基础产物中出现即说明未被摇掉。 */
const optionalMarkers = {
  gfm: 'http://',
  html: '<![CDATA[',
  container: ':::',
}

/** 数学模块独有：精确的 `$` 字符串字面量。 */
const quotedDollar = new RegExp('(["\'`])\\$\\1')

const fixtures = {
  parse: `
import { parseMarkdown } from ${JSON.stringify(entry)}
const nodes = parseMarkdown('# hi\\n\\nbody')
if (nodes.length === 0) throw new Error('empty')
`,
  renderer: `
import { createMarkdownRenderer } from ${JSON.stringify(entry)}
const renderer = createMarkdownRenderer({ renderer: { text: (n) => n.value } })
if (renderer.renderToString([]) !== '') throw new Error('non-empty')
`,
  base: `
import { createMarkdownEngine } from ${JSON.stringify(entry)}
const engine = createMarkdownEngine()
engine.write('# hi\\n\\nbody')
engine.end()
if (engine.nodes.length === 0) throw new Error('empty')
`,
  gfm: `
import { createMarkdownEngine, gfm } from ${JSON.stringify(entry)}
const engine = createMarkdownEngine({ extensions: [gfm()] })
engine.write('~~x~~ https://example.com')
engine.end()
if (engine.nodes.length === 0) throw new Error('empty')
`,
  all: `
import { createMarkdownEngine, gfm, math, html, container } from ${JSON.stringify(entry)}
const engine = createMarkdownEngine({ extensions: [gfm(), math(), html(), container()] })
engine.write('# hi\\n\\n$$x$$\\n\\n<div>x</div>\\n\\n::: note\\nbody\\n:::')
engine.end()
if (engine.nodes.length === 0) throw new Error('empty')
`,
  eventStream: `
import { createMarkdownStream, StreamToken, StreamAttr } from ${JSON.stringify(entry)}
let count = 0
const stream = createMarkdownStream({
  open(t) { if (t === StreamToken.Paragraph) count++ },
  close() {},
  text() {},
  attr(a) { if (a === StreamAttr.Href) count++ },
})
stream.write('# hi\\n\\n[a](https://example.com)')
stream.end()
if (count === 0) throw new Error('empty')
`,
  coalescer: `
import { createStreamCoalescer } from ${JSON.stringify(entry)}
let out = ''
const coalescer = createStreamCoalescer({
  mode: 'manual',
  onFlush(chunk) { out += chunk },
})
coalescer.push('# hi\\n\\nbody')
coalescer.flush()
coalescer.end()
if (out.length === 0) throw new Error('empty')
`,
}

function format(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`
}

async function bundleFixture(directory, name, source) {
  const entryPath = join(directory, `${name}.js`)
  const outdir = join(directory, `out-${name}`)
  writeFileSync(entryPath, source)
  const result = await Bun.build({
    entrypoints: [entryPath],
    outdir,
    target: 'browser',
    minify: true,
    sourcemap: 'none',
  })
  if (!result.success) {
    throw new Error(`消费者 ${name} 产物构建失败：${result.logs.join('\n')}`)
  }
  const output = readFileSync(join(outdir, `${name}.js`))
  return {
    name,
    raw: output.byteLength,
    gzip: gzipSync(output, { level: 9 }).byteLength,
    source: output.toString('utf8'),
  }
}

if (!(await Bun.file(entry).exists())) {
  console.error('dist 中没有 JS 产物，请先运行 vp pack')
  process.exit(1)
}

const directory = mkdtempSync(join(tmpdir(), 'smooth-mark-size-'))
try {
  const results = {}
  for (const [name, source] of Object.entries(fixtures)) {
    results[name] = await bundleFixture(directory, name, source)
  }

  const published = gzipSync(readFileSync(entry), { level: 9 }).byteLength
  const { parse, renderer, base, gfm, all, eventStream, coalescer } = results
  console.log('消费者 tree-shaken 产物（Bun/esbuild 浏览器构建）：')
  for (const result of [parse, renderer, base, gfm, all, eventStream, coalescer]) {
    console.log(
      `  ${result.name.padEnd(11)} ${format(result.gzip).padStart(8)} gzip（${format(result.raw)} raw）`,
    )
  }
  console.log(`发布产物 dist/index.js：${format(published)} gzip`)

  const leaked = Object.entries(optionalMarkers).filter(([, marker]) =>
    base.source.includes(marker),
  )
  if (quotedDollar.test(base.source)) leaked.push(['math', '$'])
  if (leaked.length > 0) {
    console.error(`基础消费者产物包含可选语法标记：${leaked.map(([name]) => name).join('、')}`)
    process.exit(1)
  }
  if (base.source.includes(rendererMarker)) {
    console.error('流式引擎消费者产物混入渲染器实现')
    process.exit(1)
  }
  if (parse.source.includes(rendererMarker)) {
    console.error('全量解析消费者产物混入渲染器实现')
    process.exit(1)
  }
  const coalescerLeaked = Object.entries(optionalMarkers)
    .filter(([, marker]) => coalescer.source.includes(marker))
    .map(([name]) => name)
  if (quotedDollar.test(coalescer.source)) coalescerLeaked.push('math')
  if (coalescerLeaked.length > 0) {
    console.error(`合批器消费者产物包含可选语法标记：${coalescerLeaked.join('、')}`)
    process.exit(1)
  }
  const astLeaked = astEngineMarkers.filter((marker) => eventStream.source.includes(marker))
  if (astLeaked.length > 0) {
    console.error(`事件流消费者产物混入 AST 引擎标记：${astLeaked.join('、')}`)
    process.exit(1)
  }
  const coalescerAstLeaked = astEngineMarkers.filter((marker) => coalescer.source.includes(marker))
  if (coalescerAstLeaked.length > 0) {
    console.error(`合批器消费者产物混入 AST 引擎标记：${coalescerAstLeaked.join('、')}`)
    process.exit(1)
  }
  const parserMarkers = ['thematicBreak', 'listItem', 'hellip', 'appendText']
  const rendererAstLeaked = parserMarkers.filter((marker) => renderer.source.includes(marker))
  if (rendererAstLeaked.length > 0) {
    console.error(`渲染器消费者产物混入解析器标记：${rendererAstLeaked.join('、')}`)
    process.exit(1)
  }
  if (!(parse.gzip < base.gzip && base.gzip < gfm.gzip && gfm.gzip < all.gzip)) {
    console.error('消费者产物未按功能规模递增')
    process.exit(1)
  }
  const budgets = [
    ['全量', parse.gzip, parseBudget],
    ['渲染器', renderer.gzip, rendererBudget],
    ['基础', base.gzip, baseBudget],
    ['GFM', gfm.gzip, gfmBudget],
    ['全功能', all.gzip, fullBudget],
    ['事件流', eventStream.gzip, eventStreamBudget],
    ['合批器', coalescer.gzip, coalescerBudget],
  ]
  for (const [label, size, budget] of budgets) {
    if (size > budget) {
      console.error(`${label}消费者产物 ${format(size)} gzip 超过预算 ${format(budget)}`)
      process.exit(1)
    }
  }
  if (published > packageBudget) {
    console.error(`发布产物 ${format(published)} gzip 超过预算 ${format(packageBudget)}`)
    process.exit(1)
  }
  console.log(
    `产物满足预算：全量 ${format(parseBudget)}、渲染器 ${format(rendererBudget)}、基础 ${format(baseBudget)}、GFM ${format(gfmBudget)}、全功能 ${format(fullBudget)}、事件流 ${format(eventStreamBudget)}、合批器 ${format(coalescerBudget)}、发布 ${format(packageBudget)} gzip`,
  )
} finally {
  rmSync(directory, { recursive: true, force: true })
}
