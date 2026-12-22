/**
 * 零 AST 的 Markdown 事件流块级虚拟化器（仅 demo 消费端，核心库零 DOM 耦合）。
 *
 * 消费 createMarkdownStream + createStreamCoalescer：
 * 1. push(chunk) 只进入合批器，不解析、不建 DOM；合成帧触发时才追加 rawSource 并写入事件流。
 * 2. 每个顶层块一个 .md-block 包装元素，open 时先进入离屏 DocumentFragment，帧末一次性挂载。
 * 3. 视口外已闭合块移除 DOM 仅保留索引；滚回时用复用 replayStream 对 rawSource.slice(start, end)
 *    单块重放直出 DOM，不生成 AST。
 * 4. 严格读写分离：runFrame / commitScroll / onScroll 写阶段，readMetrics 单独读阶段。
 * 5. 智能贴底、方向感知 overscan、ResizeObserver 高度自愈与 CSS Custom Highlight 代码高亮。
 */

import {
  StreamAttr,
  StreamToken,
  createMarkdownStream,
  createStreamCoalescer,
} from '../src/index.ts'
import {
  commitMountedOrder,
  createResizeWatcher,
  createScrollController,
  nowMs,
} from './virtual-core.js'

/** 与 benchmarks/html-render.ts 的 createSmoothDomHandler 保持同构标签映射。 */
const TOKEN_TAGS = [
  '',
  '', // 1 Document
  'p', // 2 Paragraph
  'h1', // 3 Heading1
  'h2', // 4 Heading2
  'h3', // 5 Heading3
  'h4', // 6 Heading4
  'h5', // 7 Heading5
  'h6', // 8 Heading6
  'blockquote', // 9 Blockquote
  'ul', // 10 ListUnordered
  'ol', // 11 ListOrdered
  'li', // 12 ListItem
  'input', // 13 Checkbox
  'code', // 14 CodeBlock（外层包 pre）
  'code', // 15 CodeFence（外层包 pre）
  'code', // 16 CodeInline
  'em', // 17 Emphasis
  'strong', // 18 Strong
  'del', // 19 Strikethrough
  'a', // 20 Link
  'a', // 21 Autolink
  'img', // 22 Image
  'br', // 23 LineBreak
  'hr', // 24 ThematicBreak
  'table', // 25 Table
  'tr', // 26 TableRow
  'th', // 27 TableHeaderCell
  'td', // 28 TableCell
  'equation-block', // 29 MathBlock
  'equation-inline', // 30 MathInline
  'div', // 31 HtmlBlock
  'span', // 32 HtmlInline
  'div', // 33 Container
]

function initialHeight(token) {
  switch (token) {
    case StreamToken.Heading1:
      return 56
    case StreamToken.Heading2:
      return 46
    case StreamToken.Heading3:
    case StreamToken.Heading4:
    case StreamToken.Heading5:
    case StreamToken.Heading6:
      return 38
    case StreamToken.ThematicBreak:
      return 34
    case StreamToken.CodeBlock:
    case StreamToken.CodeFence:
      return 72
    case StreamToken.MathBlock:
      return 74
    case StreamToken.Table:
      return 140
    case StreamToken.ListUnordered:
    case StreamToken.ListOrdered:
      return 110
    case StreamToken.Container:
      return 96
    case StreamToken.Blockquote:
      return 84
    case StreamToken.HtmlBlock:
      return 64
    default:
      return 44
  }
}

function estimateHeight(rec) {
  switch (rec.token) {
    case StreamToken.Heading1:
    case StreamToken.Heading2:
    case StreamToken.Heading3:
    case StreamToken.Heading4:
    case StreamToken.Heading5:
    case StreamToken.Heading6:
    case StreamToken.ThematicBreak:
    case StreamToken.MathBlock:
      return initialHeight(rec.token)
    case StreamToken.CodeBlock:
    case StreamToken.CodeFence:
      return 48 + Math.max(1, Math.ceil(rec.chars / 32)) * 21
    case StreamToken.Table:
      return 44 + Math.max(2, Math.ceil(rec.chars / 24)) * 32
    case StreamToken.ListUnordered:
    case StreamToken.ListOrdered:
      return 24 + Math.max(1, Math.ceil(rec.chars / 36)) * 30
    case StreamToken.Container:
      return 64 + Math.max(1, Math.ceil(rec.chars / 44)) * 44
    case StreamToken.Blockquote:
      return 36 + Math.max(1, Math.ceil(rec.chars / 48)) * 36
    case StreamToken.HtmlBlock:
      return Math.max(44, Math.ceil(rec.chars / 60) * 22 + 24)
    default:
      return Math.max(36, Math.ceil(rec.chars / 48) * 24 + 18)
  }
}

function createDomWriter() {
  const nodes = []
  let index = 0
  let lastText = null

  function setRoot(root) {
    nodes.length = 1
    nodes[0] = root
    index = 0
    lastText = null
  }

  function open(token) {
    if (token === StreamToken.Document) return
    lastText = null
    let parent = nodes[index]
    if (token === StreamToken.CodeBlock || token === StreamToken.CodeFence) {
      parent = parent.appendChild(document.createElement('pre'))
    }
    const element = document.createElement(TOKEN_TAGS[token])
    if (token === StreamToken.Checkbox) {
      element.type = 'checkbox'
      element.disabled = true
    } else if (token === StreamToken.Container) {
      element.className = 'container'
    }
    nodes[++index] = parent.appendChild(element)
  }

  function close(token) {
    if (token === StreamToken.Document) return
    lastText = null
    if (token === StreamToken.CodeBlock || token === StreamToken.CodeFence) {
      const codeEl = nodes[index]
      if (codeEl && codeEl.childNodes.length === 0) {
        codeEl.appendChild(document.createTextNode(''))
      }
    }
    if (index > 0) index--
  }

  function text(value) {
    if (lastText !== null) {
      lastText.appendData(value)
      return
    }
    const node = document.createTextNode(value)
    nodes[index].appendChild(node)
    lastText = node
  }

  function attr(attr, value) {
    const element = nodes[index]
    switch (attr) {
      case StreamAttr.Href:
        element.setAttribute('href', value)
        break
      case StreamAttr.Src:
        element.setAttribute('src', value)
        break
      case StreamAttr.Lang:
        element.setAttribute('class', `language-${value}`)
        break
      case StreamAttr.Checked:
        if (value !== 'false') element.setAttribute('checked', '')
        break
      case StreamAttr.Start:
        element.setAttribute('start', value)
        break
      case StreamAttr.Align:
        element.setAttribute('style', `text-align:${value}`)
        break
      case StreamAttr.Name:
        element.setAttribute('data-name', value)
        break
    }
  }

  return { handler: { open, close, text, attr }, setRoot }
}

function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index]
}

export function createStreamVirtualizer({
  mountEl,
  scrollEl,
  highlighter = null,
  coalescer: coalescerOptions = {},
}) {
  const topSpacer = document.createElement('div')
  topSpacer.className = 'md-vspacer'
  const midSpacer = document.createElement('div')
  midSpacer.className = 'md-vspacer'
  const bottomSpacer = document.createElement('div')
  bottomSpacer.className = 'md-vspacer'

  const mainWriter = createDomWriter()
  const replayWriter = createDomWriter()
  const replayStream = createMarkdownStream(replayWriter.handler)
  const scroll = createScrollController({ scrollEl })

  let stream = createMarkdownStream(createMainHandler())
  let rawSource = ''
  let blocks = []
  let currentBlock = null
  let frameFragment = null
  let pendingMeasure = []
  let pendingIntrinsic = []
  let resizeObserved = new WeakMap()
  let resizeRafId = 0
  let resizeRafIsTimeout = false
  let appliedTopPad = 0
  let appliedMidPad = 0
  let appliedBottomPad = 0
  let mountedCount = 0
  let replayCount = 0
  let parseMs = 0
  let frames = 0
  let peak = 0
  let droppedFrames = 0
  let frameTimes = []
  let ended = false
  let codeHighlighter = highlighter ?? null
  let unsubscribeHighlighter = null

  const resizeWatcher = createResizeWatcher(handleResizeEntry)

  const { onFlush: userOnFlush, onEnd: userOnEnd, ...restCoalescerOptions } = coalescerOptions
  const coalescer = createStreamCoalescer({
    ...restCoalescerOptions,
    onFlush(chunk, reason) {
      applyChunk(chunk)
      userOnFlush?.(chunk, reason)
    },
    onEnd() {
      finishStream()
      userOnEnd?.()
    },
  })

  function handleResizeEntry(target, height) {
    const rec = resizeObserved.get(target)
    if (!rec || rec.el !== target || !rec.closed) return
    if (height <= 0) return
    if (Math.abs(height - rec.height) <= 0.5) {
      if (!rec.measured) {
        rec.measured = true
        rec.intrinsicApplied = false
        queueIntrinsic(rec)
        scheduleResizeSync()
      }
      return
    }
    rec.height = height
    rec.measured = true
    rec.intrinsicApplied = false
    queueIntrinsic(rec)
    scheduleResizeSync()
  }

  function scheduleResizeSync() {
    if (resizeRafId) return
    const run = () => {
      resizeRafId = 0
      applyPendingIntrinsic()
      syncWindow()
    }
    if (typeof requestAnimationFrame === 'function') {
      resizeRafIsTimeout = false
      resizeRafId = requestAnimationFrame(run)
    } else {
      resizeRafIsTimeout = true
      resizeRafId = setTimeout(run, 16)
    }
  }

  function cancelResizeSync() {
    if (!resizeRafId) return
    if (resizeRafIsTimeout) clearTimeout(resizeRafId)
    else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(resizeRafId)
    resizeRafId = 0
  }

  function queueIntrinsic(rec) {
    if (rec.intrinsicQueued) return
    rec.intrinsicQueued = true
    pendingIntrinsic.push(rec)
  }

  function observeRec(rec) {
    if (!resizeWatcher.supported || rec.el === null || !rec.closed) return
    if (resizeObserved.get(rec.el) === rec) return
    resizeObserved.set(rec.el, rec)
    resizeWatcher.observe(rec.el)
  }

  function unobserveRec(rec) {
    if (rec.el === null) return
    if (resizeObserved.get(rec.el) === rec) {
      resizeObserved.delete(rec.el)
      resizeWatcher.unobserve(rec.el)
    }
  }

  function resetRecHighlight(rec) {
    if (!rec.highlightRequested) return
    rec.highlightRequested = false
    if (codeHighlighter) codeHighlighter.clearBlock(rec.start)
  }

  function requestHighlight(rec) {
    if (!codeHighlighter || !codeHighlighter.isEnabled() || !codeHighlighter.supported) return
    if (!rec.closed || rec.el === null || rec.el.parentNode !== mountEl) return
    if (rec.token !== StreamToken.CodeBlock && rec.token !== StreamToken.CodeFence) return
    if (rec.highlightRequested) return
    const pre = rec.el.firstElementChild
    const codeEl = pre ? pre.firstElementChild : null
    const textNode = codeEl ? codeEl.firstChild : null
    if (!textNode || textNode.nodeType !== 3) return
    const className = codeEl.className || ''
    const language = className.startsWith('language-') ? className.slice('language-'.length) : ''
    rec.highlightRequested = true
    codeHighlighter.highlightBlock(rec.start, textNode, language, rec.end)
  }

  function attachHighlighter(next) {
    if (unsubscribeHighlighter !== null) {
      unsubscribeHighlighter()
      unsubscribeHighlighter = null
    }
    codeHighlighter = next ?? null
    if (codeHighlighter && typeof codeHighlighter.subscribe === 'function') {
      unsubscribeHighlighter = codeHighlighter.subscribe(() => {
        for (let i = 0; i < blocks.length; i++) blocks[i].highlightRequested = false
        if (codeHighlighter && codeHighlighter.isEnabled()) {
          for (let i = 0; i < blocks.length; i++) requestHighlight(blocks[i])
        }
      })
    }
  }

  function createMainHandler() {
    return {
      open: mainWriter.handler.open,
      close: mainWriter.handler.close,
      text(value) {
        if (currentBlock !== null) currentBlock.chars += value.length
        mainWriter.handler.text(value)
      },
      attr: mainWriter.handler.attr,
      block(phase, token, offset) {
        if (phase === 'open') openBlock(token, offset)
        else closeBlock(offset)
      },
    }
  }

  function queueMeasure(rec) {
    if (rec.pending) return
    rec.pending = true
    pendingMeasure.push(rec)
  }

  function openBlock(token, offset) {
    const wrapper = document.createElement('div')
    wrapper.className = 'md-block'
    const rec = {
      start: offset,
      end: -1,
      height: initialHeight(token),
      measured: false,
      intrinsicApplied: false,
      intrinsicQueued: false,
      closed: false,
      pending: false,
      highlightRequested: false,
      token,
      chars: 0,
      el: wrapper,
    }
    blocks.push(rec)
    currentBlock = rec
    if (frameFragment === null) frameFragment = document.createDocumentFragment()
    frameFragment.appendChild(wrapper)
    mainWriter.setRoot(wrapper)
  }

  function closeBlock(offset) {
    const rec = currentBlock
    if (rec === null) return
    rec.end = offset
    rec.closed = true
    if (!rec.measured) rec.height = estimateHeight(rec)
    if (rec.el !== null) {
      rec.el.classList.add('is-closed')
      rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
      rec.intrinsicApplied = true
    }
    queueMeasure(rec)
    currentBlock = null
  }

  function createReplayBlock(rec) {
    resetRecHighlight(rec)
    rec.highlightRequested = false
    const wrapper = document.createElement('div')
    wrapper.className = 'md-block is-closed'
    wrapper.style.containIntrinsicSize = `auto ${rec.height}px`
    rec.intrinsicApplied = true
    const slice =
      rec.end >= rec.start ? rawSource.slice(rec.start, rec.end) : rawSource.slice(rec.start)
    replayWriter.setRoot(wrapper)
    replayStream.reset()
    replayStream.write(slice)
    replayStream.end()
    rec.el = wrapper
    replayCount++
    queueMeasure(rec)
  }

  function applyPendingIntrinsic() {
    if (pendingIntrinsic.length === 0) return
    for (let i = 0; i < pendingIntrinsic.length; i++) {
      const rec = pendingIntrinsic[i]
      rec.intrinsicQueued = false
      if (rec.el !== null && rec.closed && rec.measured && rec.el.parentNode === mountEl) {
        rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
        rec.intrinsicApplied = true
      }
    }
    pendingIntrinsic = []
  }

  function syncWindow() {
    applyPendingIntrinsic()
    const count = blocks.length
    if (count === 0) {
      if (topSpacer.parentNode !== mountEl) mountEl.insertBefore(topSpacer, mountEl.firstChild)
      if (bottomSpacer.parentNode !== mountEl) mountEl.appendChild(bottomSpacer)
      if (midSpacer.parentNode === mountEl) midSpacer.remove()
      appliedTopPad = 0
      appliedMidPad = 0
      appliedBottomPad = 0
      topSpacer.style.height = '0px'
      midSpacer.style.height = '0px'
      bottomSpacer.style.height = '0px'
      mountedCount = 0
      return
    }

    const tops = new Float64Array(count)
    let totalHeight = 0
    for (let i = 0; i < count; i++) {
      const rec = blocks[i]
      tops[i] = totalHeight
      totalHeight += rec.height
    }

    const range = scroll.getWindowRange()
    const mountFlags = new Uint8Array(count)
    let firstMounted = -1
    let lastMounted = -1
    for (let i = 0; i < count; i++) {
      const rec = blocks[i]
      const top = tops[i]
      const bottom = top + rec.height
      const inView = bottom >= range.min && top <= range.max
      const pinned = !rec.closed || i === count - 1
      if (inView || pinned) {
        mountFlags[i] = 1
        if (firstMounted === -1) firstMounted = i
        lastMounted = i
      }
    }

    for (let i = 0; i < count; i++) {
      const rec = blocks[i]
      if (mountFlags[i] === 0 && rec.el !== null) {
        unobserveRec(rec)
        resetRecHighlight(rec)
        rec.el.remove()
        rec.el = null
        rec.intrinsicApplied = false
      } else if (mountFlags[i] === 1 && rec.el === null) {
        createReplayBlock(rec)
      }
    }

    let gapStart = -1
    let gapEnd = -1
    for (let i = firstMounted + 1; i < lastMounted; i++) {
      if (mountFlags[i] === 0) {
        gapStart = i
        let j = i
        while (j < lastMounted && mountFlags[j] === 0) j++
        gapEnd = j - 1
        break
      }
    }

    const topPad = firstMounted >= 0 ? tops[firstMounted] : 0
    const midPad = gapStart !== -1 ? tops[gapEnd] + blocks[gapEnd].height - tops[gapStart] : 0
    const lastRec = lastMounted >= 0 ? blocks[lastMounted] : null
    const bottomPad =
      lastRec !== null ? Math.max(0, totalHeight - (tops[lastMounted] + lastRec.height)) : 0

    const desired = [topSpacer]
    let insertedMid = false
    let mounted = 0
    for (let i = 0; i < count; i++) {
      if (mountFlags[i] === 0) continue
      const rec = blocks[i]
      if (rec.el === null) continue
      if (gapStart !== -1 && !insertedMid && i > gapEnd) {
        desired.push(midSpacer)
        insertedMid = true
      }
      desired.push(rec.el)
      mounted++
    }
    if (!insertedMid && midSpacer.parentNode === mountEl) midSpacer.remove()
    desired.push(bottomSpacer)
    if (topPad > appliedTopPad) {
      topSpacer.style.height = `${topPad}px`
      appliedTopPad = topPad
    }
    if (midPad > appliedMidPad) {
      midSpacer.style.height = `${midPad}px`
      appliedMidPad = midPad
    }
    if (bottomPad > appliedBottomPad) {
      bottomSpacer.style.height = `${bottomPad}px`
      appliedBottomPad = bottomPad
    }
    commitMountedOrder(mountEl, desired)
    if (appliedTopPad !== topPad) {
      topSpacer.style.height = `${topPad}px`
      appliedTopPad = topPad
    }
    if (appliedMidPad !== midPad) {
      midSpacer.style.height = `${midPad}px`
      appliedMidPad = midPad
    }
    if (appliedBottomPad !== bottomPad) {
      bottomSpacer.style.height = `${bottomPad}px`
      appliedBottomPad = bottomPad
    }
    mountedCount = mounted

    for (let i = 0; i < count; i++) {
      if (mountFlags[i] === 0) continue
      const rec = blocks[i]
      if (rec.closed) {
        observeRec(rec)
        requestHighlight(rec)
      } else {
        unobserveRec(rec)
        resetRecHighlight(rec)
      }
    }
  }

  function recordFrame(elapsed) {
    frames++
    parseMs += elapsed
    if (elapsed > peak) peak = elapsed
    if (elapsed > 16.7) droppedFrames++
    frameTimes.push(elapsed)
  }

  function runFrame(work) {
    const started = nowMs()
    frameFragment = null
    work()
    if (frameFragment !== null && frameFragment.childNodes.length > 0) {
      const anchor = bottomSpacer.parentNode === mountEl ? bottomSpacer : null
      mountEl.insertBefore(frameFragment, anchor)
    }
    frameFragment = null
    syncWindow()
    recordFrame(nowMs() - started)
  }

  function applyChunk(chunk) {
    rawSource += chunk
    runFrame(() => {
      stream.write(chunk)
    })
  }

  function finishStream() {
    if (ended) return
    ended = true
    if (rawSource.length === 0 && blocks.length === 0) {
      stream.end()
      return
    }
    runFrame(() => {
      stream.end()
    })
  }

  function push(chunk) {
    coalescer.push(chunk)
  }

  function flush(forceAll = true) {
    return coalescer.flush(forceAll)
  }

  function end(drainImmediately = true) {
    coalescer.end(drainImmediately)
  }

  function stop() {
    coalescer.pause()
    cancelResizeSync()
  }

  function reset() {
    cancelResizeSync()
    resizeWatcher.disconnect()
    resizeObserved = new WeakMap()
    coalescer.reset()
    stream.reset()
    replayStream.reset()
    rawSource = ''
    blocks = []
    currentBlock = null
    frameFragment = null
    pendingMeasure = []
    pendingIntrinsic = []
    appliedTopPad = 0
    appliedMidPad = 0
    appliedBottomPad = 0
    mountedCount = 0
    replayCount = 0
    parseMs = 0
    frames = 0
    peak = 0
    droppedFrames = 0
    frameTimes = []
    ended = false
    scroll.reset()
    if (codeHighlighter) codeHighlighter.clearAll()
    topSpacer.style.height = '0px'
    midSpacer.style.height = '0px'
    bottomSpacer.style.height = '0px'
    mountEl.textContent = ''
    mountEl.appendChild(topSpacer)
    mountEl.appendChild(bottomSpacer)
    mainWriter.setRoot(mountEl)
  }

  function configure(patch) {
    coalescer.configure(patch)
  }

  function onScroll() {
    scroll.onScroll()
    syncWindow()
  }

  function readMetrics() {
    scroll.readViewport()
    if (pendingMeasure.length === 0) return
    for (let i = 0; i < pendingMeasure.length; i++) {
      const rec = pendingMeasure[i]
      rec.pending = false
      if (rec.el === null || rec.el.parentNode !== mountEl) continue
      const height = rec.el.offsetHeight
      if (height <= 0) continue
      if (!rec.measured || Math.abs(height - rec.height) > 0.5) {
        rec.height = height
        rec.measured = true
        rec.intrinsicApplied = false
        queueIntrinsic(rec)
      } else if (!rec.intrinsicApplied) {
        queueIntrinsic(rec)
      }
    }
    pendingMeasure = []
  }

  function commitScroll(autoScroll) {
    if (autoScroll && scroll.stickyBottom) {
      scroll.stickToBottom()
    }
    syncWindow()
  }

  function getFullHtml() {
    if (rawSource.length === 0) return ''
    const container = document.createElement('div')
    const writer = createDomWriter()
    writer.setRoot(container)
    const fullStream = createMarkdownStream(writer.handler)
    fullStream.write(rawSource)
    fullStream.end()
    return container.innerHTML
  }

  function getStats() {
    const p95 = percentile(frameTimes, 0.95)
    return {
      totalMs: parseMs,
      peakFrameMs: peak,
      p95Ms: p95,
      droppedFrames,
      commitFrames: frames,
      parseMs,
      mainParseMs: parseMs,
      workerParseMs: 0,
      inputChunks: coalescer.stats.pushedChunks,
      coalescePushedChunks: coalescer.stats.pushedChunks,
      coalesceFlushCount: coalescer.stats.flushCount,
      mountedElements: mountEl.querySelectorAll('*').length,
      mountedBlocks: mountedCount,
      totalBlocks: blocks.length,
      frames,
      peak,
      p95,
      rawChars: rawSource.length,
      replays: replayCount,
      pendingMeasure: pendingMeasure.length,
      stickyBottom: scroll.stickyBottom,
      codeHighlight: codeHighlighter?.getStats?.() ?? null,
    }
  }

  function setCodeHighlighter(next) {
    attachHighlighter(next)
    for (let i = 0; i < blocks.length; i++) {
      blocks[i].highlightRequested = false
      requestHighlight(blocks[i])
    }
  }

  function destroy() {
    coalescer.pause()
    cancelResizeSync()
    resizeWatcher.disconnect()
    for (let i = 0; i < blocks.length; i++) resetRecHighlight(blocks[i])
    if (unsubscribeHighlighter !== null) {
      unsubscribeHighlighter()
      unsubscribeHighlighter = null
    }
  }

  attachHighlighter(codeHighlighter)
  reset()

  return {
    push,
    flush,
    end,
    stop,
    reset,
    configure,
    onScroll,
    readMetrics,
    commitScroll,
    getStats,
    getFullHtml,
    setCodeHighlighter,
    destroy,
  }
}
