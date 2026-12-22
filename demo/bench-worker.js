import { createBenchmarkDocument } from '../benchmarks/documents.ts'
import {
  createSmdHtmlRenderer,
  createSmoothHtmlHandler,
  renderBlocksToHtml,
} from '../benchmarks/html-render.ts'
import { median, percentile } from '../benchmarks/timing.ts'

const ONESHOT_STEADY = {
  minWarmMs: 120,
  maxWarmMs: 1000,
  minWarmRuns: 14,
  rounds: 17,
}

const STREAM_STEADY = {
  minWarmMs: 100,
  maxWarmMs: 1000,
  minWarmRuns: 12,
  rounds: 15,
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

function measureSteady(run, options) {
  const windowSize = options.windowSize ?? 8
  const tolerance = options.tolerance ?? 0.05
  const iterations = options.iterations ?? 1
  const history = []
  const warmStart = performance.now()

  while (true) {
    const start = performance.now()
    run()
    history.push((performance.now() - start) / iterations)
    const elapsed = performance.now() - warmStart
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

  const samples = []
  for (let round = 0; round < options.rounds; round++) {
    const start = performance.now()
    run()
    samples.push((performance.now() - start) / iterations)
  }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
  }
}

async function runTask(task) {
  const doc = createBenchmarkDocument(task.sizeBytes)
  const text = doc.text

  if (task.kind === 'oneshot') {
    const batch = doc.bytes > 20 * 1024 ? 4 : 10
    if (task.lib === 'smooth-mark') {
      const { container, gfm, html, math, parseMarkdown } = await import('../src/index.ts')
      const extensions = [gfm(), math(), html(), container()]
      const run =
        task.mode === 'core'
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
      task.mode === 'core'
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

  if (task.kind === 'stream') {
    const chunkSize = task.chunkSize
    if (task.lib === 'smooth-mark') {
      const { createMarkdownStream } = await import('../src/index.ts')
      if (task.mode === 'pure') {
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

    if (task.lib === 'smooth-engine') {
      const { container, createMarkdownEngine, gfm, html, math } = await import('../src/index.ts')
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
    if (task.mode === 'pure') {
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

  if (task.kind === 'reparse') {
    const chunkSize = task.chunkSize
    const commonmark = await import('commonmark')
    const parser = new commonmark.Parser()
    blackhole += parser.parse(text).firstChild ? 1 : 0
    const start = performance.now()
    for (let offset = 0; offset < text.length; offset += chunkSize) {
      blackhole += parser.parse(text.slice(0, offset + chunkSize)).firstChild ? 1 : 0
    }
    const elapsed = performance.now() - start
    return { medianMs: elapsed, p95Ms: elapsed }
  }

  throw new Error(`未知任务类型：${task.kind}`)
}

self.onmessage = async (event) => {
  const task = event.data
  if (!task || !task.kind) return
  try {
    const result = await runTask(task)
    if (blackhole < 0) console.log(blackhole)
    self.postMessage({ ok: true, ...result })
  } catch (error) {
    self.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
