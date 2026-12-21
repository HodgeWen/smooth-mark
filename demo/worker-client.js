/**
 * 主线程侧 Worker 解析客户端：零 Markdown 解析，只把 Worker 回传的轻量补丁与
 * 预渲染 HTML 批量回放为 DOM；复用块级虚拟化、智能贴底、方向 overscan 与
 * ResizeObserver 高度自愈。
 */

import {
  commitMountedOrder,
  createFrameMetrics,
  createResizeWatcher,
  createScrollController,
  nowMs,
} from './virtual-core.js'

const DEFAULT_OVERSCAN = 600
const FINISH_TIMEOUT_MS = 8000
const CONFIG_KEYS = ['mode', 'intervalMs', 'minIntervalMs', 'maxIntervalMs', 'maxCharsPerFlush']

function normalizeText(value) {
  return value.indexOf('\n') === -1 ? value : value.replace(/\n/g, ' ')
}

export function createWorkerClient({
  mountEl,
  scrollEl,
  overscan: _overscan = DEFAULT_OVERSCAN,
  coalesce = {},
  highlighter = null,
  onFrame = null,
}) {
  const topSpacer = document.createElement('div')
  topSpacer.className = 'md-vspacer'
  const midSpacer = document.createElement('div')
  midSpacer.className = 'md-vspacer'
  const bottomSpacer = document.createElement('div')
  bottomSpacer.className = 'md-vspacer'

  const scroll = createScrollController({ scrollEl })
  const commitMetrics = createFrameMetrics()

  /** @type {Map<number, any>} */
  const records = new Map()
  let order = []

  let pendingMeasure = []
  let pendingIntrinsic = []
  let appliedTopPad = 0
  let appliedMidPad = 0
  let appliedBottomPad = 0
  let mountedBlockCount = 0
  let totalBlocksSeen = 0
  let resizeObserved = new WeakMap()
  let resizeRafId = 0
  let resizeRafIsTimeout = false

  let worker = null
  let workerGeneration = 0
  let pendingFrames = []
  let rafId = 0
  let rafIsTimeout = false
  let ended = false
  let destroyed = false
  let endPayload = null
  let finishWait = null
  let finishPromise = null
  const workerConfig = {}

  let inputChunks = 0
  let inputChars = 0
  let workerParseMs = 0
  let framesReceived = 0
  let tailAppends = 0
  let replaceTextPatches = 0
  let fallbackRebuilds = 0
  let coalesceStats = {
    pushedChunks: 0,
    pushedChars: 0,
    flushCount: 0,
    pendingChars: 0,
    currentIntervalMs: 0,
  }

  let codeHighlighter = highlighter ?? null
  let unsubscribeHighlighter = null

  if (coalesce && typeof coalesce === 'object') {
    for (const key of CONFIG_KEYS) {
      if (coalesce[key] !== undefined) workerConfig[key] = coalesce[key]
    }
  }

  const resizeWatcher = createResizeWatcher(handleResizeEntry)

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
    if (codeHighlighter) codeHighlighter.clearBlock(rec.id)
  }

  function requestHighlight(rec) {
    if (!codeHighlighter || !codeHighlighter.isEnabled() || !codeHighlighter.supported) return
    if (!rec.closed || rec.type !== 'codeBlock') return
    if (rec.el === null || rec.el.parentNode !== mountEl) return
    if (rec.highlightRequested) return
    const textNode = rec.textNode
    if (!textNode || textNode.nodeType !== 3) return
    rec.highlightRequested = true
    codeHighlighter.highlightBlock(rec.id, textNode, rec.lang || '', rec.version)
  }

  function attachHighlighter(next) {
    if (unsubscribeHighlighter !== null) {
      unsubscribeHighlighter()
      unsubscribeHighlighter = null
    }
    codeHighlighter = next ?? null
    if (codeHighlighter && typeof codeHighlighter.subscribe === 'function') {
      unsubscribeHighlighter = codeHighlighter.subscribe(() => {
        for (const rec of records.values()) rec.highlightRequested = false
        if (codeHighlighter && codeHighlighter.isEnabled()) {
          for (const rec of records.values()) requestHighlight(rec)
        }
      })
    }
  }

  function markNeedsMeasure(rec) {
    if (rec.measureQueued || rec.el === null || !rec.closed) return
    rec.measureQueued = true
    pendingMeasure.push(rec)
  }

  function renderContent(rec) {
    const wrapper = rec.el
    if (wrapper === null) return
    wrapper.innerHTML = rec.html
    rec.textNode = null
    rec.textNodeId = 0
    rec.textInline = false
    if (rec.type === 'codeBlock') {
      const pre = wrapper.firstElementChild
      const codeEl = pre ? pre.firstElementChild : null
      if (codeEl) {
        let textNode = codeEl.firstChild
        if (textNode === null) {
          textNode = document.createTextNode('')
          codeEl.appendChild(textNode)
        }
        if (textNode.nodeType === 3) {
          rec.textNode = textNode
          rec.textNodeId = rec.id
          rec.textInline = false
        }
      }
    } else if (rec.type === 'mathBlock') {
      const root = wrapper.firstElementChild
      if (root) {
        let textNode = root.firstChild
        if (textNode === null) {
          textNode = document.createTextNode('')
          root.appendChild(textNode)
        }
        if (textNode.nodeType === 3) {
          rec.textNode = textNode
          rec.textNodeId = rec.id
          rec.textInline = false
        }
      }
    } else if ((rec.type === 'paragraph' || rec.type === 'heading') && rec.tailTextId) {
      const root = wrapper.firstElementChild
      const last = root ? root.lastChild : null
      if (last && last.nodeType === 3) {
        rec.textNode = last
        rec.textNodeId = rec.tailTextId
        rec.textInline = true
      }
    }
  }

  function ensureRecordElement(rec) {
    if (rec.el !== null) return
    const wrapper = document.createElement('div')
    wrapper.className = rec.closed ? 'md-block is-closed' : 'md-block'
    if (rec.closed) {
      wrapper.style.containIntrinsicSize = `auto ${rec.height}px`
      rec.intrinsicApplied = true
    } else {
      rec.intrinsicApplied = false
    }
    rec.el = wrapper
    renderContent(rec)
    if (rec.closed) markNeedsMeasure(rec)
  }

  function createRecordFromPayload(payload) {
    const blockType = payload.blockType || 'paragraph'
    const html = typeof payload.html === 'string' ? payload.html : ''
    return {
      id: payload.blockId,
      type: blockType,
      version: typeof payload.version === 'number' ? payload.version : 0,
      closed: Boolean(payload.closed),
      html,
      lang: payload.lang || '',
      tailTextId: payload.tailTextId || 0,
      el: null,
      textNode: null,
      textNodeId: 0,
      textInline: false,
      height: payload.estHeight,
      measured: false,
      intrinsicApplied: false,
      intrinsicQueued: false,
      measureQueued: false,
      highlightRequested: false,
    }
  }

  function applyPayloadToRecord(rec, payload) {
    const hadClosed = rec.closed
    rec.type = payload.blockType || rec.type
    rec.version = typeof payload.version === 'number' ? payload.version : rec.version
    rec.closed = payload.closed === undefined ? rec.closed : Boolean(payload.closed)
    if (typeof payload.html === 'string') rec.html = payload.html
    rec.lang = rec.type === 'codeBlock' ? payload.lang || '' : ''
    rec.tailTextId = payload.tailTextId || 0
    resetRecHighlight(rec)
    rec.measured = false
    rec.intrinsicApplied = false
    rec.height = payload.estHeight
    if (rec.el !== null) {
      unobserveRec(rec)
      rec.el.className = rec.closed ? 'md-block is-closed' : 'md-block'
      rec.el.style.containIntrinsicSize = rec.closed ? `auto ${rec.height}px` : ''
      if (rec.closed) rec.intrinsicApplied = true
      renderContent(rec)
      if (rec.closed) markNeedsMeasure(rec)
    } else {
      rec.textNode = null
      rec.textNodeId = 0
      rec.textInline = false
    }
    if (!hadClosed && rec.closed && rec.el !== null) markNeedsMeasure(rec)
  }

  function insertBlockRecord(payload) {
    const blockId = payload.blockId
    if (records.has(blockId)) removeRecordById(blockId)
    const rec = createRecordFromPayload(payload)
    let index = Number.isInteger(payload.index) ? payload.index : order.length
    if (index < 0) index = 0
    if (index > order.length) index = order.length
    order.splice(index, 0, blockId)
    records.set(blockId, rec)
  }

  function removeRecordById(blockId) {
    const rec = records.get(blockId)
    if (rec === undefined) {
      const idx = order.indexOf(blockId)
      if (idx >= 0) order.splice(idx, 1)
      return
    }
    unobserveRec(rec)
    resetRecHighlight(rec)
    if (rec.el !== null) {
      rec.el.remove()
      rec.el = null
    }
    records.delete(blockId)
    const idx = order.indexOf(blockId)
    if (idx >= 0) order.splice(idx, 1)
  }

  function updateBlockRecord(payload) {
    let rec = records.get(payload.blockId)
    if (rec === undefined) {
      rec = createRecordFromPayload(payload)
      records.set(rec.id, rec)
      order.push(rec.id)
    }
    applyPayloadToRecord(rec, payload)
  }

  function closeBlockRecord(blockId) {
    const rec = records.get(blockId)
    if (rec === undefined) return
    if (!rec.closed) {
      rec.closed = true
      if (rec.el !== null) {
        rec.el.classList.add('is-closed')
        if (!rec.intrinsicApplied) {
          rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
          rec.intrinsicApplied = true
        }
        if (!rec.measured) markNeedsMeasure(rec)
      }
      return
    }
    if (rec.el !== null && !rec.el.classList.contains('is-closed')) {
      rec.el.classList.add('is-closed')
      if (!rec.intrinsicApplied) {
        rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
        rec.intrinsicApplied = true
      }
      if (!rec.measured) markNeedsMeasure(rec)
    }
  }

  function ensureDirectTextTarget(rec, nodeId) {
    if (rec.el === null) return false
    if (rec.type === 'codeBlock' && nodeId === rec.id) {
      if (rec.textNode === null) {
        const pre = rec.el.firstElementChild
        const codeEl = pre ? pre.firstElementChild : null
        if (!codeEl) return false
        const textNode = document.createTextNode('')
        codeEl.appendChild(textNode)
        rec.textNode = textNode
        rec.textNodeId = nodeId
        rec.textInline = false
      }
      return rec.textNodeId === nodeId
    }
    if (rec.type === 'mathBlock' && nodeId === rec.id) {
      if (rec.textNode === null) {
        const root = rec.el.firstElementChild
        if (!root) return false
        const textNode = document.createTextNode('')
        root.appendChild(textNode)
        rec.textNode = textNode
        rec.textNodeId = nodeId
        rec.textInline = false
      }
      return rec.textNodeId === nodeId
    }
    if ((rec.type === 'paragraph' || rec.type === 'heading') && rec.tailTextId === nodeId) {
      if (rec.textNode === null) {
        const root = rec.el.firstElementChild
        if (!root) return false
        const textNode = document.createTextNode('')
        root.appendChild(textNode)
        rec.textNode = textNode
        rec.textNodeId = nodeId
        rec.textInline = true
      }
      return rec.textNodeId === nodeId
    }
    return rec.textNode !== null && rec.textNodeId === nodeId
  }

  function applyTextPatch(patch) {
    const rec = records.get(patch.blockId)
    if (rec === undefined) return
    if (rec.el === null && !rec.closed) ensureRecordElement(rec)
    let direct =
      rec.textNode !== null &&
      rec.textNodeId === patch.nodeId &&
      rec.el !== null &&
      rec.el.contains(rec.textNode)
    if (!direct) {
      ensureDirectTextTarget(rec, patch.nodeId)
      direct =
        rec.textNode !== null &&
        rec.textNodeId === patch.nodeId &&
        rec.el !== null &&
        rec.el.contains(rec.textNode)
    }
    if (direct) {
      resetRecHighlight(rec)
      let value = patch.text
      if (rec.textInline) value = normalizeText(value)
      if (patch.op === 'appendText') {
        rec.textNode.appendData(value)
        tailAppends++
      } else {
        const length = rec.textNode.length
        const offset = Math.max(0, Math.min(length, patch.offset))
        const deleteCount = Math.max(0, Math.min(length - offset, patch.deleteCount))
        rec.textNode.replaceData(offset, deleteCount, value)
        replaceTextPatches++
      }
      return
    }
    if (typeof patch.html === 'string') {
      applyPayloadToRecord(rec, patch)
      fallbackRebuilds++
    }
  }

  function applyPatch(patch) {
    if (!patch || typeof patch.op !== 'string') return
    switch (patch.op) {
      case 'appendText':
      case 'replaceText':
        applyTextPatch(patch)
        break
      case 'insertBlock':
        insertBlockRecord(patch)
        break
      case 'removeBlock':
        removeRecordById(patch.blockId)
        break
      case 'replaceBlock':
        if (patch.oldBlockId !== undefined) removeRecordById(patch.oldBlockId)
        insertBlockRecord(patch)
        break
      case 'updateBlock':
        updateBlockRecord(patch)
        break
      case 'closeBlock':
        closeBlockRecord(patch.blockId)
        break
    }
  }

  function syncWindow() {
    applyPendingIntrinsic()
    const count = order.length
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
      mountedBlockCount = 0
      return
    }

    const recs = []
    const tops = new Float64Array(count)
    let totalHeight = 0
    for (let i = 0; i < count; i++) {
      const rec = records.get(order[i])
      recs[i] = rec
      tops[i] = totalHeight
      if (rec !== undefined) totalHeight += rec.height
    }

    const range = scroll.getWindowRange()
    const mountFlags = new Uint8Array(count)
    let firstMounted = -1
    let lastMounted = -1
    for (let i = 0; i < count; i++) {
      const rec = recs[i]
      if (rec === undefined) continue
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
      const rec = recs[i]
      if (rec === undefined) continue
      if (mountFlags[i] === 0) {
        if (rec.el !== null) {
          unobserveRec(rec)
          resetRecHighlight(rec)
          if (rec.closed) rec.html = rec.el.innerHTML
          rec.el.remove()
          rec.el = null
          rec.textNode = null
          rec.textNodeId = 0
          rec.textInline = false
          rec.intrinsicApplied = false
        }
      }
    }

    for (let i = 0; i < count; i++) {
      if (mountFlags[i] !== 1) continue
      const rec = recs[i]
      if (rec === undefined) continue
      ensureRecordElement(rec)
      if (rec.closed && !rec.measured) markNeedsMeasure(rec)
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
    const midPad =
      gapStart !== -1 && gapEnd >= 0
        ? tops[gapEnd] + (recs[gapEnd]?.height ?? 0) - tops[gapStart]
        : 0
    const lastRec = lastMounted >= 0 ? recs[lastMounted] : undefined
    const bottomPad =
      lastRec !== undefined ? Math.max(0, totalHeight - (tops[lastMounted] + lastRec.height)) : 0

    const desired = [topSpacer]
    let insertedMid = false
    let mounted = 0
    for (let i = 0; i < count; i++) {
      if (mountFlags[i] !== 1) continue
      const rec = recs[i]
      if (rec === undefined || rec.el === null) continue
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
    mountedBlockCount = mounted

    for (let i = 0; i < count; i++) {
      if (mountFlags[i] !== 1) continue
      const rec = recs[i]
      if (rec === undefined) continue
      if (rec.closed) {
        observeRec(rec)
        requestHighlight(rec)
      } else {
        unobserveRec(rec)
        resetRecHighlight(rec)
      }
    }
  }

  function flushPendingFrames() {
    if (pendingFrames.length === 0) return
    const frames = pendingFrames
    pendingFrames = []
    const started = nowMs()
    let anyPatches = false
    let patchCount = 0
    for (let i = 0; i < frames.length; i++) {
      const patches = frames[i].patches
      if (!Array.isArray(patches) || patches.length === 0) continue
      anyPatches = true
      patchCount += patches.length
      for (let p = 0; p < patches.length; p++) applyPatch(patches[p])
    }
    if (!anyPatches) return
    syncWindow()
    const elapsed = nowMs() - started
    commitMetrics.record(elapsed)
    if (typeof onFrame === 'function') {
      onFrame({
        frames: frames.length,
        patches: patchCount,
        elapsedMs: elapsed,
        totalBlocks: totalBlocksSeen,
        commitFrames: commitMetrics.getStats().commitFrames,
      })
    }
  }

  function scheduleFlush() {
    if (rafId) return
    const run = () => {
      rafId = 0
      flushPendingFrames()
    }
    if (typeof requestAnimationFrame === 'function') {
      rafIsTimeout = false
      rafId = requestAnimationFrame(run)
    } else {
      rafIsTimeout = true
      rafId = setTimeout(run, 16)
    }
  }

  function cancelScheduledFlush() {
    if (!rafId) return
    if (rafIsTimeout) clearTimeout(rafId)
    else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    rafId = 0
  }

  function handleWorkerMessage(message) {
    if (!message || typeof message !== 'object') return
    if (message.coalesce && typeof message.coalesce === 'object') {
      coalesceStats = { ...message.coalesce }
    }
    if (message.type === 'frame') {
      framesReceived++
      if (typeof message.parseMs === 'number') workerParseMs += message.parseMs
      if (typeof message.totalBlocks === 'number') totalBlocksSeen = message.totalBlocks
      pendingFrames.push(message)
      scheduleFlush()
      return
    }
    if (message.type === 'end') {
      if (typeof message.parseMs === 'number') workerParseMs += message.parseMs
      if (typeof message.totalBlocks === 'number') totalBlocksSeen = message.totalBlocks
      endPayload = message
      ended = true
      cancelScheduledFlush()
      flushPendingFrames()
      if (finishWait !== null) {
        const wait = finishWait
        finishWait = null
        clearTimeout(wait.timeoutId)
        wait.resolve()
      }
    }
  }

  function handleWorkerFailure(error) {
    if (worker !== null) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      try {
        worker.terminate()
      } catch {
        // 忽略 terminate 异常。
      }
      worker = null
    }
    pendingFrames = []
    cancelScheduledFlush()
    if (finishWait !== null) {
      const wait = finishWait
      finishWait = null
      clearTimeout(wait.timeoutId)
      const reason =
        error && typeof error === 'object' && 'message' in error ? error.message : 'Worker 执行失败'
      wait.reject(new Error(String(reason)))
    }
  }

  function terminateWorker() {
    workerGeneration++
    if (worker !== null) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      try {
        worker.terminate()
      } catch {
        // 忽略 terminate 异常。
      }
      worker = null
    }
  }

  function spawnWorker() {
    if (destroyed) return
    const generation = ++workerGeneration
    if (typeof Worker === 'undefined') {
      worker = null
      return
    }
    try {
      const next = new Worker(new URL('./parser-worker.js', import.meta.url), {
        type: 'module',
      })
      worker = next
      next.onmessage = (event) => {
        if (generation !== workerGeneration) return
        handleWorkerMessage(event.data)
      }
      next.onerror = (event) => {
        if (generation !== workerGeneration) return
        handleWorkerFailure(event)
      }
      next.onmessageerror = () => {
        if (generation !== workerGeneration) return
        handleWorkerFailure(new Error('Worker 消息反序列化失败'))
      }
      if (Object.keys(workerConfig).length > 0) {
        next.postMessage({ type: 'config', patch: { ...workerConfig } })
      }
    } catch (error) {
      worker = null
      handleWorkerFailure(error)
    }
  }

  function rejectFinish(reason) {
    if (finishWait === null) return
    const wait = finishWait
    finishWait = null
    clearTimeout(wait.timeoutId)
    wait.reject(new Error(reason))
  }

  function reset() {
    if (destroyed) return
    cancelScheduledFlush()
    cancelResizeSync()
    rejectFinish('Worker reset')
    terminateWorker()
    pendingFrames = []
    ended = false
    endPayload = null
    finishPromise = null

    for (const rec of records.values()) {
      unobserveRec(rec)
      resetRecHighlight(rec)
    }
    records.clear()
    order = []
    pendingMeasure = []
    pendingIntrinsic = []
    resizeWatcher.disconnect()
    resizeObserved = new WeakMap()
    scroll.reset()

    commitMetrics.reset()
    inputChunks = 0
    inputChars = 0
    workerParseMs = 0
    framesReceived = 0
    tailAppends = 0
    replaceTextPatches = 0
    fallbackRebuilds = 0
    coalesceStats = {
      pushedChunks: 0,
      pushedChars: 0,
      flushCount: 0,
      pendingChars: 0,
      currentIntervalMs: 0,
    }
    appliedTopPad = 0
    appliedMidPad = 0
    appliedBottomPad = 0
    mountedBlockCount = 0
    totalBlocksSeen = 0

    if (codeHighlighter) codeHighlighter.clearAll()
    topSpacer.style.height = '0px'
    midSpacer.style.height = '0px'
    bottomSpacer.style.height = '0px'
    mountEl.textContent = ''
    mountEl.appendChild(topSpacer)
    mountEl.appendChild(bottomSpacer)
    spawnWorker()
  }

  function writeBatch(batch) {
    if (!batch) return
    if (typeof batch === 'string') {
      push(batch)
      return
    }
    for (let i = 0; i < batch.length; i++) push(batch[i])
  }

  function push(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) return
    if (destroyed || ended || worker === null) return
    inputChunks++
    inputChars += chunk.length
    worker.postMessage({ type: 'push', chunk })
  }

  function configure(patch) {
    if (!patch || typeof patch !== 'object') return
    for (const key of CONFIG_KEYS) {
      if (patch[key] !== undefined) workerConfig[key] = patch[key]
    }
    if (worker !== null) {
      worker.postMessage({ type: 'config', patch: { ...workerConfig } })
    }
  }

  function finish() {
    if (finishPromise !== null) return finishPromise
    if (ended) return Promise.resolve()
    if (worker === null) return Promise.reject(new Error('Worker 不可用'))
    const wait = {
      resolve: null,
      reject: null,
      timeoutId: 0,
    }
    finishPromise = new Promise((resolve, reject) => {
      wait.resolve = () => {
        finishPromise = null
        resolve()
      }
      wait.reject = (error) => {
        finishPromise = null
        reject(error)
      }
      wait.timeoutId = setTimeout(() => {
        if (finishWait !== wait) return
        finishWait = null
        wait.reject(new Error('Worker finish 超时'))
        terminateWorker()
        pendingFrames = []
      }, FINISH_TIMEOUT_MS)
      finishWait = wait
      try {
        worker.postMessage({ type: 'end', drainImmediately: true })
      } catch (error) {
        finishWait = null
        clearTimeout(wait.timeoutId)
        wait.reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    return finishPromise
  }

  function readMetrics() {
    scroll.readViewport()
    if (pendingMeasure.length === 0) return
    for (let i = 0; i < pendingMeasure.length; i++) {
      const rec = pendingMeasure[i]
      rec.measureQueued = false
      if (rec.el === null) continue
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

  function onScroll() {
    scroll.onScroll()
    syncWindow()
  }

  function getFullHtml() {
    if (endPayload !== null && typeof endPayload.html === 'string') return endPayload.html
    let out = ''
    for (let i = 0; i < order.length; i++) {
      const rec = records.get(order[i])
      if (rec === undefined) continue
      if (rec.el !== null && rec.el.parentNode === mountEl) out += rec.el.innerHTML
      else out += rec.html || ''
    }
    return out
  }

  function getStats() {
    const metrics = commitMetrics.getStats()
    return {
      ...metrics,
      inputChunks,
      inputChars,
      parseMs: workerParseMs,
      mainParseMs: 0,
      workerParseMs,
      framesReceived,
      mountedElements: mountEl.querySelectorAll('*').length,
      mountedBlocks: mountedBlockCount,
      totalBlocks: order.length || totalBlocksSeen,
      coalescePushedChunks: coalesceStats.pushedChunks,
      coalesceFlushCount: coalesceStats.flushCount,
      coalescePendingChars: coalesceStats.pendingChars,
      coalesceIntervalMs: coalesceStats.currentIntervalMs,
      tailAppends,
      replaceTextPatches,
      fallbackRebuilds,
      pendingFrames: pendingFrames.length,
      ended,
      codeHighlight: codeHighlighter?.getStats?.() ?? null,
    }
  }

  function setCodeHighlighter(next) {
    attachHighlighter(next)
    for (const rec of records.values()) {
      rec.highlightRequested = false
      requestHighlight(rec)
    }
  }

  function stop() {
    cancelScheduledFlush()
    cancelResizeSync()
    pendingFrames = []
    rejectFinish('Worker stopped')
    terminateWorker()
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    cancelScheduledFlush()
    cancelResizeSync()
    rejectFinish('Worker client destroyed')
    terminateWorker()
    pendingFrames = []
    for (const rec of records.values()) {
      unobserveRec(rec)
      resetRecHighlight(rec)
    }
    records.clear()
    order = []
    pendingMeasure = []
    pendingIntrinsic = []
    resizeWatcher.disconnect()
    resizeObserved = new WeakMap()
    if (unsubscribeHighlighter !== null) {
      unsubscribeHighlighter()
      unsubscribeHighlighter = null
    }
  }

  attachHighlighter(codeHighlighter)
  reset()

  return {
    reset,
    writeBatch,
    push,
    configure,
    finish,
    stop,
    readMetrics,
    commitScroll,
    onScroll,
    getLastScrollHeight() {
      return scroll.lastScrollHeight
    },
    getStats,
    getFullHtml,
    setCodeHighlighter,
    destroy,
  }
}
