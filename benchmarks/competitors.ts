import { GFM, parser as lezerBase } from '@lezer/markdown'
import * as commonmark from 'commonmark'
import MarkdownIt from 'markdown-it'
import MarkdownItTs from 'markdown-it-ts'
import { marked } from 'marked'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import * as smd from 'streaming-markdown'
import { unified } from 'unified'
import { container, createMarkdownEngine, gfm, html, math, parseMarkdown } from '../src/index'
import { createBenchmarkDocument, longBlockScenarios, type BenchmarkDocument } from './documents'
import { distribution, formatDuration, formatSpeedup, median, now } from './timing'

interface OneShotParser {
  readonly name: string
  readonly note: string
  readonly parse: (source: string) => void
}

interface NativeStream {
  write(chunk: string): void
  end(): void
}

interface NativeStreamer {
  readonly name: string
  readonly note: string
  readonly runs: number
  readonly create: () => NativeStream
}

interface ReparseParser {
  readonly name: string
  readonly parse: (source: string) => void
}

const extensions = [gfm(), math(), html(), container()]
const markdownIt = new MarkdownIt()
const markdownItTs = new MarkdownItTs()
const lezer = lezerBase.configure(GFM)
const commonmarkParser = new commonmark.Parser()
const remark = unified().use(remarkParse).use(remarkGfm).use(remarkMath)
const sink: smd.Renderer<undefined> = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}

const documents = [createBenchmarkDocument(10 * 1024), createBenchmarkDocument(50 * 1024)]
const chunkSizes = [4, 8, 16]
const oneShotIterations = 20

function createSmothEngine() {
  return createMarkdownEngine({ extensions })
}

const oneShotParsers: readonly OneShotParser[] = [
  {
    name: 'smoth-mark',
    note: '全功能全量解析',
    parse(source) {
      parseMarkdown(source, { extensions })
    },
  },
  { name: 'marked', note: 'lexer，无渲染', parse: (source) => void marked.lexer(source) },
  {
    name: 'markdown-it',
    note: 'parse，无渲染',
    parse: (source) => void markdownIt.parse(source, {}),
  },
  {
    name: 'markdown-it-ts',
    note: 'parse，无渲染',
    parse: (source) => void markdownItTs.parse(source, {}),
  },
  {
    name: 'remark',
    note: 'mdast（micromark + GFM + math）',
    parse: (source) => void remark.parse(source),
  },
  { name: 'lezer', note: '语法树（GFM）', parse: (source) => void lezer.parse(source) },
  {
    name: 'commonmark',
    note: 'CommonMark 参考实现',
    parse: (source) => void commonmarkParser.parse(source),
  },
]

const nativeStreamers: readonly NativeStreamer[] = [
  {
    name: 'smoth-mark',
    note: '增量解析 + 节点树 + 冻结',
    runs: 5,
    create() {
      const engine = createSmothEngine()
      return {
        write: (chunk) => engine.write(chunk),
        end: () => engine.end(),
      }
    },
  },
  {
    name: 'streaming-markdown',
    note: '极简乐观渲染器，无可复用节点树',
    runs: 5,
    create() {
      const parser = smd.parser(sink)
      return {
        write: (chunk) => smd.parser_write(parser, chunk),
        end: () => smd.parser_end(parser),
      }
    },
  },
  {
    name: 'markdown-it-ts',
    note: 'markdown-it API + 实验性流式缓冲',
    runs: 1,
    create() {
      const parser = new MarkdownItTs({ stream: true })
      parser.stream.parse('', {})
      return {
        write: (chunk) => void parser.stream.append(chunk, {}),
        end: () => {},
      }
    },
  },
]

/** 没有增量接口的竞品：AI 流式场景只能对每片累积全文重新解析。 */
const reparseParsers: readonly ReparseParser[] = [
  { name: 'marked', parse: (source) => void marked.lexer(source) },
  { name: 'markdown-it', parse: (source) => void markdownIt.parse(source, {}) },
  { name: 'remark', parse: (source) => void remark.parse(source) },
  { name: 'lezer', parse: (source) => void lezer.parse(source) },
  { name: 'commonmark', parse: (source) => void commonmarkParser.parse(source) },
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

function measureNative(
  streamer: NativeStreamer,
  source: string,
  chunkSize: number,
): { cumulative: number; perChunk: ReturnType<typeof distribution> } {
  const totals: number[] = []
  const samples: number[] = []
  for (let run = 0; run < streamer.runs; run++) {
    const stream = streamer.create()
    const start = now()
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      const begin = now()
      stream.write(source.slice(offset, offset + chunkSize))
      samples.push(now() - begin)
    }
    stream.end()
    totals.push(now() - start)
  }
  return { cumulative: median(totals), perChunk: distribution(samples) }
}

function measureReparse(
  parse: (source: string) => void,
  source: string,
  chunkSize: number,
): number {
  const start = now()
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    parse(source.slice(0, offset + chunkSize))
  }
  return now() - start
}

function formatRelative(milliseconds: number, baseline: number): string {
  return `${(milliseconds / baseline).toFixed(2)}×`
}

function report(document: BenchmarkDocument): void {
  console.log(`\n## ${document.label}（${document.sections} 小节 / ${document.bytes} 字节）`)

  const oneShot = oneShotParsers.map((parser) => ({
    name: parser.name,
    note: parser.note,
    milliseconds: measureOneShot(parser.parse, document.text),
  }))
  const smothOneShot = oneShot[0]?.milliseconds ?? 0
  console.log('\n### 全量解析（中位数；耗时比 = 对方 / smoth-mark，>1 更慢）')
  console.log('  解析器            耗时        耗时比   说明')
  for (const result of oneShot) {
    console.log(
      `  ${result.name.padEnd(16)} ${formatDuration(result.milliseconds).padStart(10)}` +
        `  ${formatRelative(result.milliseconds, smothOneShot).padStart(7)}  ${result.note}`,
    )
  }

  console.log('\n### 原生流式（累计耗时；逐片 p50 / p95）')
  for (const chunkSize of chunkSizes) {
    console.log(`  ${`${chunkSize} 字符`.padEnd(8)}`)
    for (const streamer of nativeStreamers) {
      const result = measureNative(streamer, document.text, chunkSize)
      console.log(
        `    ${streamer.name.padEnd(18)} 累计 ${formatDuration(result.cumulative).padStart(10)}` +
          `；p50 ${formatDuration(result.perChunk.p50)} / p95 ${formatDuration(result.perChunk.p95)}` +
          `  ${streamer.note}`,
      )
    }
  }
}

console.log('smoth-mark 扩展竞品对比（同机、全功能文档）')
console.log(
  '说明：marked / markdown-it / remark / lezer / commonmark 没有原生增量接口，流式对比按每片累积全文重新解析。',
)
for (const document of documents) report(document)

console.log('\n## 无增量接口竞品的流式重解析（10 KB，单次运行）')
const baseDocument = documents[0]
if (baseDocument !== undefined) {
  const smothReference = nativeStreamers[0]
  if (smothReference === undefined) throw new Error('缺少 smoth-mark 基准')
  const smothByChunk = new Map(
    chunkSizes.map((chunkSize) => [
      chunkSize,
      measureNative(smothReference, baseDocument.text, chunkSize).cumulative,
    ]),
  )
  let allLead = true
  for (const chunkSize of chunkSizes) {
    const smothMilliseconds = smothByChunk.get(chunkSize) ?? 0
    const parts = reparseParsers.map((parser) => {
      const milliseconds = measureReparse(parser.parse, baseDocument.text, chunkSize)
      const speedup = smothMilliseconds === 0 ? Infinity : milliseconds / smothMilliseconds
      allLead = allLead && speedup >= 8
      return `${parser.name} ${formatDuration(milliseconds)}（${formatSpeedup(milliseconds, smothMilliseconds)}）`
    })
    console.log(
      `  ${`${chunkSize} 字符`.padEnd(8)} smoth-mark ${formatDuration(smothMilliseconds)}；${parts.join('；')}`,
    )
  }
  console.log(`smoth-mark 对全部无增量竞品 ≥8× 领先：${allLead ? 'PASS' : 'FAIL'}`)
}

console.log('\n## 长活跃块（16 字符分片，累计与最慢单片取多次运行中位数）')
console.log('说明：单元不断追加进同一个未闭合块，线性引擎 2N/N 耗时比应为 2，二次方为 4–6。')
const longBlockSmoth = nativeStreamers.find((streamer) => streamer.name === 'smoth-mark')
const longBlockSmd = nativeStreamers.find((streamer) => streamer.name === 'streaming-markdown')
if (longBlockSmoth === undefined || longBlockSmd === undefined) throw new Error('缺少流式竞品基准')
// streaming-markdown 不识别自定义容器语法，仅对它支持的形态输出其耗时。
const smdSupportedNames = new Set(['长围栏代码块', '长平铺列表', '长自然段落'])
let longBlockPassed = true
for (const scenario of longBlockScenarios) {
  const base = scenario.units
  const smallText = scenario.build(base)
  const largeText = scenario.build(base * 2)
  const smothSmall = measureNative(longBlockSmoth, smallText, 16)
  const smothLarge = measureNative(longBlockSmoth, largeText, 16)
  const growth = smothLarge.cumulative / smothSmall.cumulative
  const linear = growth <= 3
  longBlockPassed = longBlockPassed && linear
  console.log(
    `\n### ${scenario.name}（${base} → ${base * 2} ${scenario.unit}，` +
      `${Math.round(smallText.length / 1024)} KB → ${Math.round(largeText.length / 1024)} KB）`,
  )
  console.log(
    `  ${'smoth-mark'.padEnd(18)} ${base} 累计 ${formatDuration(smothSmall.cumulative)}` +
      `（最慢单片 ${formatDuration(smothSmall.perChunk.max)}）` +
      ` → ${base * 2} 累计 ${formatDuration(smothLarge.cumulative)}` +
      `（最慢单片 ${formatDuration(smothLarge.perChunk.max)}）；` +
      `2N/N 耗时比 ${formatRelative(smothLarge.cumulative, smothSmall.cumulative)}；${linear ? 'PASS' : 'FAIL'}`,
  )
  if (smdSupportedNames.has(scenario.name)) {
    const smdSmall = measureNative(longBlockSmd, smallText, 16)
    const smdLarge = measureNative(longBlockSmd, largeText, 16)
    console.log(
      `  ${'streaming-markdown'.padEnd(18)} ${base} 累计 ${formatDuration(smdSmall.cumulative)}` +
        ` → ${base * 2} 累计 ${formatDuration(smdLarge.cumulative)}；` +
        `smoth-mark/streaming-markdown ${formatRelative(smothSmall.cumulative, smdSmall.cumulative)}` +
        ` → ${formatRelative(smothLarge.cumulative, smdLarge.cumulative)}`,
    )
  }
}
console.log('')
console.log(`长活跃块全部场景 2N/N 耗时比 ≤ 3：${longBlockPassed ? 'PASS' : 'FAIL'}`)

console.log('\n## 能力边界（影响可比性）')
console.log(
  '- smoth-mark：全功能（CommonMark + GFM + math + HTML + container），稳定节点树、闭合冻结、泛型 Renderer。',
)
console.log(
  '- streaming-markdown：极简乐观 HTML/DOM 渲染，无节点树、无闭合状态，GFM 自动链接等覆盖有限。',
)
console.log(
  '- markdown-it-ts：markdown-it API + 实验性流式/分块缓冲；流式统计含其内部全量/分块策略。',
)
console.log(
  '- marked / markdown-it / remark / lezer / commonmark：全量解析；流式对比按每片重解析累积全文。',
)
