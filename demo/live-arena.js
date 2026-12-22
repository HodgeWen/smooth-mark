/**
 * 实景 AI 回复流 · 单舞台顺序独占对比控制器。
 *
 * 一次只实例化并挂载一个库到唯一舞台，按顺序逐库跑完完整 AI 流：
 *   当前库独占运行 → 采集指标与 HTML 快照 → destroy 释放 DOM/Worker → 冷却 400ms → 下一个库
 * 彻底避免多库同帧并发互抢 CPU、布局与 GC。
 */

import * as commonmark from 'commonmark'
import * as smd from 'streaming-markdown'
import { escapeHtml } from '../benchmarks/html-render.ts'
import { formatDuration } from '../benchmarks/timing.ts'
import {
  container,
  createMarkdownEngine,
  createMarkdownRenderer,
  createStreamCoalescer,
  gfm,
  html,
  math,
} from '../src/index.ts'
import { createAiStreamCorpus, splitAiChunks } from './ai-corpus.js'
import { createChatStreamRenderer } from './chat-renderer.js'
import { createCssCodeHighlighter } from './css-highlighter.js'
import { htmlRenderer } from './renderer.js'
import { createStreamVirtualizer } from './stream-virtualizer.js'
import { FRAME_BUDGET_MS, percentile } from './virtual-core.js'
import { createWorkerClient } from './worker-client.js'

const extensions = [gfm(), math(), html(), container()]

const COOLDOWN_MS = 400

const CADENCES = {
  'ai-normal': { label: '常规 AI 流（2 片/帧）', chunksPerFrame: 2 },
  'ai-fast': { label: '高速 AI 流（6 片/帧）', chunksPerFrame: 6 },
  'ultra-500': { label: '极速 500 tok/s', charsPerSecond: 2000 },
  stress: { label: '高压竞速（32 片/帧）', chunksPerFrame: 32 },
  burst: { label: '全速直跑（64 片/帧）', chunksPerFrame: 64 },
}

const FRAME_STRATEGY_PATCHES = {
  adaptive: { mode: 'adaptive', minIntervalMs: 16, maxIntervalMs: 50 },
  16: { mode: 'fixed', intervalMs: 16 },
  50: { mode: 'fixed', intervalMs: 50 },
  200: { mode: 'fixed', intervalMs: 200 },
  1000: { mode: 'fixed', intervalMs: 1000 },
}

const LANE_DEFS = [
  {
    id: 'smooth-stream',
    title: 'smooth-mark · stream',
    tag: '零 AST 虚拟化',
    isSmooth: true,
    isVirtualized: true,
  },
  {
    id: 'smooth-engine',
    title: 'smooth-mark · engine',
    tag: 'Patch 增量 + 虚拟化',
    isSmooth: true,
    isVirtualized: true,
  },
  {
    id: 'smd',
    title: 'streaming-markdown',
    tag: '原生 DOM 直写',
    isSmooth: false,
    isVirtualized: false,
  },
  {
    id: 'commonmark',
    title: 'commonmark',
    tag: '帧合批全量重建',
    isSmooth: false,
    isVirtualized: false,
  },
]

const BLOCK_TAG_BREAK =
  /<\/(?:p|h[1-6]|li|ul|ol|blockquote|pre|tr|table|div|section|figure|details|summary|equation-block)>|<hr\s*\/?>|<br\s*\/?>/gi

function formatHtmlForView(raw) {
  if (!raw) return ''
  return raw.replace(BLOCK_TAG_BREAK, '$&\n').trimEnd()
}

function formatBytes(bytes) {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function nextFrames(count = 2) {
  return new Promise((resolve) => {
    let remaining = count
    const tick = () => {
      remaining--
      if (remaining <= 0) resolve()
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

// ---------- 各库独立适配器（按需创建，跑完彻底 destroy） ----------

function createBasicMetrics() {
  return {
    totalMs: 0,
    peakFrameMs: 0,
    droppedFrames: 0,
    commitFrames: 0,
    inputChunks: 0,
    mainParseMs: 0,
    workerParseMs: 0,
    frameTimes: [],
  }
}

function recordWorkFrame(metrics, elapsed) {
  metrics.totalMs += elapsed
  metrics.mainParseMs += elapsed
  metrics.frameTimes.push(elapsed)
  if (elapsed > metrics.peakFrameMs) metrics.peakFrameMs = elapsed
  if (elapsed > FRAME_BUDGET_MS) metrics.droppedFrames++
  metrics.commitFrames++
}

function createLaneSession(id, mountEl, scrollEl, options) {
  if (id === 'commonmark') {
    const parser = new commonmark.Parser()
    const renderer = new commonmark.HtmlRenderer()
    const metrics = createBasicMetrics()
    let buffer = ''
    let rebuilds = 0
    return {
      writeBatch(batch) {
        for (let i = 0; i < batch.length; i++) buffer += batch[i]
        metrics.inputChunks += batch.length
        const start = performance.now()
        mountEl.innerHTML = renderer.render(parser.parse(buffer))
        recordWorkFrame(metrics, performance.now() - start)
        rebuilds++
      },
      finish() {
        if (!buffer) return
        const start = performance.now()
        mountEl.innerHTML = renderer.render(parser.parse(buffer))
        recordWorkFrame(metrics, performance.now() - start)
        rebuilds++
      },
      getStats: () => ({
        ...metrics,
        p95Ms: percentile(metrics.frameTimes, 0.95),
        mountedBlocks: null,
        totalBlocks: null,
        summary: `重建 ${rebuilds} 次`,
      }),
      getFullHtml: () => mountEl.innerHTML,
      destroy() {
        buffer = ''
        mountEl.innerHTML = ''
      },
    }
  }

  if (id === 'smd') {
    const metrics = createBasicMetrics()
    let parser = smd.parser(smd.default_renderer(mountEl))
    let writes = 0
    return {
      writeBatch(batch) {
        const start = performance.now()
        for (let i = 0; i < batch.length; i++) smd.parser_write(parser, batch[i])
        recordWorkFrame(metrics, performance.now() - start)
        writes += batch.length
        metrics.inputChunks += batch.length
      },
      finish() {
        if (!parser) return
        const start = performance.now()
        smd.parser_end(parser)
        recordWorkFrame(metrics, performance.now() - start)
      },
      getStats: () => ({
        ...metrics,
        p95Ms: percentile(metrics.frameTimes, 0.95),
        mountedBlocks: null,
        totalBlocks: null,
        summary: `直写 ${writes} 片`,
      }),
      getFullHtml: () => mountEl.innerHTML,
      destroy() {
        parser = null
        mountEl.innerHTML = ''
      },
    }
  }

  if (id === 'smooth-stream') {
    const highlighter = createCssCodeHighlighter({ enabled: options.highlight })
    const virtualizer = createStreamVirtualizer({ mountEl, scrollEl, highlighter })
    virtualizer.configure(options.strategyPatch)
    let inputChunks = 0
    return {
      writeBatch(batch) {
        inputChunks += batch.length
        for (let i = 0; i < batch.length; i++) virtualizer.push(batch[i])
      },
      finish() {
        virtualizer.end(true)
      },
      readMetrics: () => virtualizer.readMetrics(),
      commitScroll: (autoScroll) => virtualizer.commitScroll(autoScroll),
      onScroll: () => virtualizer.onScroll(),
      getStats() {
        const s = virtualizer.getStats()
        return {
          totalMs: s.totalMs,
          peakFrameMs: s.peakFrameMs,
          p95Ms: s.p95Ms,
          droppedFrames: s.droppedFrames,
          commitFrames: s.commitFrames,
          inputChunks,
          mainParseMs: s.parseMs,
          workerParseMs: 0,
          mountedBlocks: s.mountedBlocks,
          totalBlocks: s.totalBlocks,
          summary: `挂 ${s.mountedBlocks}/${s.totalBlocks} 块 · ${s.commitFrames} 帧`,
        }
      },
      getFullHtml: () => virtualizer.getFullHtml(),
      destroy() {
        virtualizer.destroy()
        highlighter.destroy()
        mountEl.innerHTML = ''
      },
    }
  }

  // smooth-engine：本地或 Worker 模式
  const highlighter = createCssCodeHighlighter({ enabled: options.highlight })
  if (options.workerMode) {
    const client = createWorkerClient({
      mountEl,
      scrollEl,
      highlighter,
      coalesce: options.strategyPatch,
    })
    return {
      writeBatch: (batch) => client.writeBatch(batch),
      finish: () => client.finish(),
      readMetrics: () => client.readMetrics(),
      commitScroll: (autoScroll) => client.commitScroll(autoScroll),
      onScroll: () => client.onScroll(),
      getStats() {
        const s = client.getStats()
        return {
          totalMs: s.totalMs,
          peakFrameMs: s.peakFrameMs,
          p95Ms: s.p95Ms,
          droppedFrames: s.droppedFrames,
          commitFrames: s.commitFrames,
          inputChunks: s.inputChunks,
          mainParseMs: s.mainParseMs,
          workerParseMs: s.workerParseMs,
          mountedBlocks: s.mountedBlocks,
          totalBlocks: s.totalBlocks,
          summary: `Worker ${s.commitFrames} 帧 · 挂 ${s.mountedBlocks}/${s.totalBlocks} 块`,
        }
      },
      getFullHtml: () => client.getFullHtml(),
      destroy() {
        client.destroy()
        highlighter.destroy()
        mountEl.innerHTML = ''
      },
    }
  }

  const metrics = createBasicMetrics()
  const engine = createMarkdownEngine({
    extensions,
    inlineUnclosed: 'optimistic',
    trackPatches: true,
  })
  const renderer = createMarkdownRenderer({ renderer: htmlRenderer })
  const chatRenderer = createChatStreamRenderer({
    engine,
    renderer,
    mountEl,
    scrollEl,
    highlighter,
  })
  chatRenderer.reset()
  let alive = true
  const coalescer = createStreamCoalescer({
    ...options.strategyPatch,
    onFlush(chunk) {
      if (!alive) return
      const start = performance.now()
      chatRenderer.writeFrame(chunk)
      const elapsed = performance.now() - start
      metrics.totalMs += elapsed
      metrics.frameTimes.push(elapsed)
      if (elapsed > metrics.peakFrameMs) metrics.peakFrameMs = elapsed
      if (elapsed > FRAME_BUDGET_MS) metrics.droppedFrames++
      metrics.commitFrames++
    },
    onEnd() {
      if (!alive) return
      const start = performance.now()
      chatRenderer.finishFrame()
      const elapsed = performance.now() - start
      metrics.totalMs += elapsed
      metrics.frameTimes.push(elapsed)
      if (elapsed > metrics.peakFrameMs) metrics.peakFrameMs = elapsed
      if (elapsed > FRAME_BUDGET_MS) metrics.droppedFrames++
      metrics.commitFrames++
    },
  })
  return {
    writeBatch(batch) {
      metrics.inputChunks += batch.length
      for (let i = 0; i < batch.length; i++) coalescer.push(batch[i])
    },
    finish() {
      coalescer.end(true)
    },
    readMetrics: () => chatRenderer.readMetrics(),
    commitScroll: (autoScroll) => chatRenderer.commitScroll(autoScroll),
    onScroll: () => chatRenderer.onScroll(),
    getStats() {
      const s = chatRenderer.getStats()
      return {
        totalMs: metrics.totalMs,
        peakFrameMs: metrics.peakFrameMs,
        p95Ms: percentile(metrics.frameTimes, 0.95),
        droppedFrames: metrics.droppedFrames,
        commitFrames: metrics.commitFrames,
        inputChunks: metrics.inputChunks,
        mainParseMs: s.parseMs,
        workerParseMs: 0,
        mountedBlocks: s.mountedBlocks,
        totalBlocks: s.totalBlocks,
        summary: `直写 ${s.tailAppends} / 局更 ${s.partialPatches} / 挂 ${s.mountedBlocks}/${s.totalBlocks} 块`,
      }
    },
    getFullHtml: () => chatRenderer.getFullHtml(),
    destroy() {
      alive = false
      coalescer.reset()
      chatRenderer.destroy()
      highlighter.destroy()
      mountEl.innerHTML = ''
    },
  }
}

function collectSnapshot(def, session, mountEl) {
  const stats = session.getStats()
  const rawHtml = session.getFullHtml()
  const liveElements = mountEl.querySelectorAll('*').length
  const liveCodeSpans = mountEl.querySelectorAll('pre code span').length

  let auditRoot = mountEl
  let fullElements = liveElements
  let fullCodeSpans = liveCodeSpans
  if (def.isVirtualized) {
    const template = document.createElement('template')
    template.innerHTML = rawHtml
    auditRoot = template.content
    fullElements = auditRoot.querySelectorAll('*').length
    fullCodeSpans = auditRoot.querySelectorAll('pre code span').length
  }

  return {
    id: def.id,
    title: def.title,
    isVirtualized: def.isVirtualized,
    stats,
    rawHtml,
    htmlBytes: rawHtml.length,
    liveElements,
    fullElements,
    liveCodeSpans,
    fullCodeSpans,
    headings: auditRoot.querySelectorAll('h1, h2, h3, h4, h5, h6').length,
    tables: auditRoot.querySelectorAll('table').length,
    headerCells: auditRoot.querySelectorAll('th').length,
    checkboxes: auditRoot.querySelectorAll('input[type="checkbox"]').length,
    codeBlocks: auditRoot.querySelectorAll('pre code').length,
    mathNodes: auditRoot.querySelectorAll('equation-block, equation-inline').length,
    containers: auditRoot.querySelectorAll('.container').length,
    strikes: auditRoot.querySelectorAll('del').length,
  }
}

export function initLiveArena(hooks = {}) {
  const $ = (id) => document.getElementById(id)
  const scaleSelect = $('arena-scale')
  const cadenceSelect = $('arena-cadence')
  const frameStrategySelect = $('arena-frame-strategy')
  const workerModeCheckbox = $('arena-worker-mode')
  const codeHighlightCheckbox = $('arena-code-highlight')
  const autoScrollCheckbox = $('arena-autoscroll')
  const startButton = $('arena-start')
  const stopButton = $('arena-stop')
  const resetButton = $('arena-reset')
  const statusEl = $('arena-status')
  const corpusInfo = $('arena-corpus-info')
  const progressBar = $('arena-progress-bar')
  const resultsEl = $('arena-results')
  const auditEl = $('arena-audit')
  const stageTitleEl = $('arena-stage-title')
  const stageMetaEl = $('arena-stage-meta')
  const stageBody = $('arena-stage-body')
  const stageMount = $('arena-stage-mount')
  const stageHtml = $('arena-stage-html')
  const viewRenderButton = $('arena-view-render')
  const viewHtmlButton = $('arena-view-html')
  const copyButton = $('arena-copy-html')
  const sourcePre = $('arena-source-pre')
  const libCheckboxes = Array.from(document.querySelectorAll('[data-arena-lib]'))

  if (!startButton || !stageBody || !stageMount) {
    return { stop() {} }
  }

  let corpus = null
  let chunks = []
  let viewMode = 'render'
  let running = false
  let runToken = 0
  let rafId = 0
  let activeSession = null
  let activeLaneId = null
  let activeProgress = ''
  let previewLaneId = null
  let results = new Map()
  let selectedIds = LANE_DEFS.map((d) => d.id)

  function getSelectedDefs() {
    const checked = libCheckboxes.filter((el) => el.checked).map((el) => el.dataset.arenaLib)
    selectedIds = checked.length > 0 ? checked : LANE_DEFS.map((d) => d.id)
    return LANE_DEFS.filter((def) => selectedIds.includes(def.id))
  }

  function currentOptions() {
    const key = frameStrategySelect?.value || 'adaptive'
    return {
      strategyPatch: FRAME_STRATEGY_PATCHES[key] ?? FRAME_STRATEGY_PATCHES.adaptive,
      workerMode: Boolean(workerModeCheckbox?.checked),
      highlight: codeHighlightCheckbox ? Boolean(codeHighlightCheckbox.checked) : true,
    }
  }

  function updateCorpus() {
    const targetBytes = Number(scaleSelect.value) || 24576
    corpus = createAiStreamCorpus(targetBytes)
    chunks = splitAiChunks(corpus.text)
    corpusInfo.textContent = `${corpus.label} · ${corpus.bytes} B · ${chunks.length} 片`
    if (sourcePre) sourcePre.textContent = corpus.text
  }

  function setViewMode(nextMode) {
    viewMode = nextMode
    viewRenderButton.classList.toggle('is-active', viewMode === 'render')
    viewHtmlButton.classList.toggle('is-active', viewMode === 'html')
    stageBody.classList.toggle('is-html-view', viewMode === 'html')
    if (viewMode === 'html') {
      const snap = previewLaneId ? results.get(previewLaneId) : null
      const raw = activeSession ? activeSession.getFullHtml() : (snap?.rawHtml ?? '')
      stageHtml.textContent = formatHtmlForView(raw) || '（暂无输出）'
    }
  }

  function showPreview(laneId) {
    if (running) return
    const snap = results.get(laneId)
    if (!snap) return
    previewLaneId = laneId
    stageTitleEl.textContent = `${snap.title} · 输出回放`
    stageMetaEl.textContent = `${formatDuration(snap.stats.totalMs)} · ${formatBytes(snap.htmlBytes)} · ${snap.fullElements} 节点`
    stageMount.innerHTML = snap.rawHtml
    stageBody.scrollTop = 0
    if (viewMode === 'html') {
      stageHtml.textContent = formatHtmlForView(snap.rawHtml) || '（暂无输出）'
    }
    renderResults()
  }

  function renderResults() {
    const defs = getSelectedDefs()
    const doneSnaps = defs.map((def) => results.get(def.id)).filter(Boolean)
    const minTotal = doneSnaps.length > 0 ? Math.min(...doneSnaps.map((s) => s.stats.totalMs)) : 0
    const maxTotal =
      doneSnaps.length > 0 ? Math.max(0.001, ...doneSnaps.map((s) => s.stats.totalMs)) : 1

    const rows = defs
      .map((def) => {
        const snap = results.get(def.id)
        const isCurrent = activeLaneId === def.id
        const isSelectedPreview = !running && previewLaneId === def.id
        const rowClass = [
          def.isSmooth ? 'is-smooth-row' : '',
          isCurrent ? 'is-active-row' : '',
          isSelectedPreview ? 'is-selected-row' : '',
        ]
          .filter(Boolean)
          .join(' ')

        if (!snap) {
          const stateText = isCurrent
            ? `<span class="is-running">${escapeHtml(activeProgress || '独占运行中…')}</span>`
            : '<span class="muted">等待中</span>'
          return `
            <tr class="${rowClass}">
              <td>
                <div class="lib-cell">
                  <strong>${escapeHtml(def.title)}</strong>
                  <span class="muted">${escapeHtml(def.tag)}</span>
                </div>
              </td>
              <td class="num">${stateText}</td>
              <td class="num muted">—</td>
              <td class="num muted">—</td>
              <td class="num muted">—</td>
              <td class="num muted">—</td>
            </tr>
          `
        }

        const s = snap.stats
        const ratio = minTotal > 0 ? s.totalMs / minTotal : 1
        const barWidth = Math.max(4, Math.round((s.totalMs / maxTotal) * 100))
        const isBest = s.totalMs === minTotal
        const peakJank = s.peakFrameMs > FRAME_BUDGET_MS
        const domText = snap.isVirtualized
          ? `${snap.liveElements} <span class="muted">/ ${snap.fullElements}</span>`
          : `${snap.liveElements}`

        return `
          <tr class="${rowClass} is-clickable" data-preview-id="${def.id}">
            <td>
              <div class="lib-cell">
                <strong>${escapeHtml(def.title)}</strong>
                <span class="muted">${escapeHtml(s.summary)}</span>
              </div>
            </td>
            <td class="num">
              <div class="bar-metric">
                <span class="${isBest ? 'is-best' : ''}"><strong>${formatDuration(s.totalMs)}</strong> <em>${ratio.toFixed(2)}×</em></span>
                <div class="mini-bar"><i class="${isBest ? '' : 'is-other'}" style="width:${barWidth}%"></i></div>
              </div>
            </td>
            <td class="num">${formatDuration(s.p95Ms)} / <span class="${peakJank ? 'is-jank' : 'is-best'}">${formatDuration(s.peakFrameMs)}</span></td>
            <td class="num"><span class="${s.droppedFrames > 0 ? 'is-jank' : 'is-best'}">${s.droppedFrames}</span></td>
            <td class="num">${domText}</td>
            <td class="num">
              <button class="button button-xs ${isSelectedPreview ? 'button-primary' : ''}" type="button" data-preview-btn="${def.id}">
                ${isSelectedPreview ? '查看中' : '预览'}
              </button>
            </td>
          </tr>
        `
      })
      .join('')

    resultsEl.innerHTML = `
      <table class="clean-table arena-rank-table">
        <thead>
          <tr>
            <th>库 / 更新策略</th>
            <th class="num">累计耗时（相对最快）</th>
            <th class="num">P95 / 峰值单帧</th>
            <th class="num">掉帧 (&gt;16.7ms)</th>
            <th class="num">实时 DOM 节点</th>
            <th class="num">输出</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `

    for (const row of resultsEl.querySelectorAll('tr[data-preview-id]')) {
      row.addEventListener('click', () => showPreview(row.dataset.previewId))
    }

    renderAudit(doneSnaps)
  }

  function renderAudit(snaps) {
    if (snaps.length === 0) {
      auditEl.innerHTML = '<p class="placeholder">顺序运行完成后可在此展开核对语义 DOM 结构。</p>'
      return
    }
    const heads = snaps.map((s) => `<th class="num">${escapeHtml(s.title)}</th>`).join('')
    const row = (label, getter) =>
      `<tr><td>${escapeHtml(label)}</td>${snaps.map((s) => `<td class="num">${getter(s)}</td>`).join('')}</tr>`

    auditEl.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr><th>核验项</th>${heads}</tr>
        </thead>
        <tbody>
          ${row('提交帧数 / 合并比', (s) => {
            const c = s.stats.commitFrames
            const r = c > 0 ? (s.stats.inputChunks / c).toFixed(1) : '0'
            return `${c} 帧 (${r}×)`
          })}
          ${row('解析耗时（主线程 / Worker）', (s) => `${formatDuration(s.stats.mainParseMs)} / ${formatDuration(s.stats.workerParseMs)}`)}
          ${row('HTML 体积', (s) => formatBytes(s.htmlBytes))}
          ${row('代码块内 <span>（应为 0）', (s) => `<span class="${s.fullCodeSpans === 0 ? 'is-best' : 'is-jank'}">${s.liveCodeSpans} / ${s.fullCodeSpans}</span>`)}
          ${row('标题 (h1–h6)', (s) => String(s.headings))}
          ${row('表格 / 表头', (s) => `${s.tables} / ${s.headerCells}`)}
          ${row('任务复选框', (s) => String(s.checkboxes))}
          ${row('代码块 (pre code)', (s) => String(s.codeBlocks))}
          ${row('数学公式 / 容器 / 删除线', (s) => `${s.mathNodes} / ${s.containers} / ${s.strikes}`)}
        </tbody>
      </table>
    `
  }

  function setControlsDisabled(disabled) {
    startButton.disabled = disabled
    stopButton.disabled = !disabled
    scaleSelect.disabled = disabled
    cadenceSelect.disabled = disabled
    if (frameStrategySelect) frameStrategySelect.disabled = disabled
    if (workerModeCheckbox) workerModeCheckbox.disabled = disabled
    for (const box of libCheckboxes) box.disabled = disabled
  }

  function cleanupActive() {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (activeSession) {
      activeSession.destroy()
      activeSession = null
    }
    stageMount.innerHTML = ''
    stageBody.scrollTop = 0
  }

  function runSingleLane(def, index, total, token) {
    return new Promise((resolve, reject) => {
      if (token !== runToken) {
        reject(new Error('cancelled'))
        return
      }
      stageMount.innerHTML = ''
      stageBody.scrollTop = 0
      const session = createLaneSession(def.id, stageMount, stageBody, currentOptions())
      activeSession = session
      activeLaneId = def.id
      activeProgress = '0%'
      stageTitleEl.textContent = `[${index + 1}/${total}] 独占运行：${def.title}`
      stageMetaEl.textContent = def.tag
      renderResults()

      const cadence = CADENCES[cadenceSelect.value] ?? CADENCES['ai-fast']
      let cursor = 0
      let ultraLastTime = performance.now()
      let ultraCharBudget = 0
      let uiTick = 0

      const step = () => {
        if (token !== runToken) {
          reject(new Error('cancelled'))
          return
        }
        rafId = 0

        let batch
        if (cadence.charsPerSecond !== undefined) {
          const now = performance.now()
          const elapsed = Math.max(0, now - ultraLastTime)
          ultraLastTime = now
          ultraCharBudget += (elapsed / 1000) * cadence.charsPerSecond
          batch = []
          while (cursor < chunks.length) {
            const chunk = chunks[cursor]
            if (ultraCharBudget < chunk.length) break
            ultraCharBudget -= chunk.length
            batch.push(chunk)
            cursor++
          }
        } else {
          const end = Math.min(chunks.length, cursor + cadence.chunksPerFrame)
          batch = chunks.slice(cursor, end)
          cursor = end
        }

        if (batch.length > 0) {
          session.writeBatch(batch)
        }

        const shouldAutoScroll = autoScrollCheckbox?.checked && viewMode === 'render'
        if (session.readMetrics) session.readMetrics()
        const scrollHeight = shouldAutoScroll ? stageBody.scrollHeight : 0
        if (shouldAutoScroll) {
          if (session.commitScroll) session.commitScroll(true)
          else stageBody.scrollTop = scrollHeight
        }

        uiTick++
        const laneRatio = chunks.length > 0 ? cursor / chunks.length : 1
        const overallPercent = ((index + laneRatio) / total) * 100
        progressBar.style.width = `${overallPercent.toFixed(1)}%`
        if (uiTick % 4 === 0 || cursor >= chunks.length) {
          const pct = Math.round(laneRatio * 100)
          activeProgress = `${pct}%`
          statusEl.textContent = `[${index + 1}/${total}] 独占运行 ${def.title} · ${pct}%（${cursor}/${chunks.length} 片）`
        }

        if (cursor >= chunks.length) {
          Promise.resolve(session.finish())
            .then(async () => {
              if (token !== runToken) return
              if (session.readMetrics) session.readMetrics()
              if (shouldAutoScroll) {
                if (session.commitScroll) session.commitScroll(true)
                else stageBody.scrollTop = stageBody.scrollHeight
              }
              await nextFrames(1)
              if (token !== runToken) return
              const snapshot = collectSnapshot(def, session, stageMount)
              resolve(snapshot)
            })
            .catch(reject)
          return
        }
        rafId = requestAnimationFrame(step)
      }

      rafId = requestAnimationFrame(step)
    })
  }

  function stop(reason = '已停止') {
    runToken++
    cleanupActive()
    running = false
    activeLaneId = null
    activeProgress = ''
    setControlsDisabled(false)
    statusEl.textContent = reason
    renderResults()
  }

  function reset() {
    runToken++
    cleanupActive()
    running = false
    activeLaneId = null
    activeProgress = ''
    previewLaneId = null
    results = new Map()
    setControlsDisabled(false)
    progressBar.style.width = '0%'
    stageTitleEl.textContent = '独占渲染舞台'
    stageMetaEl.textContent = '点击「开始顺序运行」后，将逐个库独占 CPU 与主线程进行测试'
    stageHtml.textContent = ''
    statusEl.textContent = '就绪'
    renderResults()
  }

  async function start() {
    if (running) return
    hooks.onBeforeStart?.()
    updateCorpus()
    reset()

    const defs = getSelectedDefs()
    running = true
    const token = ++runToken
    setControlsDisabled(true)

    try {
      for (let i = 0; i < defs.length; i++) {
        if (token !== runToken) return
        const def = defs[i]
        if (i > 0) {
          statusEl.textContent = `[${i}/${defs.length}] 冷却 ${COOLDOWN_MS} ms，等待浏览器 GC 与排版空闲…`
          stageTitleEl.textContent = `冷却中（准备下一个：${def.title}）`
          stageMetaEl.textContent = '已清空上一库 DOM 与后台 Worker'
          await nextFrames(2)
          await sleep(COOLDOWN_MS)
          if (token !== runToken) return
        }

        const snapshot = await runSingleLane(def, i, defs.length, token)
        if (token !== runToken) return
        results.set(def.id, snapshot)
        cleanupActive()
        activeLaneId = null
        activeProgress = ''
        renderResults()
      }

      running = false
      setControlsDisabled(false)
      progressBar.style.width = '100%'
      statusEl.textContent = `顺序对比完成（共 ${defs.length} 个库，已隔离运行）`

      // 跑完后自动在舞台预览最快的库，便于立刻查看输出效果。
      const fastest = [...results.values()].sort((a, b) => a.stats.totalMs - b.stats.totalMs)[0]
      if (fastest) showPreview(fastest.id)
    } catch (error) {
      if (token !== runToken) return
      stop(`运行异常：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 舞台滚动时通知当前虚拟化器更新窗口
  let scrollRafId = 0
  stageBody.addEventListener(
    'scroll',
    () => {
      if (!activeSession?.onScroll || scrollRafId) return
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = 0
        activeSession?.onScroll?.()
      })
    },
    { passive: true },
  )

  copyButton?.addEventListener('click', async () => {
    const snap = previewLaneId ? results.get(previewLaneId) : null
    const content = activeSession ? activeSession.getFullHtml() : (snap?.rawHtml ?? '')
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      copyButton.textContent = '已复制'
    } catch {
      copyButton.textContent = '复制失败'
    }
    setTimeout(() => {
      copyButton.textContent = '复制 HTML'
    }, 1200)
  })

  startButton.addEventListener('click', () => void start())
  stopButton.addEventListener('click', () => {
    if (running) stop('已手动停止')
  })
  resetButton.addEventListener('click', () => {
    updateCorpus()
    reset()
  })
  scaleSelect.addEventListener('change', () => {
    if (running) return
    updateCorpus()
    reset()
  })
  for (const box of libCheckboxes) {
    box.addEventListener('change', () => {
      if (running) return
      // 至少保留一个选中项
      if (!libCheckboxes.some((item) => item.checked)) box.checked = true
      renderResults()
    })
  }
  viewRenderButton?.addEventListener('click', () => setViewMode('render'))
  viewHtmlButton?.addEventListener('click', () => setViewMode('html'))

  updateCorpus()
  reset()

  return {
    isRunning: () => running,
    stop: () => {
      if (running) stop('已暂停（切换至其他测试）')
    },
  }
}
