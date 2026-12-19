import * as commonmark from 'commonmark'
import * as smd from 'streaming-markdown'
import {
  container,
  createMarkdownEngine,
  createMarkdownStream,
  gfm,
  html,
  math,
  parseMarkdown,
  type MarkdownStreamHandler,
} from '../src/index'
import { createBenchmarkDocument, longBlockScenarios, type BenchmarkDocument } from './documents'
import { createSmdHtmlRenderer, createSmothHtmlHandler, renderBlocksToHtml } from './html-render'
import { formatDuration, formatSpeedup, median, now, percentile } from './timing'

interface CompetitorTask {
  readonly name: string
  readonly run: () => void
  readonly iterations?: number
}

interface SteadyOptions {
  readonly minWarmMs: number
  readonly maxWarmMs: number
  readonly minWarmRuns: number
  readonly rounds: number
  readonly windowSize?: number
  readonly tolerance?: number
}

interface StreamTiming {
  readonly cumulative: number
  readonly maxChunk: number
}

const extensions = [gfm(), math(), html(), container()]
const commonmarkParser = new commonmark.Parser()
const commonmarkRenderer = new commonmark.HtmlRenderer()

const smothNoop: MarkdownStreamHandler = {
  open() {},
  close() {},
  text() {},
  attr() {},
}

const smdNoop: smd.Renderer<undefined> = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}

const documents = [createBenchmarkDocument(10 * 1024), createBenchmarkDocument(50 * 1024)]
const chunkSizes = [4, 8, 16] as const

const oneShotSteady: SteadyOptions = {
  minWarmMs: 200,
  maxWarmMs: 2000,
  minWarmRuns: 20,
  rounds: 31,
}

const streamSteady: SteadyOptions = {
  minWarmMs: 120,
  maxWarmMs: 2000,
  minWarmRuns: 15,
  rounds: 25,
}

const longBlockSteady: SteadyOptions = {
  minWarmMs: 120,
  maxWarmMs: 1200,
  minWarmRuns: 10,
  rounds: 7,
}

let blackhole = 0

/** 自适应预热至稳态后交替轮转多轮采样，对齐 compare.ts 的 FTL 稳态口径。 */
function measureAlternatingSteady(
  tasks: readonly CompetitorTask[],
  options: SteadyOptions,
): number[] {
  const windowSize = options.windowSize ?? 10
  const tolerance = options.tolerance ?? 0.05
  const count = tasks.length

  for (const task of tasks) {
    const iterations = task.iterations ?? 1
    const history: number[] = []
    const warmStart = now()
    while (true) {
      const iterStart = now()
      task.run()
      history.push((now() - iterStart) / iterations)
      const elapsed = now() - warmStart
      if (elapsed >= options.maxWarmMs) break
      if (
        elapsed >= options.minWarmMs &&
        history.length >= Math.max(windowSize * 2, options.minWarmRuns)
      ) {
        const recent = median(history.slice(-windowSize))
        const older = median(history.slice(-windowSize * 2, -windowSize))
        if (older > 0 && Math.abs(recent - older) / older < tolerance) break
      }
    }
  }

  const samples: number[][] = Array.from({ length: count }, () => [])
  for (let round = 0; round < options.rounds; round++) {
    for (let offset = 0; offset < count; offset++) {
      const index = (round + offset) % count
      const task = tasks[index]!
      const start = now()
      task.run()
      samples[index]!.push((now() - start) / (task.iterations ?? 1))
    }
  }
  return samples.map((series) => median(series))
}

function measureStreamWithMaxChunk(
  runWrite: (chunk: string) => void,
  runEnd: () => void,
  source: string,
  chunkSize: number,
  reset: () => void,
): StreamTiming {
  const warmStart = now()
  let warmRuns = 0
  while (warmRuns < 6 || (warmRuns < 20 && now() - warmStart < 120)) {
    reset()
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      runWrite(source.slice(offset, offset + chunkSize))
    }
    runEnd()
    warmRuns++
    if (now() - warmStart >= 800) break
  }

  const totals: number[] = []
  const maxChunks: number[] = []
  for (let round = 0; round < 5; round++) {
    reset()
    let maxChunk = 0
    const start = now()
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      const chunkStart = now()
      runWrite(source.slice(offset, offset + chunkSize))
      const elapsed = now() - chunkStart
      if (elapsed > maxChunk) maxChunk = elapsed
    }
    runEnd()
    totals.push(now() - start)
    maxChunks.push(maxChunk)
  }
  return {
    cumulative: median(totals),
    maxChunk: percentile(
      [...maxChunks].sort((a, b) => a - b),
      0.5,
    ),
  }
}

function formatRatio(other: number, smoth: number): string {
  if (smoth === 0) return '∞'
  return `${(other / smoth).toFixed(2)}×`
}

function mark(passed: boolean): string {
  return passed ? 'PASS' : 'FAIL'
}

const smothHtmlHandler = createSmothHtmlHandler()
const smdHtmlRenderer = createSmdHtmlRenderer()

function runOneShotTrack(document: BenchmarkDocument): boolean {
  const text = document.text
  const batch = document.bytes > 20 * 1024 ? 4 : 12
  console.log(`\n### 全量解析（${document.label}，${document.bytes} 字节，批内 ${batch} 次均摊）`)

  const [smothCore, cmCore] = measureAlternatingSteady(
    [
      {
        name: 'smoth-mark',
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += parseMarkdown(text, { extensions }).length
          }
        },
      },
      {
        name: 'commonmark',
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += commonmarkParser.parse(text).firstChild ? 1 : 0
          }
        },
      },
    ],
    oneShotSteady,
  ) as [number, number]
  const corePass = smothCore < cmCore
  console.log(
    `  纯核心解析       smoth-mark ${formatDuration(smothCore).padStart(10)}` +
      ` vs commonmark ${formatDuration(cmCore).padStart(10)}` +
      `（${formatRatio(cmCore, smothCore)} / ${formatSpeedup(cmCore, smothCore)}） ${mark(corePass)}`,
  )

  const [smothHtml, cmHtml] = measureAlternatingSteady(
    [
      {
        name: 'smoth-mark',
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += renderBlocksToHtml(parseMarkdown(text, { extensions })).length
          }
        },
      },
      {
        name: 'commonmark',
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += commonmarkRenderer.render(commonmarkParser.parse(text)).length
          }
        },
      },
    ],
    oneShotSteady,
  ) as [number, number]
  const htmlPass = smothHtml < cmHtml
  console.log(
    `  HTML 端到端      smoth-mark ${formatDuration(smothHtml).padStart(10)}` +
      ` vs commonmark ${formatDuration(cmHtml).padStart(10)}` +
      `（${formatRatio(cmHtml, smothHtml)} / ${formatSpeedup(cmHtml, smothHtml)}） ${mark(htmlPass)}`,
  )

  return corePass && htmlPass
}

function runStreamingTrack(document: BenchmarkDocument): boolean {
  console.log(`\n### 流式解析（${document.label}，${document.bytes} 字节）`)
  const text = document.text
  let allPass = true

  for (const chunkSize of chunkSizes) {
    const chunks = Math.ceil(text.length / chunkSize)
    const [smothPure, smdPure, engineRef] = measureAlternatingSteady(
      [
        {
          name: 'smoth-mark-stream',
          run() {
            const stream = createMarkdownStream(smothNoop)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              stream.write(text.slice(offset, offset + chunkSize))
            }
            stream.end()
          },
        },
        {
          name: 'streaming-markdown',
          run() {
            const parser = smd.parser(smdNoop)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              smd.parser_write(parser, text.slice(offset, offset + chunkSize))
            }
            smd.parser_end(parser)
          },
        },
        {
          name: 'smoth-mark-engine',
          run() {
            const engine = createMarkdownEngine({ extensions })
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              engine.write(text.slice(offset, offset + chunkSize))
            }
            engine.end()
            blackhole += engine.nodes.length
          },
        },
      ],
      streamSteady,
    ) as [number, number, number]
    const purePass = smothPure < smdPure
    allPass = allPass && purePass

    const [smothHtml, smdHtml] = measureAlternatingSteady(
      [
        {
          name: 'smoth-mark-stream',
          run() {
            smothHtmlHandler.reset()
            const stream = createMarkdownStream(smothHtmlHandler)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              stream.write(text.slice(offset, offset + chunkSize))
            }
            stream.end()
            blackhole += smothHtmlHandler.getHtml().length
          },
        },
        {
          name: 'streaming-markdown',
          run() {
            smdHtmlRenderer.reset()
            const parser = smd.parser(smdHtmlRenderer)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              smd.parser_write(parser, text.slice(offset, offset + chunkSize))
            }
            smd.parser_end(parser)
            blackhole += smdHtmlRenderer.getHtml().length
          },
        },
      ],
      streamSteady,
    ) as [number, number]
    const htmlPass = smothHtml < smdHtml
    allPass = allPass && htmlPass

    console.log(`  ${chunkSize} 字符（${chunks} 片）`)
    console.log(
      `    纯事件流       smoth-mark ${formatDuration(smothPure).padStart(10)}` +
        ` vs streaming-markdown ${formatDuration(smdPure).padStart(10)}` +
        `（${formatRatio(smdPure, smothPure)}） ${mark(purePass)}` +
        `  | engine 参考 ${formatDuration(engineRef)}`,
    )
    console.log(
      `    HTML 端到端    smoth-mark ${formatDuration(smothHtml).padStart(10)}` +
        ` vs streaming-markdown ${formatDuration(smdHtml).padStart(10)}` +
        `（${formatRatio(smdHtml, smothHtml)}） ${mark(htmlPass)}`,
    )
  }

  return allPass
}

function runLongBlockTrack(): {
  enginePass: boolean
  streamLinearPass: boolean
  streamVsSmdPass: boolean
} {
  console.log('\n## 赛道 3：长活跃块（16 字符分片，N → 2N 交替稳态中位数）')
  console.log('说明：单元持续追加进同一个未闭合块，线性引擎 2N/N 耗时比应接近 2（门禁 ≤ 3）。')

  // streaming-markdown 不识别自定义容器语法，仅在其支持的 3 个场景做快慢判定。
  const smdSupportedNames = new Set(['长围栏代码块', '长平铺列表', '长自然段落'])
  let enginePass = true
  let streamLinearPass = true
  let streamVsSmdPass = true

  for (const scenario of longBlockScenarios) {
    const base = scenario.units
    const smallText = scenario.build(base)
    const largeText = scenario.build(base * 2)

    let activeEngine = createMarkdownEngine({ extensions })
    const engSmall = measureStreamWithMaxChunk(
      (chunk) => activeEngine.write(chunk),
      () => activeEngine.end(),
      smallText,
      16,
      () => {
        activeEngine = createMarkdownEngine({ extensions })
      },
    )
    const engLarge = measureStreamWithMaxChunk(
      (chunk) => activeEngine.write(chunk),
      () => activeEngine.end(),
      largeText,
      16,
      () => {
        activeEngine = createMarkdownEngine({ extensions })
      },
    )
    const engGrowth = engLarge.cumulative / engSmall.cumulative
    const thisEnginePass = engGrowth <= 3
    enginePass = enginePass && thisEnginePass

    const supportsSmd = smdSupportedNames.has(scenario.name)
    const smallTasks: CompetitorTask[] = [
      {
        name: 'smoth-mark-stream',
        run() {
          const stream = createMarkdownStream(smothNoop)
          for (let offset = 0; offset < smallText.length; offset += 16) {
            stream.write(smallText.slice(offset, offset + 16))
          }
          stream.end()
        },
      },
    ]
    const largeTasks: CompetitorTask[] = [
      {
        name: 'smoth-mark-stream',
        run() {
          const stream = createMarkdownStream(smothNoop)
          for (let offset = 0; offset < largeText.length; offset += 16) {
            stream.write(largeText.slice(offset, offset + 16))
          }
          stream.end()
        },
      },
    ]
    if (supportsSmd) {
      smallTasks.push({
        name: 'streaming-markdown',
        run() {
          const parser = smd.parser(smdNoop)
          for (let offset = 0; offset < smallText.length; offset += 16) {
            smd.parser_write(parser, smallText.slice(offset, offset + 16))
          }
          smd.parser_end(parser)
        },
      })
      largeTasks.push({
        name: 'streaming-markdown',
        run() {
          const parser = smd.parser(smdNoop)
          for (let offset = 0; offset < largeText.length; offset += 16) {
            smd.parser_write(parser, largeText.slice(offset, offset + 16))
          }
          smd.parser_end(parser)
        },
      })
    }

    const smallMedians = measureAlternatingSteady(smallTasks, longBlockSteady)
    const largeMedians = measureAlternatingSteady(largeTasks, longBlockSteady)
    const streamSmall = smallMedians[0]!
    const streamLarge = largeMedians[0]!
    const streamGrowth = streamLarge / streamSmall
    const thisStreamLinearPass = streamGrowth <= 3
    streamLinearPass = streamLinearPass && thisStreamLinearPass

    console.log(
      `\n### ${scenario.name}（${base} → ${base * 2} ${scenario.unit}，` +
        `${Math.round(smallText.length / 1024)} KB → ${Math.round(largeText.length / 1024)} KB）`,
    )
    console.log(
      `  ${'smoth-mark engine'.padEnd(20)} ${formatDuration(engSmall.cumulative).padStart(10)}` +
        `（max ${formatDuration(engSmall.maxChunk)}） → ${formatDuration(engLarge.cumulative).padStart(10)}` +
        `（max ${formatDuration(engLarge.maxChunk)}）；2N/N ${formatRatio(engLarge.cumulative, engSmall.cumulative)} ${mark(thisEnginePass)}`,
    )
    console.log(
      `  ${'smoth-mark stream'.padEnd(20)} ${formatDuration(streamSmall).padStart(10)}` +
        ` → ${formatDuration(streamLarge).padStart(10)}` +
        `；2N/N ${formatRatio(streamLarge, streamSmall)} ${mark(thisStreamLinearPass)}`,
    )
    if (supportsSmd) {
      const smdSmall = smallMedians[1]!
      const smdLarge = largeMedians[1]!
      const thisVsSmdPass = streamSmall < smdSmall && streamLarge < smdLarge
      streamVsSmdPass = streamVsSmdPass && thisVsSmdPass
      console.log(
        `  ${'streaming-markdown'.padEnd(20)} ${formatDuration(smdSmall).padStart(10)}` +
          ` → ${formatDuration(smdLarge).padStart(10)}` +
          `；smoth 快 ${formatRatio(smdSmall, streamSmall)} → ${formatRatio(smdLarge, streamLarge)} ${mark(thisVsSmdPass)}`,
      )
    }
  }

  return { enginePass, streamLinearPass, streamVsSmdPass }
}

console.log('smoth-mark 双雄竞品基准（全量 vs commonmark，流式 vs streaming-markdown）')
console.log(
  '说明：smoth-mark 全量解析开启全部扩展 [gfm(), math(), html(), container()]；自适应预热至 FTL 稳态后交替轮转多轮采样（全量批内均摊）。',
)

console.log('\n## 赛道 1：全量解析（4 格必过）')
let oneShotPassed = true
for (const document of documents) {
  oneShotPassed = runOneShotTrack(document) && oneShotPassed
}

console.log('\n## 赛道 2：流式解析（12 格必过）')
let streamingPassed = true
for (const document of documents) {
  streamingPassed = runStreamingTrack(document) && streamingPassed
}

const longBlock = runLongBlockTrack()

console.log('\n## 汇总判定')
console.log(`- 赛道 1（全量 4 格全部快于 commonmark）：${mark(oneShotPassed)}`)
console.log(`- 赛道 2（流式 12 格全部快于 streaming-markdown）：${mark(streamingPassed)}`)
console.log(`- 赛道 3a（engine 4 场景 2N/N ≤ 3）：${mark(longBlock.enginePass)}`)
console.log(`- 赛道 3b（stream 4 场景 2N/N ≤ 3）：${mark(longBlock.streamLinearPass)}`)
console.log(
  `- 赛道 3c（stream 在 smd 支持的 3 场景全部快于 streaming-markdown）：${mark(longBlock.streamVsSmdPass)}`,
)

console.log('\n## 能力边界')
console.log(
  '- smoth-mark 全量：CommonMark + GFM + math + HTML + container，产出完整 AST；流式提供双层接口（零分配事件流 createMarkdownStream + 带节点树与闭合冻结的 createMarkdownEngine）。',
)
console.log('- commonmark：CommonMark 0.30 参考实现（默认配置），无原生增量接口。')
console.log(
  '- streaming-markdown：极简乐观 push 流式解析器，无节点树、无闭合冻结、无自定义容器语法。',
)

if (blackhole < 0) console.log(blackhole)

if (
  !oneShotPassed ||
  !streamingPassed ||
  !longBlock.enginePass ||
  !longBlock.streamLinearPass ||
  !longBlock.streamVsSmdPass
) {
  throw new Error('双雄竞品基准存在未通过门禁')
}
