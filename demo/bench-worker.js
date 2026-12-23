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

const MARKSTREAM_STREAM_STEADY = {
  minWarmMs: 80,
  maxWarmMs: 600,
  minWarmRuns: 8,
  windowSize: 4,
  tolerance: 0.08,
  rounds: 9,
  minRounds: 3,
  maxMeasureMs: 2000,
}

const MARKSTREAM_CHUNK_CYCLE = [97, 211, 73, 149, 127, 181, 61, 233]

const smoothNoop = { open() {}, close() {}, text() {}, attr() {} }
const smdNoop = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}

let blackhole = 0

function measureSteady(run, options, prepare) {
  const windowSize = options.windowSize ?? 8
  const tolerance = options.tolerance ?? 0.05
  const iterations = options.iterations ?? 1
  const history = []
  const warmStart = performance.now()

  while (true) {
    const prepared = prepare?.()
    const start = performance.now()
    run(prepared)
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

  let rounds = options.rounds
  if (options.maxMeasureMs !== undefined) {
    const typical = median(history.slice(-windowSize))
    if (typical > 0) {
      const allowed = Math.floor(options.maxMeasureMs / typical)
      rounds = Math.max(options.minRounds ?? 3, Math.min(options.rounds, allowed))
    }
  }

  const samples = []
  for (let round = 0; round < rounds; round++) {
    const prepared = prepare?.()
    const start = performance.now()
    run(prepared)
    samples.push((performance.now() - start) / iterations)
  }
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    medianMs: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
  }
}

function createMarkstreamChunks(text, pattern) {
  const chunks = []
  if (pattern === 'fixed-16') {
    for (let offset = 0; offset < text.length; offset += 16) {
      chunks.push(text.slice(offset, offset + 16))
    }
    return chunks
  }
  if (pattern === 'equal-120') {
    const size = Math.max(1, Math.ceil(text.length / 120))
    for (let offset = 0; offset < text.length; offset += size) {
      chunks.push(text.slice(offset, offset + size))
    }
    return chunks
  }
  let offset = 0
  let planIndex = 0
  while (offset < text.length) {
    const size = MARKSTREAM_CHUNK_CYCLE[planIndex % MARKSTREAM_CHUNK_CYCLE.length]
    chunks.push(text.slice(offset, offset + size))
    offset += size
    planIndex++
  }
  return chunks
}

function measureStreamWithLatency(createSession, chunks, options) {
  const total = measureSteady(
    (prepared) => {
      for (const chunk of chunks) prepared.write(chunk)
      prepared.end()
    },
    { ...options, iterations: 1 },
    createSession,
  )

  const session = createSession()
  const latencies = []
  for (const chunk of chunks) {
    const start = performance.now()
    session.write(chunk)
    latencies.push(performance.now() - start)
  }
  const finalStart = performance.now()
  session.end()
  const finalFlushMs = performance.now() - finalStart
  const sortedLatencies = [...latencies].sort((left, right) => left - right)
  return {
    medianMs: total.medianMs,
    p95Ms: total.p95Ms,
    chunks: chunks.length,
    chunkP50Ms: median(latencies),
    chunkP95Ms: percentile(sortedLatencies, 0.95),
    chunkMaxMs: sortedLatencies[sortedLatencies.length - 1] ?? 0,
    finalFlushMs,
  }
}

async function runMarkstreamOneshotTask(task, text) {
  if (task.lib === 'smooth-mark') {
    const { container, gfm, html, math, parseMarkdown } = await import('../src/index.ts')
    const extensions = [gfm(), math(), html(), container()]
    return measureSteady(
      () => {
        blackhole += parseMarkdown(text, { extensions }).length
      },
      { ...ONESHOT_STEADY, iterations: 1 },
    )
  }

  const { getMarkdown, parseMarkdownToStructure } = await import('stream-markdown-parser')
  return measureSteady(
    (prepared) => {
      blackhole += parseMarkdownToStructure(text, prepared, {
        final: true,
        streamParse: true,
      }).length
    },
    { ...ONESHOT_STEADY, iterations: 1 },
    () => getMarkdown('bench-markstream-oneshot'),
  )
}

async function runMarkstreamStreamTask(task, text) {
  const chunks = createMarkstreamChunks(text, task.chunkPattern)
  if (task.lib === 'smooth-engine') {
    const { container, createMarkdownEngine, gfm, html, math } = await import('../src/index.ts')
    const extensions = [gfm(), math(), html(), container()]
    return measureStreamWithLatency(
      () => {
        const engine = createMarkdownEngine({ extensions })
        return {
          write(chunk) {
            engine.write(chunk)
          },
          end() {
            engine.end()
            blackhole += engine.nodes.length
          },
        }
      },
      chunks,
      STREAM_STEADY,
    )
  }

  const { getMarkdown, parseMarkdownToStructure } = await import('stream-markdown-parser')
  return measureStreamWithLatency(
    () => {
      const md = getMarkdown('bench-markstream-stream')
      let current = ''
      return {
        write(chunk) {
          current += chunk
          const nodes = parseMarkdownToStructure(current, md, {
            final: false,
            streamParse: true,
            reuseStableTopLevelNodes: true,
          })
          blackhole += nodes.length & 1
        },
        end() {
          const nodes = parseMarkdownToStructure(current, md, {
            final: true,
            streamParse: true,
          })
          blackhole += nodes.length
        },
      }
    },
    chunks,
    MARKSTREAM_STREAM_STEADY,
  )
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

  if (task.kind === 'markstream-oneshot') {
    return runMarkstreamOneshotTask(task, text)
  }

  if (task.kind === 'markstream-stream') {
    return runMarkstreamStreamTask(task, text)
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
