import { GFM, parser as lezerBase } from '@lezer/markdown'
import * as commonmark from 'commonmark'
import MarkdownIt from 'markdown-it'
import MarkdownItTs from 'markdown-it-ts'
import { marked } from 'marked'
import * as smd from 'streaming-markdown'
import { createBenchmarkDocument } from '../benchmarks/documents.ts'
import { container, createMarkdownEngine, gfm, html, math, parseMarkdown } from '../src/index.ts'

const extensions = [gfm(), math(), html(), container()]
const markdownIt = new MarkdownIt()
const markdownItTs = new MarkdownItTs()
const lezer = lezerBase.configure(GFM)
const commonmarkParser = new commonmark.Parser()
const sink = {
  data: undefined,
  add_token() {},
  end_token() {},
  add_text() {},
  set_attr() {},
}
const chunkSizes = [4, 8, 16]

function now() {
  return performance.now()
}

function median(samples) {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0
}

function distribution(samples) {
  const sorted = [...samples].sort((left, right) => left - right)
  const percentile = (fraction) => sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0
  return {
    p50: percentile(0.5),
    p95: percentile(0.95),
    max: sorted[sorted.length - 1] ?? 0,
  }
}

function createSmothEngine() {
  return createMarkdownEngine({ extensions })
}

function measureOneShot(parse, source, iterations = 8, batch = 20) {
  for (let index = 0; index < 8; index++) parse(source)
  const samples = []
  for (let index = 0; index < iterations; index++) {
    const start = now()
    for (let count = 0; count < batch; count++) parse(source)
    samples.push((now() - start) / batch)
  }
  return median(samples)
}

function measureNative(streamer, source, chunkSize) {
  const totals = []
  const samples = []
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

function measureReparse(parse, source, chunkSize) {
  const start = now()
  for (let offset = 0; offset < source.length; offset += chunkSize) {
    parse(source.slice(0, offset + chunkSize))
  }
  return now() - start
}

const nativeStreamers = [
  {
    name: 'smoth-mark',
    note: '增量解析 + 节点树 + 冻结',
    runs: 3,
    create() {
      const engine = createSmothEngine()
      return { write: (chunk) => engine.write(chunk), end: () => engine.end() }
    },
  },
  {
    name: 'streaming-markdown',
    note: '极简乐观渲染器，无可复用节点树',
    runs: 3,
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
        write: (chunk) => parser.stream.append(chunk, {}),
        end: () => {},
      }
    },
  },
]

const reparseParsers = [
  { name: 'marked', parse: (source) => marked.lexer(source) },
  { name: 'markdown-it', parse: (source) => markdownIt.parse(source, {}) },
  { name: 'lezer', parse: (source) => lezer.parse(source) },
  { name: 'commonmark', parse: (source) => commonmarkParser.parse(source) },
]

self.onmessage = (event) => {
  const message = event.data
  if (message?.type !== 'run') return

  try {
    const sizeBytes = Number(message.sizeBytes) || 10240
    const document = createBenchmarkDocument(sizeBytes)
    self.postMessage({ type: 'progress', text: `生成 ${document.label} 文档完成，开始全量解析…` })

    const oneShot = [
      {
        name: 'smoth-mark',
        note: '全功能全量解析',
        milliseconds: measureOneShot(
          (source) => parseMarkdown(source, { extensions }),
          document.text,
        ),
      },
      {
        name: 'marked',
        note: 'lexer，无渲染',
        milliseconds: measureOneShot((source) => void marked.lexer(source), document.text),
      },
      {
        name: 'markdown-it',
        note: 'parse，无渲染',
        milliseconds: measureOneShot((source) => void markdownIt.parse(source, {}), document.text),
      },
      {
        name: 'markdown-it-ts',
        note: 'parse，无渲染',
        milliseconds: measureOneShot(
          (source) => void markdownItTs.parse(source, {}),
          document.text,
        ),
      },
      {
        name: 'lezer',
        note: '语法树（GFM）',
        milliseconds: measureOneShot((source) => void lezer.parse(source), document.text),
      },
      {
        name: 'commonmark',
        note: 'CommonMark 参考实现',
        milliseconds: measureOneShot(
          (source) => void commonmarkParser.parse(source),
          document.text,
        ),
      },
    ]
    self.postMessage({ type: 'one-shot', data: oneShot, document })

    const native = []
    for (const chunkSize of chunkSizes) {
      for (const streamer of nativeStreamers) {
        self.postMessage({
          type: 'progress',
          text: `原生流式：${streamer.name} · ${chunkSize} 字符/片…`,
        })
        const result = measureNative(streamer, document.text, chunkSize)
        native.push({
          name: streamer.name,
          note: streamer.note,
          chunkSize,
          chunks: Math.ceil(document.text.length / chunkSize),
          cumulative: result.cumulative,
          p50: result.perChunk.p50,
          p95: result.perChunk.p95,
        })
      }
    }
    self.postMessage({ type: 'native', data: native })

    const baseDocument = createBenchmarkDocument(10 * 1024)
    self.postMessage({ type: 'progress', text: '逐片重解析（10 KB）…' })
    const reparse = []
    for (const chunkSize of chunkSizes) {
      const smothMilliseconds = measureNative(
        nativeStreamers[0],
        baseDocument.text,
        chunkSize,
      ).cumulative
      const parsers = reparseParsers.map((parser) => ({
        name: parser.name,
        milliseconds: measureReparse(parser.parse, baseDocument.text, chunkSize),
      }))
      reparse.push({ chunkSize, smothMilliseconds, parsers })
    }
    self.postMessage({ type: 'reparse', data: reparse, document: baseDocument })
    self.postMessage({ type: 'done', sizeBytes })
  } catch (error) {
    self.postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}
