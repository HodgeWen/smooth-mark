import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const entry = join(dist, 'index.js')

/** 预算 = 体积硬性线（基线 + 1 KB）：核心 ≤19.02、GFM ≤20.98、全功能 ≤23.66、发布产物 ≤22.70 KB gzip。 */
const baseBudget = 19.02 * 1024
const gfmBudget = 20.98 * 1024
const fullBudget = 23.66 * 1024
const packageBudget = 22.7 * 1024

/** 可选语法实现独有的字符串标记；消费者基础产物中出现即说明未被摇掉。 */
const optionalMarkers = {
  gfm: 'http://',
  html: '<![CDATA[',
  container: ':::',
}

/** 数学模块独有：精确的 `$` 字符串字面量。 */
const quotedDollar = new RegExp('(["\'`])\\$\\1')

const fixtures = {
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

const directory = mkdtempSync(join(tmpdir(), 'smoth-mark-size-'))
try {
  const results = {}
  for (const [name, source] of Object.entries(fixtures)) {
    results[name] = await bundleFixture(directory, name, source)
  }

  const published = gzipSync(readFileSync(entry), { level: 9 }).byteLength
  const { base, gfm, all } = results
  console.log('消费者 tree-shaken 产物（Bun/esbuild 浏览器构建）：')
  for (const result of [base, gfm, all]) {
    console.log(
      `  ${result.name.padEnd(5)} ${format(result.gzip).padStart(8)} gzip（${format(result.raw)} raw）`,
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
  if (!(base.gzip < gfm.gzip && gfm.gzip < all.gzip)) {
    console.error('消费者产物未按语法规模递增')
    process.exit(1)
  }
  const budgets = [
    ['基础', base.gzip, baseBudget],
    ['GFM', gfm.gzip, gfmBudget],
    ['全功能', all.gzip, fullBudget],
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
    `产物满足预算：基础 ${format(baseBudget)}、GFM ${format(gfmBudget)}、全功能 ${format(fullBudget)}、发布 ${format(packageBudget)} gzip`,
  )
} finally {
  rmSync(directory, { recursive: true, force: true })
}
