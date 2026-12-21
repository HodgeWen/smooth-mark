import * as smd from 'streaming-markdown'
import { createBenchmarkDocument } from '../benchmarks/documents.ts'
import { createSmothDomHandler, escapeHtml } from '../benchmarks/html-render.ts'
import { formatDuration, formatSpeedup } from '../benchmarks/timing.ts'
import { createMarkdownStream } from '../src/index.ts'
import { initLiveArena } from './live-arena.js'

const $ = (id) => document.getElementById(id)
const sizeSelect = $('bench-size')
const runButton = $('bench-run')
const statusEl = $('bench-status')
const progressBar = $('bench-progress-bar')
const oneShotResult = $('one-shot-result')
const nativeResult = $('native-result')
const domResult = $('dom-result')
const reparseResult = $('reparse-result')
const oneShotDoc = $('one-shot-doc')
const nativeDoc = $('native-doc')
const domDoc = $('dom-doc')

const chunkSizes = [4, 8, 16]
let worker = null
let running = false

const placeholder = '<p class="placeholder">点击「开始测量」后显示结果。</p>'

function setProgress(percent) {
  progressBar.style.width = `${percent}%`
}

function resetResults() {
  oneShotResult.innerHTML = placeholder
  nativeResult.innerHTML = placeholder
  domResult.innerHTML = placeholder
  reparseResult.innerHTML = placeholder
  oneShotDoc.textContent = '—'
  nativeDoc.textContent = '—'
  domDoc.textContent = '—'
  setProgress(0)
}

function median(samples) {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0
}

function measureAlternating(tasks, warmup, rounds) {
  const count = tasks.length
  for (let round = 0; round < warmup; round++) {
    for (let offset = 0; offset < count; offset++) {
      tasks[(round + offset) % count]()
    }
  }
  const samples = Array.from({ length: count }, () => [])
  for (let round = 0; round < rounds; round++) {
    for (let offset = 0; offset < count; offset++) {
      const index = (round + offset) % count
      const start = performance.now()
      tasks[index]()
      samples[index][round] = performance.now() - start
    }
  }
  return samples.map((series) => median(series))
}

function renderPairRows(name, note, smoth, other, otherName) {
  const max = Math.max(smoth, other, 0.001)
  const smothWins = smoth < other
  const ratio = smoth === 0 ? Infinity : other / smoth
  return `
    <div class="bench-group">
      <h3>${escapeHtml(name)}</h3>
      <div class="bench-row is-highlight">
        <div class="bench-row-head">
          <span class="bench-name">smoth-mark</span>
          <span class="bench-value">${formatDuration(smoth)}</span>
          <span class="bench-ratio">${smothWins ? `${ratio.toFixed(2)}× 快` : `${(1 / ratio).toFixed(2)}× 慢`}</span>
        </div>
        <div class="bench-track"><i style="width:${Math.max(2, (smoth / max) * 100)}%"></i></div>
      </div>
      <div class="bench-row">
        <div class="bench-row-head">
          <span class="bench-name">${escapeHtml(otherName)}</span>
          <span class="bench-value">${formatDuration(other)}</span>
          <span class="bench-ratio ${smothWins ? 'is-slow' : ''}">${ratio.toFixed(2)}×</span>
        </div>
        <div class="bench-track"><i class="${smothWins ? 'is-slow' : ''}" style="width:${Math.max(2, (other / max) * 100)}%"></i></div>
      </div>
      <span class="bench-note">${escapeHtml(note)}</span>
    </div>
  `
}

function renderOneShot(rows) {
  const allPass = rows.every((row) => row.smoth < row.competitor)
  oneShotResult.innerHTML =
    rows
      .map((row) =>
        renderPairRows(row.mode, row.note, row.smoth, row.competitor, row.competitorName),
      )
      .join('') +
    `<p class="bench-verdict ${allPass ? 'is-pass' : 'is-fail'}">全量双口径全部快于 commonmark：${allPass ? 'PASS' : 'FAIL'}</p>`
}

function renderNative(rows) {
  let allPass = true
  const groups = rows
    .map((row) => {
      const pureWin = row.smothPure < row.smdPure
      const htmlWin = row.smothHtml < row.smdHtml
      allPass = allPass && pureWin && htmlWin
      const maxPure = Math.max(row.smothPure, row.smdPure, 0.001)
      const maxHtml = Math.max(row.smothHtml, row.smdHtml, row.engineMs, 0.001)
      return `
        <div class="bench-group">
          <h3>${row.chunkSize} 字符 / 片（${row.chunks} 片）</h3>
          <div class="bench-row is-highlight">
            <div class="bench-row-head">
              <span class="bench-name">纯事件流 · smoth-mark</span>
              <span class="bench-value">${formatDuration(row.smothPure)}</span>
              <span class="bench-ratio">${formatSpeedup(row.smdPure, row.smothPure)} ${pureWin ? 'PASS' : 'FAIL'}</span>
            </div>
            <div class="bench-track"><i style="width:${Math.max(2, (row.smothPure / maxPure) * 100)}%"></i></div>
          </div>
          <div class="bench-row">
            <div class="bench-row-head">
              <span class="bench-name">纯事件流 · streaming-markdown</span>
              <span class="bench-value">${formatDuration(row.smdPure)}</span>
              <span class="bench-ratio ${pureWin ? 'is-slow' : ''}">${(row.smdPure / row.smothPure).toFixed(2)}×</span>
            </div>
            <div class="bench-track"><i class="${pureWin ? 'is-slow' : ''}" style="width:${Math.max(2, (row.smdPure / maxPure) * 100)}%"></i></div>
          </div>
          <div class="bench-row is-highlight">
            <div class="bench-row-head">
              <span class="bench-name">HTML E2E · smoth-mark</span>
              <span class="bench-value">${formatDuration(row.smothHtml)}</span>
              <span class="bench-ratio">${formatSpeedup(row.smdHtml, row.smothHtml)} ${htmlWin ? 'PASS' : 'FAIL'}</span>
            </div>
            <div class="bench-track"><i style="width:${Math.max(2, (row.smothHtml / maxHtml) * 100)}%"></i></div>
          </div>
          <div class="bench-row">
            <div class="bench-row-head">
              <span class="bench-name">HTML E2E · streaming-markdown</span>
              <span class="bench-value">${formatDuration(row.smdHtml)}</span>
              <span class="bench-ratio ${htmlWin ? 'is-slow' : ''}">${(row.smdHtml / row.smothHtml).toFixed(2)}×</span>
            </div>
            <div class="bench-track"><i class="${htmlWin ? 'is-slow' : ''}" style="width:${Math.max(2, (row.smdHtml / maxHtml) * 100)}%"></i></div>
          </div>
          <div class="bench-row">
            <div class="bench-row-head">
              <span class="bench-name">参考 · createMarkdownEngine (节点树 + 冻结)</span>
              <span class="bench-value">${formatDuration(row.engineMs)}</span>
              <span class="bench-ratio">平均 ${formatDuration(row.engineMs / row.chunks)}/片</span>
            </div>
            <div class="bench-track"><i style="width:${Math.max(2, (row.engineMs / maxHtml) * 100)}%"></i></div>
          </div>
        </div>
      `
    })
    .join('')
  nativeResult.innerHTML =
    groups +
    `<p class="bench-verdict ${allPass ? 'is-pass' : 'is-fail'}">事件流全部快于 streaming-markdown：${allPass ? 'PASS' : 'FAIL'}</p>`
}

function runDomBenchmark(sizeBytes) {
  const doc = createBenchmarkDocument(sizeBytes)
  const text = doc.text
  let blackhole = 0
  const rows = []

  for (const chunkSize of chunkSizes) {
    const chunks = Math.ceil(text.length / chunkSize)
    const [smothMs, smdMs] = measureAlternating(
      [
        () => {
          const root = document.createElement('div')
          const handler = createSmothDomHandler(root)
          const stream = createMarkdownStream(handler)
          for (let offset = 0; offset < text.length; offset += chunkSize) {
            stream.write(text.slice(offset, offset + chunkSize))
          }
          stream.end()
          blackhole += root.childNodes.length
        },
        () => {
          const root = document.createElement('div')
          const parser = smd.parser(smd.default_renderer(root))
          for (let offset = 0; offset < text.length; offset += chunkSize) {
            smd.parser_write(parser, text.slice(offset, offset + chunkSize))
          }
          smd.parser_end(parser)
          blackhole += root.childNodes.length
        },
      ],
      2,
      5,
    )
    rows.push({ chunkSize, chunks, smothMs, smdMs })
  }
  if (blackhole < 0) console.log(blackhole)

  const allPass = rows.every((row) => row.smothMs < row.smdMs)
  domDoc.textContent = `${doc.label} / ${doc.bytes} 字节`
  domResult.innerHTML =
    rows
      .map((row) =>
        renderPairRows(
          `${row.chunkSize} 字符 / 片（${row.chunks} 片）`,
          '离屏 div：createSmothDomHandler (Text.appendData) vs smd.default_renderer',
          row.smothMs,
          row.smdMs,
          'streaming-markdown',
        ),
      )
      .join('') +
    `<p class="bench-verdict ${allPass ? 'is-pass' : 'is-fail'}">原生 DOM 端到端全部快于 streaming-markdown：${allPass ? 'PASS' : 'FAIL'}</p>`
}

function renderReparse(rows) {
  const head = `<div class="bench-table-head"><span>竞品</span>${rows
    .map((row) => `<span>${row.chunkSize} 字符</span>`)
    .join('')}</div>`
  const smothRow = `<div class="bench-table-row is-highlight"><span>smoth-mark engine</span>${rows
    .map((row) => `<span>${formatDuration(row.smothMilliseconds)}</span>`)
    .join('')}</div>`
  const body = `<div class="bench-table-row"><span>commonmark</span>${rows
    .map((row) => {
      const parser = row.parsers[0]
      return `<span>${formatDuration(parser.milliseconds)}<em>${formatSpeedup(parser.milliseconds, row.smothMilliseconds)}</em></span>`
    })
    .join('')}</div>`
  const allLead = rows.every((row) => row.parsers[0].milliseconds / row.smothMilliseconds >= 10)
  reparseResult.innerHTML = `
    <div class="bench-table">${head}${smothRow}${body}</div>
    <p class="bench-verdict ${allLead ? 'is-pass' : 'is-fail'}">
      createMarkdownEngine 对 commonmark 逐片重解析 ≥10× 领先：${allLead ? 'PASS' : 'FAIL'}
    </p>
  `
}

function finishRun() {
  running = false
  runButton.disabled = false
  runButton.textContent = '▶ 再次测量'
}

function start() {
  if (running) return
  if (worker) worker.terminate()
  resetResults()
  running = true
  runButton.disabled = true
  runButton.textContent = '测量中…'
  statusEl.textContent = '启动 Worker…'
  setProgress(5)

  const sizeBytes = Number(sizeSelect.value)
  worker = new Worker(new URL('./bench-worker.js', import.meta.url), { type: 'module' })
  worker.onmessage = (event) => {
    const message = event.data
    if (message.type === 'progress') {
      statusEl.textContent = message.text
      return
    }
    if (message.type === 'one-shot') {
      renderOneShot(message.data)
      oneShotDoc.textContent = `${message.document.label} / ${message.document.bytes} 字节`
      setProgress(25)
      statusEl.textContent = '全量解析完成'
      return
    }
    if (message.type === 'native') {
      renderNative(message.data)
      nativeDoc.textContent = `${message.document.label} / ${message.document.bytes} 字节`
      setProgress(55)
      statusEl.textContent = '原生流式完成'
      return
    }
    if (message.type === 'reparse') {
      renderReparse(message.data)
      setProgress(75)
      statusEl.textContent = '开始主线程原生 DOM 端到端测量…'
      setTimeout(() => {
        try {
          runDomBenchmark(sizeBytes)
          setProgress(100)
          statusEl.textContent = '测量完成'
        } catch (error) {
          statusEl.textContent = `DOM 测量失败：${error instanceof Error ? error.message : String(error)}`
          setProgress(0)
        } finally {
          finishRun()
        }
      }, 16)
      return
    }
    if (message.type === 'error') {
      statusEl.textContent = `测量失败：${message.message}`
      finishRun()
      setProgress(0)
    }
  }
  worker.onerror = (event) => {
    statusEl.textContent = `Worker 错误：${event.message}`
    finishRun()
    setProgress(0)
  }
  worker.postMessage({ type: 'run', sizeBytes })
}

runButton.addEventListener('click', start)

sizeSelect.addEventListener('change', () => {
  if (running) {
    statusEl.textContent = '测量中，完成后可切换规模重新运行'
    return
  }
  resetResults()
  statusEl.textContent = '规模已变更，点击开始重新测量'
})

resetResults()
runButton.disabled = false
initLiveArena()
