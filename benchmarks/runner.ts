import { createBenchmarkDocument, freezeScenarios, longBlockScenarios } from './documents'
import { createSmdHtmlRenderer, createSmoothHtmlHandler, renderBlocksToHtml } from './html-render'
import { median, now, percentile } from './timing'

export type OneshotLib = 'smooth-mark' | 'commonmark'
export type StreamLib = 'smooth-mark' | 'streaming-markdown' | 'smooth-engine'
export type LongBlockLib = 'smooth-stream' | 'smooth-engine' | 'streaming-markdown'

export type BenchCase =
  | {
      readonly kind: 'oneshot'
      readonly sizeBytes: number
      readonly mode: 'core' | 'html'
      readonly lib: OneshotLib
    }
  | {
      readonly kind: 'stream'
      readonly sizeBytes: number
      readonly chunkSize: number
      readonly mode: 'pure' | 'html'
      readonly lib: StreamLib
    }
  | {
      readonly kind: 'reparse'
      readonly sizeBytes: number
      readonly chunkSize: number
    }
  | {
      readonly kind: 'long-block'
      readonly scenarioIndex: number
      readonly scale: 1 | 2
      readonly lib: LongBlockLib
    }
  | {
      readonly kind: 'freeze'
      readonly scenarioIndex: number
    }
  | {
      readonly kind: 'render-cache'
    }

export interface TimingOutput {
  readonly medianMs: number
  readonly p95Ms: number
  readonly maxChunkMs?: number
}

export interface FreezeOutput {
  readonly smallReparsed: number
  readonly largeReparsed: number
  readonly smallP50: number
  readonly largeP50: number
}

export interface RenderCacheOutput {
  readonly smallCalls: number
  readonly largeCalls: number
  readonly smallP50: number
  readonly largeP50: number
}

interface SteadyOptions {
  readonly minWarmMs: number
  readonly maxWarmMs: number
  readonly minWarmRuns: number
  readonly rounds: number
  readonly windowSize?: number
  readonly tolerance?: number
  readonly iterations?: number
}

const ONESHOT_STEADY: SteadyOptions = {
  minWarmMs: 180,
  maxWarmMs: 1600,
  minWarmRuns: 18,
  rounds: 25,
}

const STREAM_STEADY: SteadyOptions = {
  minWarmMs: 120,
  maxWarmMs: 1600,
  minWarmRuns: 14,
  rounds: 19,
}

const LONG_BLOCK_STEADY: SteadyOptions = {
  minWarmMs: 220,
  maxWarmMs: 1500,
  minWarmRuns: 16,
  rounds: 11,
}

const smoothNoop = { open() {}, close() {}, text() {}, attr() {} }
const smdNoop = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}

let blackhole = 0

/** 单任务自适应预热至稳态后连续采样（独立子进程，独占 CPU 与堆）。 */
function measureSteady(run: () => void, options: SteadyOptions): TimingOutput {
  const windowSize = options.windowSize ?? 10
  const tolerance = options.tolerance ?? 0.05
  const iterations = options.iterations ?? 1
  const history: number[] = []
  const warmStart = now()

  while (true) {
    const start = now()
    run()
    history.push((now() - start) / iterations)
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

  const samples: number[] = []
  for (let round = 0; round < options.rounds; round++) {
    const start = now()
    run()
    samples.push((now() - start) / iterations)
  }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
  }
}

async function runOneshotCase(
  spec: Extract<BenchCase, { kind: 'oneshot' }>,
): Promise<TimingOutput> {
  const doc = createBenchmarkDocument(spec.sizeBytes)
  const text = doc.text
  const batch = doc.bytes > 20 * 1024 ? 4 : 12

  if (spec.lib === 'smooth-mark') {
    const { container, gfm, html, math, parseMarkdown } = await import('../src/index')
    const extensions = [gfm(), math(), html(), container()]
    const run =
      spec.mode === 'core'
        ? () => {
            for (let i = 0; i < batch; i++) {
              blackhole += parseMarkdown(text, { extensions }).length
            }
          }
        : () => {
            for (let i = 0; i < batch; i++) {
              blackhole += renderBlocksToHtml(parseMarkdown(text, { extensions })).length
            }
          }
    return measureSteady(run, { ...ONESHOT_STEADY, iterations: batch })
  }

  const commonmark = await import('commonmark')
  const parser = new commonmark.Parser()
  const renderer = new commonmark.HtmlRenderer()
  const run =
    spec.mode === 'core'
      ? () => {
          for (let i = 0; i < batch; i++) {
            blackhole += parser.parse(text).firstChild ? 1 : 0
          }
        }
      : () => {
          for (let i = 0; i < batch; i++) {
            blackhole += renderer.render(parser.parse(text)).length
          }
        }
  return measureSteady(run, { ...ONESHOT_STEADY, iterations: batch })
}

async function runStreamCase(spec: Extract<BenchCase, { kind: 'stream' }>): Promise<TimingOutput> {
  const doc = createBenchmarkDocument(spec.sizeBytes)
  const text = doc.text
  const chunkSize = spec.chunkSize

  if (spec.lib === 'smooth-mark') {
    const { createMarkdownStream } = await import('../src/index')
    if (spec.mode === 'pure') {
      return measureSteady(() => {
        const stream = createMarkdownStream(smoothNoop)
        for (let offset = 0; offset < text.length; offset += chunkSize) {
          stream.write(text.slice(offset, offset + chunkSize))
        }
        stream.end()
      }, STREAM_STEADY)
    }
    const handler = createSmoothHtmlHandler()
    return measureSteady(() => {
      handler.reset()
      const stream = createMarkdownStream(handler)
      for (let offset = 0; offset < text.length; offset += chunkSize) {
        stream.write(text.slice(offset, offset + chunkSize))
      }
      stream.end()
      blackhole += handler.getHtml().length
    }, STREAM_STEADY)
  }

  if (spec.lib === 'smooth-engine') {
    const { container, createMarkdownEngine, gfm, html, math } = await import('../src/index')
    const extensions = [gfm(), math(), html(), container()]
    return measureSteady(() => {
      const engine = createMarkdownEngine({ extensions })
      for (let offset = 0; offset < text.length; offset += chunkSize) {
        engine.write(text.slice(offset, offset + chunkSize))
      }
      engine.end()
      blackhole += engine.nodes.length
    }, STREAM_STEADY)
  }

  const smd = await import('streaming-markdown')
  if (spec.mode === 'pure') {
    return measureSteady(() => {
      const parser = smd.parser(smdNoop)
      for (let offset = 0; offset < text.length; offset += chunkSize) {
        smd.parser_write(parser, text.slice(offset, offset + chunkSize))
      }
      smd.parser_end(parser)
    }, STREAM_STEADY)
  }
  const renderer = createSmdHtmlRenderer()
  return measureSteady(() => {
    renderer.reset()
    const parser = smd.parser(renderer)
    for (let offset = 0; offset < text.length; offset += chunkSize) {
      smd.parser_write(parser, text.slice(offset, offset + chunkSize))
    }
    smd.parser_end(parser)
    blackhole += renderer.getHtml().length
  }, STREAM_STEADY)
}

async function runReparseCase(
  spec: Extract<BenchCase, { kind: 'reparse' }>,
): Promise<TimingOutput> {
  const doc = createBenchmarkDocument(spec.sizeBytes)
  const text = doc.text
  const chunkSize = spec.chunkSize
  const commonmark = await import('commonmark')
  const parser = new commonmark.Parser()

  // 轻预热一次 parser，避免冷启动偏差，再测一次完整逐片重解析。
  blackhole += parser.parse(text).firstChild ? 1 : 0
  const start = now()
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    blackhole += parser.parse(text.slice(0, offset + chunkSize)).firstChild ? 1 : 0
  }
  const elapsed = now() - start
  return { medianMs: elapsed, p95Ms: elapsed }
}

async function runLongBlockCase(
  spec: Extract<BenchCase, { kind: 'long-block' }>,
): Promise<TimingOutput> {
  const scenario = longBlockScenarios[spec.scenarioIndex]
  if (scenario === undefined) throw new Error(`未知长块场景索引：${spec.scenarioIndex}`)
  const source = scenario.build(scenario.units * spec.scale)
  const chunkSize = 16

  if (spec.lib === 'smooth-engine') {
    const { container, createMarkdownEngine, gfm, html, math } = await import('../src/index')
    const extensions = [gfm(), math(), html(), container()]

    const warmStart = now()
    let warmRuns = 0
    while (warmRuns < 6 || (warmRuns < 16 && now() - warmStart < 120)) {
      const engine = createMarkdownEngine({ extensions })
      for (let offset = 0; offset < source.length; offset += chunkSize) {
        engine.write(source.slice(offset, offset + chunkSize))
      }
      engine.end()
      blackhole += engine.nodes.length
      warmRuns++
      if (now() - warmStart >= 800) break
    }

    const totals: number[] = []
    const maxChunks: number[] = []
    for (let round = 0; round < 5; round++) {
      const engine = createMarkdownEngine({ extensions })
      let maxChunk = 0
      const start = now()
      for (let offset = 0; offset < source.length; offset += chunkSize) {
        const chunkStart = now()
        engine.write(source.slice(offset, offset + chunkSize))
        const elapsed = now() - chunkStart
        if (elapsed > maxChunk) maxChunk = elapsed
      }
      engine.end()
      totals.push(now() - start)
      maxChunks.push(maxChunk)
      blackhole += engine.nodes.length
    }
    const sortedTotals = [...totals].sort((a, b) => a - b)
    const sortedMax = [...maxChunks].sort((a, b) => a - b)
    return {
      medianMs: percentile(sortedTotals, 0.5),
      p95Ms: percentile(sortedTotals, 0.95),
      maxChunkMs: percentile(sortedMax, 0.5),
    }
  }

  if (spec.lib === 'smooth-stream') {
    const { createMarkdownStream } = await import('../src/index')
    return measureSteady(() => {
      const stream = createMarkdownStream(smoothNoop)
      for (let offset = 0; offset < source.length; offset += chunkSize) {
        stream.write(source.slice(offset, offset + chunkSize))
      }
      stream.end()
    }, LONG_BLOCK_STEADY)
  }

  const smd = await import('streaming-markdown')
  return measureSteady(() => {
    const parser = smd.parser(smdNoop)
    for (let offset = 0; offset < source.length; offset += chunkSize) {
      smd.parser_write(parser, source.slice(offset, offset + chunkSize))
    }
    smd.parser_end(parser)
  }, LONG_BLOCK_STEADY)
}

async function runFreezeCase(spec: Extract<BenchCase, { kind: 'freeze' }>): Promise<FreezeOutput> {
  const scenario = freezeScenarios[spec.scenarioIndex]
  if (scenario === undefined) throw new Error(`未知冻结场景索引：${spec.scenarioIndex}`)

  const { container, gfm, html, math } = await import('../src/index')
  const { createStream, createStreamStats } = await import('../src/stream')
  const extensions = [gfm(), math(), html(), container()]

  const measure = (units: number) => {
    const stats = createStreamStats()
    const engine = createStream({ extensions, stats })
    engine.write(scenario.build(units))
    for (let i = 0; i < 8; i++) engine.write('step\n\n')
    const before = stats.reparsedNodeCount
    const samples: number[] = []
    for (let i = 0; i < 200; i++) {
      const start = now()
      engine.write('step\n\n')
      samples.push(now() - start)
    }
    return {
      reparsed: (stats.reparsedNodeCount - before) / 200,
      p50: median(samples),
    }
  }

  const small = measure(20)
  const large = measure(1200)
  return {
    smallReparsed: small.reparsed,
    largeReparsed: large.reparsed,
    smallP50: small.p50,
    largeP50: large.p50,
  }
}

async function runRenderCacheCase(): Promise<RenderCacheOutput> {
  const { container, createMarkdownEngine, createMarkdownRenderer, gfm, html, math } =
    await import('../src/index')
  const extensions = [gfm(), math(), html(), container()]

  const measure = (bytes: number) => {
    const doc = createBenchmarkDocument(bytes)
    let calls = 0
    const engine = createMarkdownEngine({ extensions })
    const renderer = createMarkdownRenderer<string>({
      renderer: {
        text: (node) => {
          calls++
          return node.value
        },
      },
    })
    engine.write(doc.text)
    engine.end()
    renderer.render(engine.nodes)

    const before = calls
    const samples: number[] = []
    for (let i = 0; i < 200; i++) {
      const start = now()
      engine.write('x')
      for (const patch of engine.patches) {
        if (
          patch.op === 'updateBlock' ||
          patch.op === 'replaceBlock' ||
          patch.op === 'insertBlock'
        ) {
          renderer.renderNode(patch.node)
        }
      }
      samples.push(now() - start)
    }
    return { calls: (calls - before) / 200, p50: median(samples) }
  }

  const small = measure(10 * 1024)
  const large = measure(50 * 1024)
  return {
    smallCalls: small.calls,
    largeCalls: large.calls,
    smallP50: small.p50,
    largeP50: large.p50,
  }
}

async function main(): Promise<void> {
  const raw = Bun.argv[2]
  if (raw === undefined) throw new Error('缺少基准任务 JSON 参数')
  const spec = JSON.parse(raw) as BenchCase
  let data: unknown
  switch (spec.kind) {
    case 'oneshot':
      data = await runOneshotCase(spec)
      break
    case 'stream':
      data = await runStreamCase(spec)
      break
    case 'reparse':
      data = await runReparseCase(spec)
      break
    case 'long-block':
      data = await runLongBlockCase(spec)
      break
    case 'freeze':
      data = await runFreezeCase(spec)
      break
    case 'render-cache':
      data = await runRenderCacheCase()
      break
  }
  if (blackhole < 0) console.error(blackhole)
  console.log(JSON.stringify(data))
}

if (Bun.argv[1]?.endsWith('runner.ts')) {
  await main()
}
