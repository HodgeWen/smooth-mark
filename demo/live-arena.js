/**
 * 实景 AI 回复流 · 4 路真实解析与输出对比控制器。
 *
 * 在浏览器可见 DOM 中并行运行：
 * 1. smoth-mark · createMarkdownStream（原生 DOM Text.appendData 直写）
 * 2. streaming-markdown（smd.default_renderer 原生 DOM 直写）
 * 3. smoth-mark · createMarkdownEngine（全扩展增量节点树 + 顶层块 id 复用）
 * 4. commonmark（每帧/每批合批全量重解析 + innerHTML 整树重建）
 */

import * as commonmark from 'commonmark'
import * as smd from 'streaming-markdown'
import { createSmothDomHandler, escapeHtml } from '../benchmarks/html-render.ts'
import { formatDuration } from '../benchmarks/timing.ts'
import {
  container,
  createMarkdownEngine,
  createMarkdownStream,
  gfm,
  html,
  math,
} from '../src/index.ts'
import { createAiStreamCorpus, splitAiChunks } from './ai-corpus.js'
import { createChatStreamRenderer } from './chat-renderer.js'
import { htmlRenderer } from './renderer.js'

const extensions = [gfm(), math(), html(), container()]

const CADENCES = {
  'ai-normal': { label: '真实 AI 流 · 常规', chunksPerFrame: 2 },
  'ai-fast': { label: '真实 AI 流 · 高速', chunksPerFrame: 6 },
  stress: { label: '高压竞速', chunksPerFrame: 32 },
  burst: { label: '全速直跑', chunksPerFrame: 64 },
}

const FRAME_BUDGET_MS = 16.7

const BLOCK_TAG_BREAK =
  /<\/(?:p|h[1-6]|li|ul|ol|blockquote|pre|tr|table|div|section|figure|details|summary|equation-block)>|<hr\s*\/?>|<br\s*\/?>/gi

function formatHtmlForView(raw) {
  if (!raw) return ''
  return raw.replace(BLOCK_TAG_BREAK, '$&\n').trimEnd()
}

function formatBytes(bytes) {
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function createCmLane(mountEl) {
  const parser = new commonmark.Parser()
  const renderer = new commonmark.HtmlRenderer()
  let buffer = ''
  let rebuilds = 0

  return {
    id: 'commonmark',
    title: 'commonmark',
    subtitle: '帧级合批全量重解析 · innerHTML',
    modeLabel: '整树重建',
    totalMs: 0,
    peakFrameMs: 0,
    reset() {
      buffer = ''
      rebuilds = 0
      this.totalMs = 0
      this.peakFrameMs = 0
      mountEl.innerHTML = ''
    },
    writeBatch(batch) {
      for (let i = 0; i < batch.length; i++) buffer += batch[i]
      const started = performance.now()
      mountEl.innerHTML = renderer.render(parser.parse(buffer))
      const elapsed = performance.now() - started
      rebuilds++
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    finish() {
      if (buffer.length === 0) return
      const started = performance.now()
      mountEl.innerHTML = renderer.render(parser.parse(buffer))
      const elapsed = performance.now() - started
      rebuilds++
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    statText() {
      return `重建 ${rebuilds} 次`
    },
    getFullHtml() {
      return mountEl.innerHTML
    },
    mountEl,
  }
}

function createSmothStreamLane(mountEl) {
  let stream = null
  let writes = 0

  return {
    id: 'smoth-stream',
    title: 'smoth-mark · stream',
    subtitle: 'createMarkdownStream · Text.appendData 直写',
    modeLabel: 'DOM 直写',
    totalMs: 0,
    peakFrameMs: 0,
    reset() {
      writes = 0
      this.totalMs = 0
      this.peakFrameMs = 0
      mountEl.innerHTML = ''
      stream = createMarkdownStream(createSmothDomHandler(mountEl))
    },
    writeBatch(batch) {
      const started = performance.now()
      for (let i = 0; i < batch.length; i++) stream.write(batch[i])
      const elapsed = performance.now() - started
      writes += batch.length
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    finish() {
      if (!stream) return
      const started = performance.now()
      stream.end()
      const elapsed = performance.now() - started
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    statText() {
      return `直写 ${writes} 片`
    },
    getFullHtml() {
      return mountEl.innerHTML
    },
    mountEl,
  }
}

function createSmdLane(mountEl) {
  let parser = null
  let writes = 0

  return {
    id: 'smd',
    title: 'streaming-markdown',
    subtitle: 'smd.default_renderer · 原生 DOM 直写',
    modeLabel: 'DOM 直写',
    totalMs: 0,
    peakFrameMs: 0,
    reset() {
      writes = 0
      this.totalMs = 0
      this.peakFrameMs = 0
      mountEl.innerHTML = ''
      parser = smd.parser(smd.default_renderer(mountEl))
    },
    writeBatch(batch) {
      const started = performance.now()
      for (let i = 0; i < batch.length; i++) smd.parser_write(parser, batch[i])
      const elapsed = performance.now() - started
      writes += batch.length
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    finish() {
      if (!parser) return
      const started = performance.now()
      smd.parser_end(parser)
      const elapsed = performance.now() - started
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    statText() {
      return `直写 ${writes} 片`
    },
    getFullHtml() {
      return mountEl.innerHTML
    },
    mountEl,
  }
}

function createSmothEngineLane(mountEl, scrollEl) {
  let engine = null
  let chatRenderer = null

  return {
    id: 'smoth-engine',
    title: 'smoth-mark · engine',
    subtitle: 'createMarkdownEngine · rAF 合批 · 局部直写 · 块级虚拟化',
    modeLabel: '局部直写+虚拟化',
    isVirtualized: true,
    totalMs: 0,
    peakFrameMs: 0,
    reset() {
      this.totalMs = 0
      this.peakFrameMs = 0
      engine = createMarkdownEngine({
        extensions,
        inlineUnclosed: 'optimistic',
        renderer: htmlRenderer,
      })
      chatRenderer = createChatStreamRenderer({ engine, mountEl, scrollEl })
      chatRenderer.reset()
    },
    writeBatch(batch) {
      const started = performance.now()
      const merged = batch.length === 1 ? batch[0] : batch.join('')
      chatRenderer.writeFrame(merged)
      const elapsed = performance.now() - started
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    finish() {
      if (!chatRenderer) return
      const started = performance.now()
      chatRenderer.finishFrame()
      const elapsed = performance.now() - started
      this.totalMs += elapsed
      if (elapsed > this.peakFrameMs) this.peakFrameMs = elapsed
    },
    readMetrics() {
      if (chatRenderer) chatRenderer.readMetrics()
    },
    commitScroll(autoScroll) {
      if (chatRenderer) chatRenderer.commitScroll(autoScroll)
    },
    onScroll() {
      if (chatRenderer) chatRenderer.onScroll()
    },
    getFullHtml() {
      return chatRenderer ? chatRenderer.getFullHtml() : ''
    },
    getStats() {
      return chatRenderer ? chatRenderer.getStats() : null
    },
    statText() {
      if (!chatRenderer) return '挂载 0 / 0 块'
      const s = chatRenderer.getStats()
      return `直写 ${s.tailAppends} / 局更 ${s.partialPatches} / 挂 ${s.mountedBlocks}/${s.totalBlocks} 块`
    },
    mountEl,
  }
}

function collectDomAudit(lane) {
  const liveRoot = lane.mountEl
  const liveElements = liveRoot.querySelectorAll('*').length
  const rawHtml = lane.getFullHtml()
  let auditRoot = liveRoot
  let fullElements = liveElements
  if (lane.isVirtualized) {
    const temp = document.createElement('template')
    temp.innerHTML = rawHtml
    auditRoot = temp.content
    fullElements = auditRoot.querySelectorAll('*').length
  }
  return {
    rawHtml,
    htmlBytes: rawHtml.length,
    elements: liveElements,
    fullElements,
    isVirtualized: Boolean(lane.isVirtualized),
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

export function initLiveArena() {
  const $ = (id) => document.getElementById(id)
  const scaleSelect = $('arena-scale')
  const cadenceSelect = $('arena-cadence')
  const startButton = $('arena-start')
  const stopButton = $('arena-stop')
  const resetButton = $('arena-reset')
  const viewRenderButton = $('arena-view-render')
  const viewHtmlButton = $('arena-view-html')
  const syncScrollCheckbox = $('arena-sync-scroll')
  const autoScrollCheckbox = $('arena-autoscroll')
  const toggleSourceButton = $('arena-toggle-source')
  const sourceDrawer = $('arena-source-drawer')
  const sourcePre = $('arena-source-pre')
  const sourceMeta = $('arena-source-meta')
  const corpusInfo = $('arena-corpus-info')
  const statusEl = $('arena-status')
  const progressBar = $('arena-progress-bar')
  const auditEl = $('arena-audit')

  if (!startButton || !scaleSelect || !cadenceSelect) return

  const laneEntries = [
    createSmothStreamLane($('arena-mount-smoth-stream')),
    createSmdLane($('arena-mount-smd')),
    createSmothEngineLane($('arena-mount-smoth-engine'), $('arena-body-smoth-engine')),
    createCmLane($('arena-mount-commonmark')),
  ].map((lane) => ({
    lane,
    panel: $(`arena-panel-${lane.id}`),
    body: $(`arena-body-${lane.id}`),
    htmlPre: $(`arena-html-${lane.id}`),
    copyButton: $(`arena-copy-${lane.id}`),
    totalEl: $(`arena-total-${lane.id}`),
    peakEl: $(`arena-peak-${lane.id}`),
    opsEl: $(`arena-ops-${lane.id}`),
    sizeEl: $(`arena-size-${lane.id}`),
  }))

  let corpus = null
  let chunks = []
  let viewMode = 'render'
  let running = false
  let rafId = 0
  let cursor = 0
  let frameIndex = 0
  let scrollingSource = null

  function setViewMode(nextMode) {
    viewMode = nextMode
    viewRenderButton.classList.toggle('is-active', viewMode === 'render')
    viewHtmlButton.classList.toggle('is-active', viewMode === 'html')
    for (const entry of laneEntries) {
      entry.body.classList.toggle('is-html-view', viewMode === 'html')
      if (viewMode === 'html') {
        entry.htmlPre.textContent = formatHtmlForView(entry.lane.getFullHtml()) || '（暂无输出）'
      }
    }
  }

  function updateCorpus() {
    const targetBytes = Number(scaleSelect.value) || 24576
    corpus = createAiStreamCorpus(targetBytes)
    chunks = splitAiChunks(corpus.text)
    const info = `语料 ${corpus.label}（${corpus.bytes} 字节 / ${corpus.chars} 字符 / ${corpus.lines} 行 / ${corpus.chapters} 章 / ${chunks.length} 片）`
    corpusInfo.textContent = info
    sourceMeta.textContent = info
    if (!sourceDrawer.hidden) {
      sourcePre.textContent = corpus.text
    }
  }

  function updateLaneMetrics(entry, audit) {
    entry.totalEl.textContent = formatDuration(entry.lane.totalMs)
    entry.peakEl.textContent = formatDuration(entry.lane.peakFrameMs)
    entry.peakEl.classList.toggle('is-jank', entry.lane.peakFrameMs > FRAME_BUDGET_MS)
    entry.opsEl.textContent = entry.lane.statText()
    if (audit) {
      entry.sizeEl.textContent = audit.isVirtualized
        ? `${formatBytes(audit.htmlBytes)} / ${audit.elements} 挂载`
        : `${formatBytes(audit.htmlBytes)} / ${audit.elements} 节点`
    }
  }

  function renderAudit() {
    const audits = laneEntries.map((entry) => ({
      entry,
      audit: collectDomAudit(entry.lane),
    }))
    const fastestMs = Math.max(0.001, ...audits.map((item) => item.entry.lane.totalMs))
    const minMs = Math.min(...audits.map((item) => item.entry.lane.totalMs))
    const baseMs = minMs > 0 ? minMs : fastestMs

    for (const item of audits) {
      updateLaneMetrics(item.entry, item.audit)
      if (viewMode === 'html') {
        item.entry.htmlPre.textContent = formatHtmlForView(item.audit.rawHtml) || '（暂无输出）'
      }
    }

    const headCols = audits.map((item) => `<th>${escapeHtml(item.entry.lane.title)}</th>`).join('')
    const row = (label, renderCell) =>
      `<tr><td class="arena-audit-label">${escapeHtml(label)}</td>${audits
        .map((item) => `<td>${renderCell(item)}</td>`)
        .join('')}</tr>`

    auditEl.innerHTML = `
      <div class="arena-audit-head">
        <div>
          <span class="node-kind node-kind--core">live output audit</span>
          <h3>实景输出体检汇总（直接统计真实 DOM）</h3>
        </div>
        <span class="muted">基于 ${corpus.label} / ${cursor} / ${chunks.length} 片</span>
      </div>
      <div class="arena-audit-wrap">
        <table class="arena-audit-table">
          <thead>
            <tr>
              <th>检查项</th>
              ${headCols}
            </tr>
          </thead>
          <tbody>
            ${row('累计耗时（相对最快）', ({ entry }) => {
              const ratio = baseMs > 0 ? entry.lane.totalMs / baseMs : 1
              return `<strong class="${entry.lane.totalMs === minMs ? 'is-best' : ''}">${formatDuration(entry.lane.totalMs)}</strong> <span class="muted">${ratio.toFixed(2)}×</span>`
            })}
            ${row('峰值单帧耗时', ({ entry }) => {
              const jank = entry.lane.peakFrameMs > FRAME_BUDGET_MS
              return `<span class="${jank ? 'is-jank' : 'is-best'}">${formatDuration(entry.lane.peakFrameMs)}</span>${jank ? ' <span class="muted">(掉帧)</span>' : ''}`
            })}
            ${row('更新策略 / 次数', ({ entry }) => escapeHtml(entry.lane.statText()))}
            ${row('HTML 体积 / 实时节点', ({ audit }) =>
              audit.isVirtualized
                ? `${formatBytes(audit.htmlBytes)} / ${audit.elements} 挂载 (${audit.fullElements} 全量)`
                : `${formatBytes(audit.htmlBytes)} / ${audit.elements}`,
            )}
            ${row('标题 (h1–h6)', ({ audit }) => String(audit.headings))}
            ${row('表格 / 表头单元格', ({ audit }) => `${audit.tables} / ${audit.headerCells}`)}
            ${row('任务复选框', ({ audit }) => String(audit.checkboxes))}
            ${row('代码块 (pre code)', ({ audit }) => String(audit.codeBlocks))}
            ${row('数学公式节点', ({ audit }) => String(audit.mathNodes))}
            ${row('自定义容器节点', ({ audit }) => String(audit.containers))}
            ${row('删除线 (del)', ({ audit }) => String(audit.strikes))}
          </tbody>
        </table>
      </div>
    `
  }

  function resetArena() {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    running = false
    cursor = 0
    frameIndex = 0
    startButton.disabled = false
    stopButton.disabled = true
    scaleSelect.disabled = false
    progressBar.style.width = '0%'
    for (const entry of laneEntries) {
      entry.lane.reset()
      entry.totalEl.textContent = '0.00 µs'
      entry.peakEl.textContent = '0.00 µs'
      entry.peakEl.classList.remove('is-jank')
      entry.opsEl.textContent = entry.lane.statText()
      entry.sizeEl.textContent = '—'
      entry.htmlPre.textContent = ''
      entry.body.scrollTop = 0
      entry.panel.classList.remove('is-streaming')
    }
    auditEl.innerHTML =
      '<p class="placeholder">点击「开始实景对比」完成一轮流式解析后，将直接对 4 个面板的真实 DOM 输出做结构与耗时体检。</p>'
    statusEl.textContent = '就绪'
  }

  function finishArena(stopped) {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (!stopped) {
      // Phase 1 写：结束全部流
      for (let i = 0; i < laneEntries.length; i++) {
        laneEntries[i].lane.finish()
      }
      // Phase 2 读：统一读取几何与闭合块高度
      const scrollHeights = laneEntries.map((entry) => {
        if (entry.lane.readMetrics) entry.lane.readMetrics()
        return entry.body.scrollHeight
      })
      // Phase 3 写：统一贴底与进度条
      const shouldAutoScroll = autoScrollCheckbox.checked && viewMode === 'render'
      if (shouldAutoScroll) {
        for (let i = 0; i < laneEntries.length; i++) {
          const entry = laneEntries[i]
          if (entry.lane.commitScroll) entry.lane.commitScroll(true)
          else entry.body.scrollTop = scrollHeights[i]
        }
      }
      progressBar.style.width = '100%'
    }
    running = false
    startButton.disabled = false
    stopButton.disabled = true
    scaleSelect.disabled = false
    for (const entry of laneEntries) {
      entry.panel.classList.remove('is-streaming')
    }
    renderAudit()
    statusEl.textContent = stopped
      ? `已停止 · ${cursor} / ${chunks.length} 片`
      : `对比完成 · ${corpus.label} / ${chunks.length} 片`
  }

  function stepFrame() {
    if (!running) return
    const cadence = CADENCES[cadenceSelect.value] ?? CADENCES['ai-fast']
    const end = Math.min(chunks.length, cursor + cadence.chunksPerFrame)
    const batch = chunks.slice(cursor, end)
    cursor = end

    // Phase 1（写阶段）：轮转执行 4 路解析与 DOM 写入，再统一写指标与进度条。
    const count = laneEntries.length
    for (let offset = 0; offset < count; offset++) {
      const entry = laneEntries[(frameIndex + offset) % count]
      entry.lane.writeBatch(batch)
    }
    frameIndex++
    for (let i = 0; i < count; i++) updateLaneMetrics(laneEntries[i])

    const percent = chunks.length > 0 ? (cursor / chunks.length) * 100 : 100
    progressBar.style.width = `${percent}%`
    statusEl.textContent = `${cadence.label} · ${cursor} / ${chunks.length} 片`

    // Phase 2（读阶段）：批量读所有面板几何尺寸及新闭合块 offsetHeight，杜绝 Forced Reflow。
    const shouldAutoScroll = autoScrollCheckbox.checked && viewMode === 'render'
    const scrollHeights = shouldAutoScroll ? Array.from({ length: count }, () => 0) : null
    for (let i = 0; i < count; i++) {
      const entry = laneEntries[i]
      if (entry.lane.readMetrics) entry.lane.readMetrics()
      if (scrollHeights !== null) scrollHeights[i] = entry.body.scrollHeight
    }

    // Phase 3（贴底写）：统一写 scrollTop 并同步虚拟化缓存视口。
    if (shouldAutoScroll) {
      for (let i = 0; i < count; i++) {
        const entry = laneEntries[i]
        if (entry.lane.commitScroll) entry.lane.commitScroll(true)
        else entry.body.scrollTop = scrollHeights[i]
      }
    }

    if (cursor >= chunks.length) {
      finishArena(false)
      return
    }
    rafId = requestAnimationFrame(stepFrame)
  }

  function startArena() {
    if (running) return
    updateCorpus()
    resetArena()
    running = true
    startButton.disabled = true
    stopButton.disabled = false
    scaleSelect.disabled = true
    for (const entry of laneEntries) {
      entry.panel.classList.add('is-streaming')
    }
    statusEl.textContent = `启动实景对比 · ${corpus.label}`
    rafId = requestAnimationFrame(stepFrame)
  }

  // 同步滚动与虚拟化恢复：通过 rAF 节流并严格读写分离，避免 scroll 回调内 Forced Reflow。
  let scrollRafId = 0
  let pendingScrollSource = null
  for (const source of laneEntries) {
    source.body.addEventListener(
      'scroll',
      () => {
        if (source.lane.onScroll) {
          pendingScrollSource = pendingScrollSource ?? source
        }
        if (
          syncScrollCheckbox.checked &&
          !(running && autoScrollCheckbox.checked && viewMode === 'render') &&
          (scrollingSource === null || scrollingSource === source)
        ) {
          pendingScrollSource = source
        }
        if (scrollRafId || pendingScrollSource === null) return
        scrollRafId = requestAnimationFrame(() => {
          scrollRafId = 0
          const active = pendingScrollSource
          pendingScrollSource = null
          if (!active) return

          // 读阶段：先统一读源和全部目标的滚动几何。
          const shouldSync =
            syncScrollCheckbox.checked &&
            !(running && autoScrollCheckbox.checked && viewMode === 'render') &&
            (scrollingSource === null || scrollingSource === active)
          const srcMax = shouldSync ? active.body.scrollHeight - active.body.clientHeight : 0
          const ratio = shouldSync && srcMax > 0 ? active.body.scrollTop / srcMax : -1
          const targetMaxes =
            ratio >= 0
              ? laneEntries.map((target) => target.body.scrollHeight - target.body.clientHeight)
              : null

          // 写阶段：同步 scrollTop 并刷新虚拟化窗口。
          if (targetMaxes !== null) {
            scrollingSource = active
            for (let i = 0; i < laneEntries.length; i++) {
              const target = laneEntries[i]
              if (target === active) continue
              if (targetMaxes[i] > 0) target.body.scrollTop = ratio * targetMaxes[i]
            }
            requestAnimationFrame(() => {
              scrollingSource = null
            })
          }
          for (let i = 0; i < laneEntries.length; i++) {
            if (laneEntries[i].lane.onScroll) laneEntries[i].lane.onScroll()
          }
        })
      },
      { passive: true },
    )

    source.copyButton.addEventListener('click', async () => {
      const content = source.lane.getFullHtml()
      try {
        await navigator.clipboard.writeText(content)
        source.copyButton.textContent = '已复制'
      } catch {
        source.copyButton.textContent = '复制失败'
      }
      setTimeout(() => {
        source.copyButton.textContent = '复制 HTML'
      }, 1200)
    })
  }

  startButton.addEventListener('click', startArena)
  stopButton.addEventListener('click', () => {
    if (running) finishArena(true)
  })
  resetButton.addEventListener('click', () => {
    updateCorpus()
    resetArena()
  })
  scaleSelect.addEventListener('change', () => {
    if (running) return
    updateCorpus()
    resetArena()
  })
  viewRenderButton.addEventListener('click', () => setViewMode('render'))
  viewHtmlButton.addEventListener('click', () => setViewMode('html'))
  toggleSourceButton.addEventListener('click', () => {
    const nextHidden = !sourceDrawer.hidden
    sourceDrawer.hidden = nextHidden
    toggleSourceButton.textContent = nextHidden ? '查看原始 Markdown' : '收起原始 Markdown'
    if (!nextHidden && corpus) {
      sourcePre.textContent = corpus.text
    }
  })

  updateCorpus()
  resetArena()
}
