import MarkdownIt from 'markdown-it'
import { marked } from 'marked'
import { container, createMarkdownEngine, gfm, html, math, parseMarkdown } from '../src/index'
import { createBenchmarkDocument, type BenchmarkDocument } from './documents'
import { runFreezeBenchmark } from './freeze'
import { distribution, formatDuration, formatSpeedup, median, now } from './timing'

interface StreamingResult {
  readonly chunkSize: number
  readonly chunks: number
  readonly cumulativeMilliseconds: number
  readonly perChunk: ReturnType<typeof distribution>
  readonly markedMilliseconds: number
  readonly markdownItMilliseconds: number
}

const extensions = [gfm(), math(), html(), container()]
const markdownIt = new MarkdownIt()
const documents = [createBenchmarkDocument(10 * 1024), createBenchmarkDocument(50 * 1024)]
const chunkSizes = [4, 8, 16]
const oneShotIterations = 20
const streamingRuns = 5

const markedParser = (source: string): void => {
  marked.lexer(source)
}

const markdownItParser = (source: string): void => {
  markdownIt.parse(source, {})
}

function createEngine() {
  return createMarkdownEngine({ extensions })
}

const parsers: readonly { name: string; parse: (source: string) => void }[] = [
  {
    name: 'smoth-mark',
    parse(source) {
      parseMarkdown(source, { extensions })
    },
  },
  { name: 'marked', parse: markedParser },
  { name: 'markdown-it', parse: markdownItParser },
]

function measureOneShot(parse: (source: string) => void, source: string): number {
  for (let index = 0; index < 10; index++) parse(source)
  const samples: number[] = []
  for (let index = 0; index < oneShotIterations; index++) {
    const start = now()
    parse(source)
    samples.push(now() - start)
  }
  return median(samples)
}

function measureStreaming(source: string, chunkSize: number): StreamingResult {
  const samples: number[] = []
  const totals: number[] = []
  const chunks = Math.ceil(source.length / chunkSize)
  for (let run = 0; run < streamingRuns; run++) {
    const engine = createEngine()
    const start = now()
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      const begin = now()
      engine.write(source.slice(offset, offset + chunkSize))
      samples.push(now() - begin)
    }
    engine.end()
    totals.push(now() - start)
  }
  return {
    chunkSize,
    chunks,
    cumulativeMilliseconds: median(totals),
    perChunk: distribution(samples),
    markedMilliseconds: measureReparseStreaming(source, chunkSize, markedParser),
    markdownItMilliseconds: measureReparseStreaming(source, chunkSize, markdownItParser),
  }
}

/**
 * marked / markdown-it 没有增量接口，AI 流式场景只能对每片累积全文重新解析。
 * 这里按相同分片逐次解析累积前缀，得到同口径的流式累计耗时。
 */
function measureReparseStreaming(
  source: string,
  chunkSize: number,
  parse: (source: string) => void,
): number {
  const start = now()
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    parse(source.slice(0, offset + chunkSize))
  }
  return now() - start
}

function report(document: BenchmarkDocument): boolean {
  console.log(`\n## ${document.label}（${document.sections} 小节 / ${document.bytes} 字节）`)
  console.log('一次性全量解析（中位数）：')
  const oneShot = parsers.map((parser) => ({
    name: parser.name,
    milliseconds: measureOneShot(parser.parse, document.text),
  }))
  const baseline = oneShot[0]?.milliseconds ?? 0
  for (const result of oneShot) {
    let relative = ''
    if (result.name !== 'smoth-mark') {
      const ratio = result.milliseconds / baseline
      relative =
        ratio >= 1
          ? `，smoth-mark 领先 ${formatSpeedup(result.milliseconds, baseline)}`
          : `，smoth-mark 慢 ${(1 / ratio).toFixed(1)}×`
    }
    console.log(`  ${result.name.padEnd(12)} ${formatDuration(result.milliseconds)}${relative}`)
  }

  const streaming = chunkSizes.map((size) => measureStreaming(document.text, size))
  console.log(
    `分片流式（smoth-mark 累计取 ${streamingRuns} 次运行中位数；对标库无增量接口，按每片重新解析累积全文，单次运行）：`,
  )
  let passed = true
  for (const result of streaming) {
    const vsMarked = result.markedMilliseconds / result.cumulativeMilliseconds
    const vsMarkdownIt = result.markdownItMilliseconds / result.cumulativeMilliseconds
    passed = passed && vsMarked >= 10 && vsMarkdownIt >= 10
    console.log(
      `  ${`${result.chunkSize} 字符`.padEnd(8)} 累计 ${formatDuration(result.cumulativeMilliseconds)}` +
        `；单片 p50 ${formatDuration(result.perChunk.p50)} / p95 ${formatDuration(result.perChunk.p95)}` +
        ` / max ${formatDuration(result.perChunk.max)}（${result.chunks} 片）` +
        `；marked ${formatDuration(result.markedMilliseconds)}（${formatSpeedup(result.markedMilliseconds, result.cumulativeMilliseconds)}）` +
        ` / markdown-it ${formatDuration(result.markdownItMilliseconds)}（${formatSpeedup(result.markdownItMilliseconds, result.cumulativeMilliseconds)}）`,
    )
  }
  console.log(`流式累计 ≥10× 领先 marked 与 markdown-it：${passed ? 'PASS' : 'FAIL'}`)
  return passed
}

interface RenderResult {
  readonly callsPerWrite: number
  readonly p50: number
}

/** 验证渲染缓存：写入活跃尾部时，已闭合文档不应产生额外的渲染函数调用。 */
function measureRender(bytes: number): RenderResult {
  const document = createBenchmarkDocument(bytes)
  let calls = 0
  const engine = createMarkdownEngine({
    extensions,
    renderer: {
      text: (node) => {
        calls++
        return [node.value]
      },
    },
  })
  engine.write(document.text)
  engine.end()
  engine.render()

  const before = calls
  const samples: number[] = []
  for (let index = 0; index < 200; index++) {
    const start = now()
    engine.write('x')
    for (const node of engine.changes) engine.renderNode(node)
    samples.push(now() - start)
  }
  return { callsPerWrite: (calls - before) / 200, p50: median(samples) }
}

function runRenderBenchmark(): boolean {
  console.log('\n## 渲染缓存随文档增长')
  const small = measureRender(10 * 1024)
  const large = measureRender(50 * 1024)
  const passed = small.callsPerWrite === large.callsPerWrite
  console.log(
    `- 10 KB → 50 KB：每次写入渲染函数调用 ${small.callsPerWrite} → ${large.callsPerWrite}；` +
      `p50 ${formatDuration(small.p50)} → ${formatDuration(large.p50)}；${passed ? 'PASS' : 'FAIL'}`,
  )
  return passed
}

console.log('smoth-mark 性能基准（基础 + GFM + 数学 + HTML + 自定义容器）')
const performancePassed = documents.every((document) => report(document))
const freezePassed = runFreezeBenchmark()
const renderPassed = runRenderBenchmark()

console.log('')
console.log(
  `性能基准：${performancePassed ? 'PASS' : 'FAIL'}；冻结复杂度：${freezePassed ? 'PASS' : 'FAIL'}；渲染缓存：${renderPassed ? 'PASS' : 'FAIL'}`,
)
if (!performancePassed || !freezePassed || !renderPassed) {
  throw new Error(
    '性能基准未通过：流式累计需 ≥10× 领先，闭合后单次 write 需重算节点数恒定且 p50 耗时比 ≤ 3，渲染调用不得随已闭合长度增长',
  )
}
