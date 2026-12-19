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
import { createBenchmarkDocument, type BenchmarkDocument } from './documents'
import { runFreezeBenchmark } from './freeze'
import { createSmdHtmlRenderer, createSmothHtmlHandler, renderBlocksToHtml } from './html-render'
import { formatDuration, formatSpeedup, median, now } from './timing'

interface BenchTask {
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

const extensions = [gfm(), math(), html(), container()]
const commonmarkParser = new commonmark.Parser()
const commonmarkRenderer = new commonmark.HtmlRenderer()
const smothNoop: MarkdownStreamHandler = { open() {}, close() {}, text() {}, attr() {} }
const smdNoop: smd.Renderer<undefined> = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}
const smothHtmlHandler = createSmothHtmlHandler()
const smdHtmlRenderer = createSmdHtmlRenderer()

const documents = [createBenchmarkDocument(10 * 1024), createBenchmarkDocument(50 * 1024)]
const chunkSizes = [4, 8, 16] as const

const oneShotSteady: SteadyOptions = {
  minWarmMs: 200,
  maxWarmMs: 2000,
  minWarmRuns: 20,
  rounds: 25,
}

const streamSteady: SteadyOptions = {
  minWarmMs: 120,
  maxWarmMs: 2000,
  minWarmRuns: 15,
  rounds: 21,
}

let blackhole = 0

/** 自适应预热至稳态后交替轮转多轮采样，对齐 compare.ts 的 FTL 稳态口径。 */
function measureAlternatingSteady(tasks: readonly BenchTask[], options: SteadyOptions): number[] {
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

function reportDocument(document: BenchmarkDocument): {
  oneShotPass: boolean
  streamPass: boolean
  reparsePass: boolean
} {
  const text = document.text
  const batch = document.bytes > 20 * 1024 ? 4 : 12
  console.log(`\n## ${document.label}（${document.sections} 小节 / ${document.bytes} 字节）`)

  const [smothCore, cmCore] = measureAlternatingSteady(
    [
      {
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += parseMarkdown(text, { extensions }).length
          }
        },
      },
      {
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

  const [smothHtml, cmHtml] = measureAlternatingSteady(
    [
      {
        iterations: batch,
        run() {
          for (let i = 0; i < batch; i++) {
            blackhole += renderBlocksToHtml(parseMarkdown(text, { extensions })).length
          }
        },
      },
      {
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

  const oneShotPass = smothCore < cmCore && smothHtml < cmHtml
  console.log(`全量解析（稳态批内 ${batch} 次均摊，vs commonmark）：`)
  console.log(
    `  纯核心解析   smoth-mark ${formatDuration(smothCore).padStart(10)}` +
      ` vs commonmark ${formatDuration(cmCore).padStart(10)}（${formatSpeedup(cmCore, smothCore)}）` +
      ` ${smothCore < cmCore ? 'PASS' : 'FAIL'}`,
  )
  console.log(
    `  HTML 端到端  smoth-mark ${formatDuration(smothHtml).padStart(10)}` +
      ` vs commonmark ${formatDuration(cmHtml).padStart(10)}（${formatSpeedup(cmHtml, smothHtml)}）` +
      ` ${smothHtml < cmHtml ? 'PASS' : 'FAIL'}`,
  )

  console.log('分片流式（自适应稳态中位数，vs streaming-markdown）：')
  let streamPass = true
  let reparsePass = true
  for (const chunkSize of chunkSizes) {
    const chunks = Math.ceil(text.length / chunkSize)
    const [smothPure, smdPure, engineMs] = measureAlternatingSteady(
      [
        {
          run() {
            const stream = createMarkdownStream(smothNoop)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              stream.write(text.slice(offset, offset + chunkSize))
            }
            stream.end()
          },
        },
        {
          run() {
            const parser = smd.parser(smdNoop)
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              smd.parser_write(parser, text.slice(offset, offset + chunkSize))
            }
            smd.parser_end(parser)
          },
        },
        {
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

    const [smothStreamHtml, smdStreamHtml] = measureAlternatingSteady(
      [
        {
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

    const cmReparse = measureReparseStreaming(text, chunkSize, (source) => {
      blackhole += commonmarkParser.parse(source).firstChild ? 1 : 0
    })

    const pureOk = smothPure < smdPure
    const htmlOk = smothStreamHtml < smdStreamHtml
    const reparseOk = cmReparse / engineMs >= 10
    streamPass = streamPass && pureOk && htmlOk
    reparsePass = reparsePass && reparseOk

    console.log(
      `  ${`${chunkSize} 字符`.padEnd(7)}（${String(chunks).padStart(5)} 片）` +
        ` 纯流 ${formatDuration(smothPure)} vs smd ${formatDuration(smdPure)}（${formatSpeedup(smdPure, smothPure)} ${pureOk ? 'PASS' : 'FAIL'}）` +
        `；HTML ${formatDuration(smothStreamHtml)} vs smd ${formatDuration(smdStreamHtml)}（${formatSpeedup(smdStreamHtml, smothStreamHtml)} ${htmlOk ? 'PASS' : 'FAIL'}）`,
    )
    console.log(
      `          engine ${formatDuration(engineMs)} vs commonmark 逐片重解析 ${formatDuration(cmReparse)}` +
        `（${formatSpeedup(cmReparse, engineMs)} ${reparseOk ? 'PASS' : 'FAIL'}）`,
    )
  }

  return { oneShotPass, streamPass, reparsePass }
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

console.log('smoth-mark 双雄双口径性能基准（基础 + GFM + 数学 + HTML + 自定义容器）')
let oneShotPassed = true
let streamPassed = true
let reparsePassed = true
for (const document of documents) {
  const result = reportDocument(document)
  oneShotPassed = oneShotPassed && result.oneShotPass
  streamPassed = streamPassed && result.streamPass
  reparsePassed = reparsePassed && result.reparsePass
}
const freezePassed = runFreezeBenchmark()
const renderPassed = runRenderBenchmark()

if (blackhole < 0) console.log(blackhole)

console.log('')
console.log(
  `全量 vs commonmark：${oneShotPassed ? 'PASS' : 'FAIL'}；` +
    `流式 vs streaming-markdown：${streamPassed ? 'PASS' : 'FAIL'}；` +
    `engine vs commonmark 重解析 ≥10×：${reparsePassed ? 'PASS' : 'FAIL'}；` +
    `冻结复杂度：${freezePassed ? 'PASS' : 'FAIL'}；` +
    `渲染缓存：${renderPassed ? 'PASS' : 'FAIL'}`,
)
if (!oneShotPassed || !streamPassed || !reparsePassed || !freezePassed || !renderPassed) {
  throw new Error(
    '性能基准未通过：全量须快于 commonmark，事件流须快于 streaming-markdown，engine 相对 commonmark 重解析须 ≥10×，闭合后重算恒定且 p50 耗时比 ≤ 3，渲染调用不得随已闭合长度增长',
  )
}
