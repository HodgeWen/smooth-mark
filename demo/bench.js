import { formatDuration, formatSpeedup } from '../benchmarks/timing.ts'
import { escapeHtml } from './renderer.js'

const $ = (id) => document.getElementById(id)
const sizeSelect = $('bench-size')
const runButton = $('bench-run')
const statusEl = $('bench-status')
const progressBar = $('bench-progress-bar')
const oneShotResult = $('one-shot-result')
const nativeResult = $('native-result')
const reparseResult = $('reparse-result')
const oneShotDoc = $('one-shot-doc')
const nativeDoc = $('native-doc')

let worker = null
let running = false

const placeholder = '<p class="placeholder">点击「开始测量」后显示结果。</p>'

function setProgress(percent) {
  progressBar.style.width = `${percent}%`
}

function resetResults() {
  oneShotResult.innerHTML = placeholder
  nativeResult.innerHTML = placeholder
  reparseResult.innerHTML = placeholder
  oneShotDoc.textContent = '—'
  nativeDoc.textContent = '—'
  setProgress(0)
}

function highlight(name) {
  return name === 'smoth-mark' ? ' is-highlight' : ''
}

function renderOneShot(rows) {
  const sorted = [...rows].sort((left, right) => left.milliseconds - right.milliseconds)
  const baseline = rows.find((row) => row.name === 'smoth-mark')?.milliseconds ?? 0
  const max = Math.max(...rows.map((row) => row.milliseconds), baseline)
  oneShotResult.innerHTML = sorted
    .map((row) => {
      const ratio = baseline === 0 ? 1 : row.milliseconds / baseline
      const slow = row.name !== 'smoth-mark' && ratio > 1
      return `
        <div class="bench-row${highlight(row.name)}">
          <div class="bench-row-head">
            <span class="bench-name">${escapeHtml(row.name)}</span>
            <span class="bench-value">${formatDuration(row.milliseconds)}</span>
            <span class="bench-ratio ${slow ? 'is-slow' : ''}">${
              row.name === 'smoth-mark' ? 'baseline' : `${ratio.toFixed(2)}×`
            }</span>
          </div>
          <div class="bench-track"><i class="${slow ? 'is-slow' : ''}" style="width:${Math.max(2, (row.milliseconds / max) * 100)}%"></i></div>
          <span class="bench-note">${escapeHtml(row.note)}</span>
        </div>
      `
    })
    .join('')
}

function renderNative(rows) {
  const groups = new Map()
  for (const row of rows) {
    const list = groups.get(row.chunkSize) ?? []
    list.push(row)
    groups.set(row.chunkSize, list)
  }
  nativeResult.innerHTML = [...groups.entries()]
    .map(([chunkSize, items]) => {
      const max = Math.max(...items.map((item) => item.cumulative))
      const lines = items
        .map(
          (item) => `
            <div class="bench-row${highlight(item.name)}">
              <div class="bench-row-head">
                <span class="bench-name">${escapeHtml(item.name)}</span>
                <span class="bench-value">${formatDuration(item.cumulative)}</span>
                <span class="bench-ratio">平均 ${formatDuration(item.cumulative / item.chunks)}/片</span>
              </div>
              <div class="bench-track"><i style="width:${Math.max(1, (item.cumulative / max) * 100)}%"></i></div>
              <span class="bench-note">${escapeHtml(item.note)} · ${item.chunks} 片</span>
            </div>
          `,
        )
        .join('')
      return `<div class="bench-group"><h3>${chunkSize} 字符 / 片</h3>${lines}</div>`
    })
    .join('')
}

function renderReparse(rows) {
  const names = rows[0]?.parsers.map((parser) => parser.name) ?? []
  const head = `<div class="bench-table-head"><span>竞品</span>${rows
    .map((row) => `<span>${row.chunkSize} 字符</span>`)
    .join('')}</div>`
  const smothRow = `<div class="bench-table-row is-highlight"><span>smoth-mark</span>${rows
    .map((row) => `<span>${formatDuration(row.smothMilliseconds)}</span>`)
    .join('')}</div>`
  const body = names
    .map((name, index) => {
      const cells = rows
        .map((row) => {
          const parser = row.parsers[index]
          return `<span>${formatDuration(parser.milliseconds)}<em>${formatSpeedup(parser.milliseconds, row.smothMilliseconds)}</em></span>`
        })
        .join('')
      return `<div class="bench-table-row"><span>${escapeHtml(name)}</span>${cells}</div>`
    })
    .join('')
  const allLead = rows.every((row) =>
    row.parsers.every((parser) => parser.milliseconds / row.smothMilliseconds >= 8),
  )
  reparseResult.innerHTML = `
    <div class="bench-table">${head}${smothRow}${body}</div>
    <p class="bench-verdict ${allLead ? 'is-pass' : 'is-fail'}">
      smoth-mark 对全部无增量竞品 ≥8× 领先：${allLead ? 'PASS' : 'FAIL'}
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
      setProgress(35)
      statusEl.textContent = '全量解析完成'
      return
    }
    if (message.type === 'native') {
      renderNative(message.data)
      nativeDoc.textContent = '原生流式'
      setProgress(70)
      statusEl.textContent = '原生流式完成'
      return
    }
    if (message.type === 'reparse') {
      renderReparse(message.data)
      setProgress(95)
      statusEl.textContent = '逐片重解析完成'
      return
    }
    if (message.type === 'done') {
      setProgress(100)
      statusEl.textContent = '测量完成'
      finishRun()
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
  worker.postMessage({ type: 'run', sizeBytes: Number(sizeSelect.value) })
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
