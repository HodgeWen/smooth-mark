import * as smd from 'streaming-markdown'
import { createBenchmarkDocument } from '../benchmarks/documents.ts'
import { createSmoothDomHandler, escapeHtml } from '../benchmarks/html-render.ts'
import { formatDuration, formatSpeedup, median } from '../benchmarks/timing.ts'
import { createMarkdownStream } from '../src/index.ts'
import { initLiveArena } from './live-arena.js'

const $ = (id) => document.getElementById(id)

const CHUNK_SIZES = [4, 8, 16]
const WORKER_COOLDOWN_MS = 160
const DOM_COOLDOWN_MS = 220

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function nextFrames(count = 2) {
  return new Promise((resolve) => {
    let remaining = count
    const step = () => {
      remaining--
      if (remaining <= 0) resolve()
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

function ratioBadge(other, smooth, minLead = 1) {
  if (smooth === null || other === null) return '<span class="muted">—</span>'
  const ratio = smooth > 0 ? other / smooth : Infinity
  const pass = ratio >= minLead
  const label =
    minLead > 1
      ? `${formatSpeedup(other, smooth)}`
      : ratio >= 1
        ? `${ratio.toFixed(2)}× 快`
        : `${(1 / ratio).toFixed(2)}× 慢`
  return `<span class="badge ${pass ? 'is-pass' : 'is-fail'}">${escapeHtml(label)}</span>`
}

function fmtCell(value) {
  if (value === null) return '<span class="muted">等待</span>'
  if (value === 'running') return '<span class="is-running">运行中…</span>'
  return formatDuration(value)
}

function initSteadyBenchmark(onBeforeStart) {
  const sizeSelect = $('bench-size')
  const runButton = $('bench-run')
  const stopButton = $('bench-stop')
  const statusEl = $('bench-status')
  const progressBar = $('bench-progress-bar')
  const oneShotEl = $('one-shot-result')
  const streamEl = $('stream-result')
  const reparseEl = $('reparse-result')
  const markstreamOneShotEl = $('markstream-one-shot-result')
  const markstreamStreamEl = $('markstream-stream-result')
  const markstreamLatencyEl = $('markstream-latency-result')
  const docMetaEl = $('steady-doc-meta')

  let activeWorker = null
  let running = false
  let runToken = 0

  let state = createEmptyState(10240)

  function createEmptyState(sizeBytes) {
    const doc = createBenchmarkDocument(sizeBytes)
    return {
      doc,
      oneShot: [
        { mode: 'core', label: '纯核心解析', smooth: null, cm: null },
        { mode: 'html', label: 'HTML 端到端', smooth: null, cm: null },
      ],
      stream: CHUNK_SIZES.flatMap((chunkSize) => [
        { chunkSize, kind: 'pure', label: '纯事件流', smooth: null, smd: null, engine: null },
        { chunkSize, kind: 'html', label: 'HTML 端到端', smooth: null, smd: null, engine: null },
        { chunkSize, kind: 'dom', label: '离屏 DOM', smooth: null, smd: null, engine: null },
      ]),
      reparse: CHUNK_SIZES.map((chunkSize) => ({
        chunkSize,
        engine: null,
        cm: null,
      })),
      markstreamOneShot: {
        smooth: null,
        ms: null,
      },
      markstreamStream: [
        {
          pattern: 'fixed-16',
          label: '16 字符',
          chunks: null,
          smooth: null,
          ms: null,
          smoothLatency: null,
          msLatency: null,
        },
        {
          pattern: 'cycle',
          label: '不定长 61–233',
          chunks: null,
          smooth: null,
          ms: null,
          smoothLatency: null,
          msLatency: null,
        },
        {
          pattern: 'equal-120',
          label: '120 等分',
          chunks: null,
          smooth: null,
          ms: null,
          smoothLatency: null,
          msLatency: null,
        },
      ],
    }
  }

  function renderTables() {
    docMetaEl.textContent = `${state.doc.label}（${state.doc.bytes} 字节 / ${state.doc.sections} 小节）`

    const oneShotRows = state.oneShot
      .map(
        (row) => `
          <tr>
            <td>${escapeHtml(row.label)}</td>
            <td class="num is-accent">${fmtCell(row.smooth)}</td>
            <td class="num">${fmtCell(row.cm)}</td>
            <td class="num">${ratioBadge(
              typeof row.cm === 'number' ? row.cm : null,
              typeof row.smooth === 'number' ? row.smooth : null,
            )}</td>
          </tr>
        `,
      )
      .join('')
    oneShotEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>口径</th>
            <th class="num">smooth-mark（全扩展）</th>
            <th class="num">commonmark</th>
            <th class="num">对比</th>
          </tr>
        </thead>
        <tbody>${oneShotRows}</tbody>
      </table>
    `

    const streamRows = state.stream
      .map((row) => {
        const smoothNum = typeof row.smooth === 'number' ? row.smooth : null
        const smdNum = typeof row.smd === 'number' ? row.smd : null
        const engineCell =
          row.kind === 'pure' ? fmtCell(row.engine) : '<span class="muted">—</span>'
        return `
          <tr>
            <td>${row.chunkSize} 字符</td>
            <td>${escapeHtml(row.label)}</td>
            <td class="num is-accent">${fmtCell(row.smooth)}</td>
            <td class="num">${fmtCell(row.smd)}</td>
            <td class="num">${ratioBadge(smdNum, smoothNum)}</td>
            <td class="num">${engineCell}</td>
          </tr>
        `
      })
      .join('')
    streamEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>分片</th>
            <th>口径</th>
            <th class="num">smooth-stream</th>
            <th class="num">streaming-markdown</th>
            <th class="num">对比</th>
            <th class="num">engine 参考</th>
          </tr>
        </thead>
        <tbody>${streamRows}</tbody>
      </table>
    `

    const reparseRows = state.reparse
      .map(
        (row) => `
          <tr>
            <td>${row.chunkSize} 字符</td>
            <td class="num is-accent">${fmtCell(row.engine)}</td>
            <td class="num">${fmtCell(row.cm)}</td>
            <td class="num">${ratioBadge(
              typeof row.cm === 'number' ? row.cm : null,
              typeof row.engine === 'number' ? row.engine : null,
              10,
            )}</td>
          </tr>
        `,
      )
      .join('')
    reparseEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>分片（固定 10 KB）</th>
            <th class="num">smooth-engine</th>
            <th class="num">commonmark 逐片重解析</th>
            <th class="num">领先（门禁 ≥10×）</th>
          </tr>
        </thead>
        <tbody>${reparseRows}</tbody>
      </table>
    `

    markstreamOneShotEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>口径</th>
            <th class="num">smooth-mark（全扩展）</th>
            <th class="num">markstream-vue parser</th>
            <th class="num">对比</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>纯核心解析</td>
            <td class="num is-accent">${fmtCell(state.markstreamOneShot.smooth)}</td>
            <td class="num">${fmtCell(state.markstreamOneShot.ms)}</td>
            <td class="num">${ratioBadge(
              typeof state.markstreamOneShot.ms === 'number' ? state.markstreamOneShot.ms : null,
              typeof state.markstreamOneShot.smooth === 'number'
                ? state.markstreamOneShot.smooth
                : null,
            )}</td>
          </tr>
        </tbody>
      </table>
    `

    const markstreamStreamRows = state.markstreamStream
      .map((row) => {
        const smoothNum = typeof row.smooth === 'number' ? row.smooth : null
        const msNum = typeof row.ms === 'number' ? row.ms : null
        return `
          <tr>
            <td>${escapeHtml(row.label)}</td>
            <td class="num">${row.chunks ?? '<span class="muted">—</span>'}</td>
            <td class="num is-accent">${fmtCell(row.smooth)}</td>
            <td class="num">${fmtCell(row.ms)}</td>
            <td class="num">${ratioBadge(msNum, smoothNum)}</td>
          </tr>
        `
      })
      .join('')
    markstreamStreamEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>分片方式</th>
            <th class="num">片数</th>
            <th class="num">smooth-engine</th>
            <th class="num">markstream-vue parser</th>
            <th class="num">对比</th>
          </tr>
        </thead>
        <tbody>${markstreamStreamRows}</tbody>
      </table>
    `

    const latencyCell = (latency, key) =>
      fmtCell(latency && typeof latency[key] === 'number' ? latency[key] : null)
    const markstreamLatencyRows = state.markstreamStream
      .map(
        (row) => `
          <tr>
            <td>${escapeHtml(row.label)}</td>
            <td class="num is-accent">${latencyCell(row.smoothLatency, 'chunkP50Ms')}</td>
            <td class="num is-accent">${latencyCell(row.smoothLatency, 'chunkP95Ms')}</td>
            <td class="num is-accent">${latencyCell(row.smoothLatency, 'chunkMaxMs')}</td>
            <td class="num is-accent">${latencyCell(row.smoothLatency, 'finalFlushMs')}</td>
            <td class="num">${latencyCell(row.msLatency, 'chunkP50Ms')}</td>
            <td class="num">${latencyCell(row.msLatency, 'chunkP95Ms')}</td>
            <td class="num">${latencyCell(row.msLatency, 'chunkMaxMs')}</td>
            <td class="num">${latencyCell(row.msLatency, 'finalFlushMs')}</td>
          </tr>
        `,
      )
      .join('')
    markstreamLatencyEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th>分片方式</th>
            <th class="num">smooth p50</th>
            <th class="num">smooth p95</th>
            <th class="num">smooth max</th>
            <th class="num">smooth final</th>
            <th class="num">ms p50</th>
            <th class="num">ms p95</th>
            <th class="num">ms max</th>
            <th class="num">ms final</th>
          </tr>
        </thead>
        <tbody>${markstreamLatencyRows}</tbody>
      </table>
    `
  }

  function runInFreshWorker(task, token, fullPayload = false) {
    return new Promise((resolve, reject) => {
      if (token !== runToken) {
        reject(new Error('cancelled'))
        return
      }
      const worker = new Worker(new URL('./bench-worker.js', import.meta.url), { type: 'module' })
      activeWorker = worker
      worker.onmessage = (event) => {
        worker.terminate()
        if (activeWorker === worker) activeWorker = null
        if (token !== runToken) {
          reject(new Error('cancelled'))
          return
        }
        const payload = event.data
        if (!payload?.ok) reject(new Error(payload?.message || 'Worker 执行失败'))
        else resolve(fullPayload ? payload : payload.medianMs)
      }
      worker.onerror = (event) => {
        worker.terminate()
        if (activeWorker === worker) activeWorker = null
        reject(new Error(event.message || 'Worker 错误'))
      }
      worker.postMessage(task)
    })
  }

  function measureDomSingle(run) {
    for (let i = 0; i < 2; i++) run()
    const samples = []
    for (let i = 0; i < 5; i++) {
      const start = performance.now()
      run()
      samples.push(performance.now() - start)
    }
    return median(samples)
  }

  function stop(reason = '已停止') {
    runToken++
    if (activeWorker) {
      activeWorker.terminate()
      activeWorker = null
    }
    running = false
    runButton.disabled = false
    stopButton.disabled = true
    sizeSelect.disabled = false
    statusEl.textContent = reason
  }

  async function start() {
    if (running) return
    onBeforeStart()
    const sizeBytes = Number(sizeSelect.value) || 10240
    state = createEmptyState(sizeBytes)
    renderTables()

    running = true
    const token = ++runToken
    runButton.disabled = true
    stopButton.disabled = false
    sizeSelect.disabled = true
    progressBar.style.width = '0%'

    const steps = []

    for (const row of state.oneShot) {
      steps.push({
        label: `全量 · ${row.label} · smooth-mark`,
        markRunning: () => {
          row.smooth = 'running'
        },
        run: async () => {
          row.smooth = await runInFreshWorker(
            { kind: 'oneshot', sizeBytes, mode: row.mode, lib: 'smooth-mark' },
            token,
          )
        },
      })
      steps.push({
        label: `全量 · ${row.label} · commonmark`,
        markRunning: () => {
          row.cm = 'running'
        },
        run: async () => {
          row.cm = await runInFreshWorker(
            { kind: 'oneshot', sizeBytes, mode: row.mode, lib: 'commonmark' },
            token,
          )
        },
      })
    }

    for (const row of state.stream) {
      if (row.kind === 'dom') continue
      steps.push({
        label: `流式 ${row.chunkSize}字 · ${row.label} · smooth-stream`,
        markRunning: () => {
          row.smooth = 'running'
        },
        run: async () => {
          row.smooth = await runInFreshWorker(
            {
              kind: 'stream',
              sizeBytes,
              chunkSize: row.chunkSize,
              mode: row.kind,
              lib: 'smooth-mark',
            },
            token,
          )
        },
      })
      steps.push({
        label: `流式 ${row.chunkSize}字 · ${row.label} · streaming-markdown`,
        markRunning: () => {
          row.smd = 'running'
        },
        run: async () => {
          row.smd = await runInFreshWorker(
            {
              kind: 'stream',
              sizeBytes,
              chunkSize: row.chunkSize,
              mode: row.kind,
              lib: 'streaming-markdown',
            },
            token,
          )
        },
      })
      if (row.kind === 'pure') {
        steps.push({
          label: `流式 ${row.chunkSize}字 · smooth-engine 参考`,
          markRunning: () => {
            row.engine = 'running'
          },
          run: async () => {
            row.engine = await runInFreshWorker(
              {
                kind: 'stream',
                sizeBytes,
                chunkSize: row.chunkSize,
                mode: 'pure',
                lib: 'smooth-engine',
              },
              token,
            )
            if (sizeBytes === 10240) {
              const target = state.reparse.find((item) => item.chunkSize === row.chunkSize)
              if (target) target.engine = row.engine
            }
          },
        })
      }
    }

    // 离屏 DOM 按库顺序独占运行，每库间留冷却时间，避免交替 GC 干扰。
    const text = state.doc.text
    for (const row of state.stream) {
      if (row.kind !== 'dom') continue
      const chunkSize = row.chunkSize
      steps.push({
        label: `离屏 DOM ${chunkSize}字 · smooth-stream`,
        cooldownMs: DOM_COOLDOWN_MS,
        markRunning: () => {
          row.smooth = 'running'
        },
        run: async () => {
          await nextFrames(2)
          let blackhole = 0
          row.smooth = measureDomSingle(() => {
            const root = document.createElement('div')
            const stream = createMarkdownStream(createSmoothDomHandler(root))
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              stream.write(text.slice(offset, offset + chunkSize))
            }
            stream.end()
            blackhole += root.childNodes.length
            root.textContent = ''
          })
          if (blackhole < 0) console.log(blackhole)
        },
      })
      steps.push({
        label: `离屏 DOM ${chunkSize}字 · streaming-markdown`,
        cooldownMs: DOM_COOLDOWN_MS,
        markRunning: () => {
          row.smd = 'running'
        },
        run: async () => {
          await nextFrames(2)
          let blackhole = 0
          row.smd = measureDomSingle(() => {
            const root = document.createElement('div')
            const parser = smd.parser(smd.default_renderer(root))
            for (let offset = 0; offset < text.length; offset += chunkSize) {
              smd.parser_write(parser, text.slice(offset, offset + chunkSize))
            }
            smd.parser_end(parser)
            blackhole += root.childNodes.length
            root.textContent = ''
          })
          if (blackhole < 0) console.log(blackhole)
        },
      })
    }

    for (const row of state.reparse) {
      if (sizeBytes !== 10240) {
        steps.push({
          label: `10 KB 增量参考 ${row.chunkSize}字 · smooth-engine`,
          markRunning: () => {
            row.engine = 'running'
          },
          run: async () => {
            row.engine = await runInFreshWorker(
              {
                kind: 'stream',
                sizeBytes: 10240,
                chunkSize: row.chunkSize,
                mode: 'pure',
                lib: 'smooth-engine',
              },
              token,
            )
          },
        })
      }
      steps.push({
        label: `10 KB 逐片重解析 ${row.chunkSize}字 · commonmark`,
        markRunning: () => {
          row.cm = 'running'
        },
        run: async () => {
          row.cm = await runInFreshWorker(
            { kind: 'reparse', sizeBytes: 10240, chunkSize: row.chunkSize },
            token,
          )
        },
      })
    }

    steps.push({
      label: 'markstream 对比 · 全量解析 · smooth-mark',
      markRunning: () => {
        state.markstreamOneShot.smooth = 'running'
      },
      run: async () => {
        state.markstreamOneShot.smooth = await runInFreshWorker(
          { kind: 'markstream-oneshot', sizeBytes, lib: 'smooth-mark' },
          token,
        )
      },
    })
    steps.push({
      label: 'markstream 对比 · 全量解析 · markstream-vue parser',
      markRunning: () => {
        state.markstreamOneShot.ms = 'running'
      },
      run: async () => {
        state.markstreamOneShot.ms = await runInFreshWorker(
          { kind: 'markstream-oneshot', sizeBytes, lib: 'markstream' },
          token,
        )
      },
    })
    for (const row of state.markstreamStream) {
      steps.push({
        label: `markstream 对比 · 流式 ${row.label} · smooth-engine`,
        markRunning: () => {
          row.smooth = 'running'
        },
        run: async () => {
          const payload = await runInFreshWorker(
            {
              kind: 'markstream-stream',
              sizeBytes,
              chunkPattern: row.pattern,
              lib: 'smooth-engine',
            },
            token,
            true,
          )
          row.chunks = payload.chunks
          row.smoothLatency = payload
          row.smooth = payload.medianMs
        },
      })
      steps.push({
        label: `markstream 对比 · 流式 ${row.label} · markstream-vue parser`,
        markRunning: () => {
          row.ms = 'running'
        },
        run: async () => {
          const payload = await runInFreshWorker(
            {
              kind: 'markstream-stream',
              sizeBytes,
              chunkPattern: row.pattern,
              lib: 'markstream',
            },
            token,
            true,
          )
          row.chunks = payload.chunks
          row.msLatency = payload
          row.ms = payload.medianMs
        },
      })
    }

    try {
      for (let i = 0; i < steps.length; i++) {
        if (token !== runToken) return
        const step = steps[i]
        if (i > 0) {
          const cool = step.cooldownMs ?? WORKER_COOLDOWN_MS
          statusEl.textContent = `[${i}/${steps.length}] 冷却 ${cool} ms，释放堆与 CPU…`
          await sleep(cool)
          if (token !== runToken) return
        }
        step.markRunning()
        renderTables()
        statusEl.textContent = `[${i + 1}/${steps.length}] 独占运行：${step.label}`
        await step.run()
        if (token !== runToken) return
        progressBar.style.width = `${Math.round(((i + 1) / steps.length) * 100)}%`
        renderTables()
      }
      running = false
      runButton.disabled = false
      stopButton.disabled = true
      sizeSelect.disabled = false
      runButton.textContent = '▶ 再次测量'
      statusEl.textContent = `全部完成（共 ${steps.length} 项顺序独占测量）`
    } catch (error) {
      if (token !== runToken) return
      stop(`测量失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  runButton.addEventListener('click', () => void start())
  stopButton.addEventListener('click', () => stop('已手动停止'))
  sizeSelect.addEventListener('change', () => {
    if (running) return
    state = createEmptyState(Number(sizeSelect.value) || 10240)
    progressBar.style.width = '0%'
    statusEl.textContent = '规模已切换，点击开始顺序测量'
    renderTables()
  })

  renderTables()
  return {
    isRunning: () => running,
    stop: () => {
      if (running) stop('已暂停（切换至其他测试）')
    },
  }
}

// ---------- 顶层双 Tab 管理 ----------

const tabButtons = Array.from(document.querySelectorAll('[data-bench-tab]'))
const tabPanels = Array.from(document.querySelectorAll('[data-bench-panel]'))

function activateTab(name) {
  for (const button of tabButtons) {
    const active = button.dataset.benchTab === name
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-selected', String(active))
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.dataset.benchPanel !== name
  }
}

for (const button of tabButtons) {
  button.addEventListener('click', () => activateTab(button.dataset.benchTab))
}

let steadyController = null
const arenaController = initLiveArena({
  onBeforeStart: () => {
    steadyController?.stop()
  },
})

steadyController = initSteadyBenchmark(() => {
  arenaController?.stop()
})

activateTab('arena')
