import * as commonmark from 'commonmark'
import * as smd from 'streaming-markdown'
import { createBenchmarkDocument } from '../benchmarks/documents.ts'
import {
  createSmdHtmlRenderer,
  createSmothHtmlHandler,
  renderBlocksToHtml,
} from '../benchmarks/html-render.ts'
import {
  container,
  createMarkdownEngine,
  createMarkdownStream,
  gfm,
  html,
  math,
  parseMarkdown,
} from '../src/index.ts'

const extensions = [gfm(), math(), html(), container()]
const commonmarkParser = new commonmark.Parser()
const commonmarkRenderer = new commonmark.HtmlRenderer()
const smothNoop = { open() {}, close() {}, text() {}, attr() {} }
const smdNoop = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}
const smothHtmlHandler = createSmothHtmlHandler()
const smdHtmlRenderer = createSmdHtmlRenderer()
const chunkSizes = [4, 8, 16]

const oneShotSteady = {
  minWarmMs: 120,
  maxWarmMs: 1200,
  minWarmRuns: 15,
  rounds: 17,
}

const streamSteady = {
  minWarmMs: 120,
  maxWarmMs: 1200,
  minWarmRuns: 15,
  rounds: 15,
}

let blackhole = 0

function now() {
  return performance.now()
}

function median(samples) {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0
}

/** 自适应预热至稳态后交替轮转多轮采样（全量批内均摊）。 */
function measureAlternatingSteady(tasks, options) {
  const windowSize = options.windowSize ?? 10
  const tolerance = options.tolerance ?? 0.05
  const count = tasks.length

  for (const task of tasks) {
    const iterations = task.iterations ?? 1
    const history = []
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

  const samples = Array.from({ length: count }, () => [])
  for (let round = 0; round < options.rounds; round++) {
    for (let offset = 0; offset < count; offset++) {
      const index = (round + offset) % count
      const task = tasks[index]
      const start = now()
      task.run()
      samples[index].push((now() - start) / (task.iterations ?? 1))
    }
  }
  return samples.map((series) => median(series))
}

function measureReparse(parse, source, chunkSize) {
  const start = now()
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    parse(source.slice(0, offset + chunkSize))
  }
  return now() - start
}

self.onmessage = (event) => {
  const message = event.data
  if (message?.type !== 'run') return

  try {
    const sizeBytes = Number(message.sizeBytes) || 10240
    const document = createBenchmarkDocument(sizeBytes)
    const text = document.text
    const batch = document.bytes > 20 * 1024 ? 4 : 10
    self.postMessage({ type: 'progress', text: `生成 ${document.label} 文档完成，开始全量解析…` })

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
    )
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
    )

    const oneShot = [
      {
        mode: `纯核心解析（批内 ${batch} 次均摊）`,
        note: 'parseMarkdown(全扩展) vs commonmark.Parser.parse',
        smoth: smothCore,
        competitor: cmCore,
        competitorName: 'commonmark',
      },
      {
        mode: `HTML 端到端（批内 ${batch} 次均摊）`,
        note: 'renderBlocksToHtml(parseMarkdown) vs commonmark.HtmlRenderer.render',
        smoth: smothHtml,
        competitor: cmHtml,
        competitorName: 'commonmark',
      },
    ]
    self.postMessage({ type: 'one-shot', data: oneShot, document })

    const native = []
    for (const chunkSize of chunkSizes) {
      self.postMessage({
        type: 'progress',
        text: `原生流式：${chunkSize} 字符/片…`,
      })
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
      )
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
      )

      native.push({
        chunkSize,
        chunks,
        smothPure,
        smdPure,
        smothHtml: smothStreamHtml,
        smdHtml: smdStreamHtml,
        engineMs,
      })
    }
    self.postMessage({ type: 'native', data: native, document })

    const baseDocument = createBenchmarkDocument(10 * 1024)
    self.postMessage({ type: 'progress', text: 'commonmark 逐片重解析（10 KB）…' })
    const reparse = []
    for (const chunkSize of chunkSizes) {
      const [engineMs] = measureAlternatingSteady(
        [
          {
            run() {
              const engine = createMarkdownEngine({ extensions })
              for (let offset = 0; offset < baseDocument.text.length; offset += chunkSize) {
                engine.write(baseDocument.text.slice(offset, offset + chunkSize))
              }
              engine.end()
              blackhole += engine.nodes.length
            },
          },
        ],
        streamSteady,
      )
      const commonmarkMs = measureReparse(
        (source) => {
          blackhole += commonmarkParser.parse(source).firstChild ? 1 : 0
        },
        baseDocument.text,
        chunkSize,
      )
      reparse.push({
        chunkSize,
        smothMilliseconds: engineMs,
        parsers: [{ name: 'commonmark', milliseconds: commonmarkMs }],
      })
    }
    self.postMessage({ type: 'reparse', data: reparse, document: baseDocument })
    if (blackhole < 0) console.log(blackhole)
    self.postMessage({ type: 'done', sizeBytes })
  } catch (error) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
