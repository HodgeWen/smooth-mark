/**
 * 面向 AI Chat 的极致流式渲染控制器（纯 demo 消费端，核心库零 DOM 耦合）。
 *
 * 能力：
 * 1. 活跃块零整块重建：直接回放 engine.patches，走 Text.appendData / replaceData，
 *    list / table / blockquote / container 按子块 id + version 局部复用 DOM。
 * 2. 闭合块两级减负：content-visibility + contain-intrinsic-size；视口外闭合块卸载，
 *    合成帧内连续新增块经 DocumentFragment 一次落盘，滚回时按节点缓存还原。
 * 3. 智能贴底 + 方向感知 overscan + ResizeObserver 高度自愈，严格读写分离。
 * 4. CSS Custom Highlight 零 <span> 代码高亮：仅闭合且挂载的代码块请求词法 Worker。
 */

import { extractCodeLanguage, formatContainerLabel } from './renderer.js'
import {
  commitMountedOrder,
  createResizeWatcher,
  createScrollController,
  estimateBlockHeight,
  nowMs,
} from './virtual-core.js'

function normalizeText(value) {
  return value.indexOf('\n') === -1 ? value : value.replace(/\n/g, ' ')
}

function createCodeElement(node) {
  const { language, label } = extractCodeLanguage(node)
  const pre = document.createElement('pre')
  if (label) pre.setAttribute('data-lang', label)
  const code = document.createElement('code')
  if (language) code.className = `language-${language}`
  const textNode = document.createTextNode(node.value)
  code.appendChild(textNode)
  pre.appendChild(code)
  return {
    root: pre,
    handle: { kind: 'code', textNode, language, label },
  }
}

function createMathElement(node) {
  const el = document.createElement('equation-block')
  const textNode = document.createTextNode(node.value)
  el.appendChild(textNode)
  return {
    root: el,
    handle: { kind: 'math', textNode },
  }
}

function captureInlineHandle(el, node) {
  const children = node.children
  if (!children || children.length === 0) return null
  const last = children[children.length - 1]
  if (last.type !== 'text') return null
  const domLast = el.lastChild
  if (!domLast || domLast.nodeType !== 3) return null
  const prefixCount = children.length - 1
  const prefixIds = Array.from({ length: prefixCount }, () => 0)
  const prefixVersions = Array.from({ length: prefixCount }, () => 0)
  for (let i = 0; i < prefixCount; i++) {
    prefixIds[i] = children[i].id
    prefixVersions[i] = children[i].version
  }
  return {
    kind: 'inline',
    nodeType: node.type,
    level: node.type === 'heading' ? node.level : 0,
    el,
    prefixIds,
    prefixVersions,
    lastTextId: last.id,
    lastDomText: domLast,
  }
}

function tryPatchInlineHandle(handle, node) {
  if (!handle || handle.kind !== 'inline') return false
  if (handle.nodeType !== node.type) return false
  if (node.type === 'heading' && handle.level !== node.level) return false
  const children = node.children
  const prefixCount = handle.prefixIds.length
  if (!children || children.length !== prefixCount + 1) return false
  const last = children[prefixCount]
  if (last.type !== 'text' || last.id !== handle.lastTextId) return false
  if (handle.lastDomText.parentNode !== handle.el) return false
  for (let i = 0; i < prefixCount; i++) {
    const child = children[i]
    if (child.id !== handle.prefixIds[i] || child.version !== handle.prefixVersions[i]) {
      return false
    }
  }
  handle.lastDomText.data = normalizeText(last.value)
  return true
}

function containerHeaderKey(node) {
  switch (node.type) {
    case 'list':
      return `${node.ordered ? 'ol' : 'ul'}:${node.start}:${node.tight ? 1 : 0}`
    case 'table':
      return `table:${node.align.join(',')}`
    case 'container':
      return `container:${node.name}:${formatContainerLabel(node)}`
    case 'blockquote':
      return 'blockquote'
    default:
      return ''
  }
}

function isContainerType(type) {
  return type === 'list' || type === 'table' || type === 'blockquote' || type === 'container'
}

export function createChatStreamRenderer({
  engine,
  renderer,
  mountEl,
  scrollEl,
  highlighter = null,
}) {
  const topSpacer = document.createElement('div')
  topSpacer.className = 'md-vspacer'
  const bottomSpacer = document.createElement('div')
  bottomSpacer.className = 'md-vspacer'
  const midSpacer = document.createElement('div')
  midSpacer.className = 'md-vspacer'

  const scroll = createScrollController({ scrollEl })

  /** @type {Map<number, any>} */
  const records = new Map()
  /** nodeId → DOM Text 句柄；appendText / replaceText 直接回放。 */
  const textHandles = new Map()
  /** @type {any[]} */
  let pendingMeasure = []
  /** @type {any[]} */
  let pendingIntrinsic = []
  let resizeObserved = new WeakMap()
  let resizeRafId = 0
  let resizeRafIsTimeout = false
  let appliedTopPad = 0
  let appliedMidPad = 0
  let appliedBottomPad = 0

  let tailAppends = 0
  let partialPatches = 0
  let fullRebuilds = 0
  let mountedBlockCount = 0
  let commitFrames = 0
  let parseMs = 0

  let codeHighlighter = highlighter ?? null
  let unsubscribeHighlighter = null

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

  function markNeedsMeasure(rec) {
    if (rec.measureQueued || rec.el === null || !rec.closed) return
    rec.measureQueued = true
    pendingMeasure.push(rec)
  }

  /** content-visibility 跳过离屏闭合块时用估算高度占位，避免滚动高度瞬间塌陷。 */
  function applyClosedPlaceholder(rec) {
    if (rec.el === null || !rec.closed || rec.intrinsicApplied) return
    rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
    rec.intrinsicApplied = true
  }

  function resetRecHighlight(rec) {
    if (!rec.highlightRequested) return
    rec.highlightRequested = false
    if (codeHighlighter) codeHighlighter.clearBlock(rec.id)
  }

  function requestHighlight(rec) {
    if (!codeHighlighter || !codeHighlighter.isEnabled() || !codeHighlighter.supported) return
    if (!rec.closed || rec.type !== 'codeBlock' || rec.el === null) return
    if (rec.el.parentNode !== mountEl || rec.highlightRequested) return
    const handle = rec.handle
    if (!handle || handle.kind !== 'code' || !handle.textNode || handle.textNode.nodeType !== 3) {
      return
    }
    rec.highlightRequested = true
    codeHighlighter.highlightBlock(rec.id, handle.textNode, handle.language || '', rec.version)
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

  function detachRecordElement(rec) {
    unobserveRec(rec)
    resetRecHighlight(rec)
    if (rec.el !== null) {
      rec.el.remove()
      rec.el = null
    }
    rec.handle = null
    rec.intrinsicApplied = false
  }

  function reset() {
    cancelResizeSync()
    resizeWatcher.disconnect()
    resizeObserved = new WeakMap()
    records.clear()
    textHandles.clear()
    pendingMeasure = []
    pendingIntrinsic = []
    tailAppends = 0
    partialPatches = 0
    fullRebuilds = 0
    mountedBlockCount = 0
    commitFrames = 0
    parseMs = 0
    scroll.reset()
    if (codeHighlighter) codeHighlighter.clearAll()
    appliedTopPad = 0
    appliedMidPad = 0
    appliedBottomPad = 0
    topSpacer.style.height = '0px'
    midSpacer.style.height = '0px'
    bottomSpacer.style.height = '0px'
    mountEl.textContent = ''
    mountEl.appendChild(topSpacer)
    mountEl.appendChild(bottomSpacer)
  }

  /** 注册节点树中可直接局部写入的 DOM Text 句柄。 */
  function registerTextHandlesDeep(node, el) {
    if (!node || !el) return
    switch (node.type) {
      case 'codeBlock': {
        const codeEl = el.firstElementChild
        const textNode = codeEl && codeEl.firstChild
        if (textNode && textNode.nodeType === 3) {
          textHandles.set(node.id, { textNode, inline: false })
        }
        return
      }
      case 'mathBlock': {
        const textNode = el.firstChild
        if (textNode && textNode.nodeType === 3) {
          textHandles.set(node.id, { textNode, inline: false })
        }
        return
      }
      case 'paragraph':
      case 'heading':
      case 'tableCell': {
        const children = node.children
        const last = children[children.length - 1]
        if (last && last.type === 'text' && el.lastChild && el.lastChild.nodeType === 3) {
          textHandles.set(last.id, { textNode: el.lastChild, inline: true })
        }
        return
      }
      case 'blockquote':
      case 'container':
      case 'list':
      case 'listItem':
      case 'table':
      case 'tableRow': {
        let domEl = el.firstElementChild
        if (
          node.type === 'listItem' &&
          node.checked !== null &&
          domEl &&
          domEl.tagName === 'INPUT'
        ) {
          domEl = domEl.nextElementSibling
        }
        const children = node.children
        for (let i = 0; i < children.length && domEl; i++) {
          registerTextHandlesDeep(children[i], domEl)
          domEl = domEl.nextElementSibling
        }
        return
      }
    }
  }

  /** 把单个节点（含嵌套子块）渲染到给定容器元素，优先走零重建局部更新。 */
  function createNodeDom(node) {
    if (node.type === 'codeBlock') {
      const { root, handle } = createCodeElement(node)
      registerTextHandlesDeep(node, root)
      return { el: root, handle }
    }
    if (node.type === 'mathBlock') {
      const { root, handle } = createMathElement(node)
      registerTextHandlesDeep(node, root)
      return { el: root, handle }
    }
    const html = renderer.renderNode(node)
    const temp = document.createElement('template')
    temp.innerHTML = html
    const first = temp.content.firstElementChild
    if (first && (node.type === 'paragraph' || node.type === 'heading')) {
      const handle = captureInlineHandle(first, node)
      registerTextHandlesDeep(node, first)
      return { el: first, handle }
    }
    if (first && isContainerType(node.type)) {
      const handle = initContainerHandle(first, node)
      registerTextHandlesDeep(node, first)
      return { el: first, handle }
    }
    if (first) registerTextHandlesDeep(node, first)
    const frag = document.createDocumentFragment()
    frag.appendChild(temp.content)
    return { el: first ?? null, frag, handle: null }
  }

  function initContainerHandle(rootEl, node) {
    const childMap = new Map()
    const domChildren = rootEl.children
    const nodeChildren = node.children
    // 只有 DOM 子元素数量与 AST 子块一一对应时才启用子级复用。
    if (domChildren.length !== nodeChildren.length) return null
    for (let i = 0; i < nodeChildren.length; i++) {
      const child = nodeChildren[i]
      const domEl = domChildren[i]
      let childHandle = null
      if (child.type === 'paragraph' || child.type === 'heading') {
        childHandle = captureInlineHandle(domEl, child)
      } else if (child.type === 'codeBlock') {
        const codeEl = domEl.firstElementChild
        if (codeEl && codeEl.firstChild && codeEl.firstChild.nodeType === 3) {
          const { language, label } = extractCodeLanguage(child)
          childHandle = {
            kind: 'code',
            textNode: codeEl.firstChild,
            language,
            label,
          }
        }
      } else if (child.type === 'mathBlock') {
        if (domEl.firstChild && domEl.firstChild.nodeType === 3) {
          childHandle = { kind: 'math', textNode: domEl.firstChild }
        }
      }
      childMap.set(child.id, {
        el: domEl,
        version: child.version,
        type: child.type,
        handle: childHandle,
      })
    }
    return {
      kind: 'container',
      rootEl,
      headerKey: containerHeaderKey(node),
      childMap,
    }
  }

  function tryPatchContainer(handle, node) {
    if (!handle || handle.kind !== 'container') return false
    if (handle.headerKey !== containerHeaderKey(node)) return false
    const rootEl = handle.rootEl
    const childMap = handle.childMap
    const children = node.children
    const liveIds = new Set()
    let prevEl = null
    let patchedAny = false
    let appendedTail = false

    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      liveIds.add(child.id)
      let entry = childMap.get(child.id)
      if (entry === undefined) {
        const created = createNodeDom(child)
        if (!created.el) return false
        entry = {
          el: created.el,
          version: child.version,
          type: child.type,
          handle: created.handle,
        }
        childMap.set(child.id, entry)
        patchedAny = true
      } else if (entry.version !== child.version || entry.type !== child.type) {
        if (tryPatchLeaf(entry.handle, child)) {
          entry.version = child.version
          appendedTail = true
        } else {
          const created = createNodeDom(child)
          if (!created.el) return false
          rootEl.replaceChild(created.el, entry.el)
          entry.el = created.el
          entry.version = child.version
          entry.type = child.type
          entry.handle = created.handle
          patchedAny = true
        }
      }
      if (prevEl === null) {
        if (rootEl.firstElementChild !== entry.el) {
          rootEl.insertBefore(entry.el, rootEl.firstChild)
        }
      } else if (prevEl.nextElementSibling !== entry.el) {
        rootEl.insertBefore(entry.el, prevEl.nextElementSibling)
      }
      prevEl = entry.el
    }

    for (const [id, entry] of childMap) {
      if (liveIds.has(id)) continue
      entry.el.remove()
      childMap.delete(id)
      patchedAny = true
    }

    if (appendedTail && !patchedAny) tailAppends++
    else if (patchedAny || appendedTail) partialPatches++
    return true
  }

  function tryPatchLeaf(handle, node) {
    if (!handle) return false
    if (handle.kind === 'code' && node.type === 'codeBlock') {
      const { language, label } = extractCodeLanguage(node)
      if (handle.language !== language || handle.label !== label) return false
      handle.textNode.data = node.value
      return true
    }
    if (handle.kind === 'math' && node.type === 'mathBlock') {
      handle.textNode.data = node.value
      return true
    }
    if (handle.kind === 'inline' && (node.type === 'paragraph' || node.type === 'heading')) {
      return tryPatchInlineHandle(handle, node)
    }
    return false
  }

  function renderRecordFresh(rec, node, preserveHeight = false) {
    const wrapper = rec.el
    resetRecHighlight(rec)
    if (!preserveHeight) {
      rec.measured = false
      rec.intrinsicApplied = false
      rec.height = estimateBlockHeight(node)
      wrapper.style.containIntrinsicSize = ''
    }
    wrapper.textContent = ''
    rec.handle = null
    if (node.type === 'codeBlock') {
      const { root, handle } = createCodeElement(node)
      wrapper.appendChild(root)
      rec.handle = handle
      registerTextHandlesDeep(node, root)
    } else if (node.type === 'mathBlock') {
      const { root, handle } = createMathElement(node)
      wrapper.appendChild(root)
      rec.handle = handle
      registerTextHandlesDeep(node, root)
    } else {
      wrapper.innerHTML = renderer.renderNode(node)
      const first = wrapper.firstElementChild
      if (first && (node.type === 'paragraph' || node.type === 'heading')) {
        rec.handle = captureInlineHandle(first, node)
      } else if (first && isContainerType(node.type)) {
        rec.handle = initContainerHandle(first, node)
      }
      if (first) registerTextHandlesDeep(node, first)
    }
    rec.type = node.type
    rec.version = node.version
    rec.closed = node.closed
    if (node.closed) applyClosedPlaceholder(rec)
    if (!preserveHeight && rec.closed) markNeedsMeasure(rec)
    fullRebuilds++
  }

  function updateRecordElement(rec, node) {
    if (rec.el === null) {
      const wrapper = document.createElement('div')
      wrapper.className = node.closed ? 'md-block is-closed' : 'md-block'
      rec.intrinsicApplied = false
      rec.el = wrapper
      renderRecordFresh(rec, node, true)
      if (node.closed) applyClosedPlaceholder(rec)
      if (node.closed && !rec.measured) markNeedsMeasure(rec)
      return
    }

    const typeChanged = rec.type !== node.type
    const versionChanged = rec.version !== node.version
    const wasClosed = rec.closed

    if (typeChanged) {
      renderRecordFresh(rec, node)
    } else if (versionChanged) {
      if (tryPatchLeaf(rec.handle, node)) {
        resetRecHighlight(rec)
        rec.version = node.version
        if (!rec.measured) rec.height = estimateBlockHeight(node)
        tailAppends++
      } else if (isContainerType(node.type) && tryPatchContainer(rec.handle, node)) {
        resetRecHighlight(rec)
        rec.version = node.version
        if (!rec.measured) rec.height = estimateBlockHeight(node)
      } else {
        renderRecordFresh(rec, node)
      }
    }

    if (node.closed && !wasClosed) {
      rec.closed = true
      rec.el.classList.add('is-closed')
      applyClosedPlaceholder(rec)
      if (!rec.measured) markNeedsMeasure(rec)
    } else if (!node.closed && wasClosed) {
      rec.closed = false
      rec.measured = false
      rec.intrinsicApplied = false
      unobserveRec(rec)
      resetRecHighlight(rec)
      rec.el.classList.remove('is-closed')
      rec.el.style.containIntrinsicSize = ''
    }
  }

  function createRecord(node) {
    return {
      id: node.id,
      node,
      type: node.type,
      version: -1,
      closed: false,
      el: null,
      handle: null,
      height: estimateBlockHeight(node),
      measured: false,
      intrinsicApplied: false,
      intrinsicQueued: false,
      measureQueued: false,
      highlightRequested: false,
    }
  }

  function ensureRecord(node) {
    let rec = records.get(node.id)
    if (rec === undefined) {
      rec = createRecord(node)
      records.set(node.id, rec)
    } else {
      rec.node = node
    }
    return rec
  }

  function findTopNode(blockId) {
    const list = engine.nodes
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === blockId) return list[i]
    }
    return undefined
  }

  function closeRecord(rec) {
    if (!rec.closed) {
      rec.closed = true
      if (rec.el !== null) {
        rec.el.classList.add('is-closed')
        applyClosedPlaceholder(rec)
        if (!rec.measured) markNeedsMeasure(rec)
      }
    } else if (rec.el !== null && !rec.el.classList.contains('is-closed')) {
      rec.el.classList.add('is-closed')
      applyClosedPlaceholder(rec)
      if (!rec.measured) markNeedsMeasure(rec)
    }
  }

  function syncRecordClosed(rec, node, wasClosed) {
    if (node.closed && !wasClosed) {
      rec.closed = true
      if (rec.el !== null) {
        rec.el.classList.add('is-closed')
        applyClosedPlaceholder(rec)
        if (!rec.measured) markNeedsMeasure(rec)
      }
    } else if (!node.closed && wasClosed) {
      rec.closed = false
      rec.measured = false
      rec.intrinsicApplied = false
      unobserveRec(rec)
      resetRecHighlight(rec)
      if (rec.el !== null) {
        rec.el.classList.remove('is-closed')
        rec.el.style.containIntrinsicSize = ''
      }
    } else {
      rec.closed = node.closed
    }
  }

  function applyBlockUpdatePatch(rec, node) {
    rec.node = node
    if (rec.el === null) {
      rec.type = node.type
      rec.version = node.version
      rec.closed = node.closed
      if (!rec.measured) rec.height = estimateBlockHeight(node)
      return
    }
    const wasClosed = rec.closed
    if (rec.type !== node.type) {
      renderRecordFresh(rec, node)
    } else if (tryPatchLeaf(rec.handle, node)) {
      resetRecHighlight(rec)
      rec.version = node.version
      rec.type = node.type
      if (!rec.measured) rec.height = estimateBlockHeight(node)
      tailAppends++
    } else if (isContainerType(node.type) && tryPatchContainer(rec.handle, node)) {
      resetRecHighlight(rec)
      rec.version = node.version
      rec.type = node.type
      if (!rec.measured) rec.height = estimateBlockHeight(node)
    } else {
      renderRecordFresh(rec, node)
    }
    syncRecordClosed(rec, node, wasClosed)
  }

  function applyTextPatch(patch) {
    let rec = records.get(patch.blockId)
    if (rec === undefined) {
      const node = findTopNode(patch.blockId)
      if (node === undefined) return
      rec = ensureRecord(node)
    }
    const node = rec.node
    const previousVersion = rec.version
    if (rec.el !== null) {
      const entry = textHandles.get(patch.nodeId)
      if (entry !== undefined && rec.el.contains(entry.textNode)) {
        resetRecHighlight(rec)
        if (patch.op === 'appendText') {
          entry.textNode.appendData(entry.inline ? normalizeText(patch.text) : patch.text)
        } else {
          entry.textNode.replaceData(
            patch.offset,
            patch.deleteCount,
            entry.inline ? normalizeText(patch.text) : patch.text,
          )
        }
        tailAppends++
      } else {
        renderRecordFresh(rec, node)
        if (node.closed) markNeedsMeasure(rec)
      }
    }
    if (!rec.measured && previousVersion !== node.version) {
      rec.height = estimateBlockHeight(node)
    }
    rec.version = node.version
  }

  /** 按发生顺序直接回放引擎结构化补丁，精准更新 records 与 DOM。 */
  function replayPatches() {
    const patches = engine.patches
    for (let i = 0; i < patches.length; i++) {
      const patch = patches[i]
      switch (patch.op) {
        case 'appendText':
        case 'replaceText':
          applyTextPatch(patch)
          break
        case 'insertBlock': {
          const rec = ensureRecord(patch.node)
          if (!rec.measured) rec.height = estimateBlockHeight(patch.node)
          break
        }
        case 'removeBlock': {
          const rec = records.get(patch.blockId)
          if (rec !== undefined) {
            detachRecordElement(rec)
            records.delete(patch.blockId)
          }
          break
        }
        case 'replaceBlock': {
          const old = records.get(patch.oldBlockId)
          if (old !== undefined) {
            detachRecordElement(old)
            records.delete(patch.oldBlockId)
          }
          const rec = ensureRecord(patch.node)
          if (!rec.measured) rec.height = estimateBlockHeight(patch.node)
          break
        }
        case 'updateBlock': {
          let rec = records.get(patch.blockId)
          if (rec === undefined) rec = ensureRecord(patch.node)
          applyBlockUpdatePatch(rec, patch.node)
          break
        }
        case 'closeBlock': {
          const rec = records.get(patch.blockId)
          if (rec !== undefined) {
            if (rec.node !== undefined) rec.version = rec.node.version
            closeRecord(rec)
          }
          break
        }
      }
    }
  }

  /**
   * 按缓存的视口区间同步 DOM 挂载与上下占位垫片高度。
   * 末尾块与所有未闭合活跃块始终锁定挂载，绝不卸载。
   */
  function syncWindow() {
    applyPendingIntrinsic()

    const list = engine.nodes
    const count = list.length
    const liveIds = new Set()

    // 第一遍：确保记录存在，更新未实测块估算高度，并计算前缀高度。
    let totalHeight = 0
    const tops = new Float64Array(count)
    const recs = []
    for (let i = 0; i < count; i++) {
      const node = list[i]
      liveIds.add(node.id)
      let rec = records.get(node.id)
      if (rec === undefined) {
        rec = createRecord(node)
        records.set(node.id, rec)
      } else {
        rec.node = node
        if (!rec.measured && rec.version !== node.version) {
          rec.height = estimateBlockHeight(node)
        }
      }
      tops[i] = totalHeight
      recs[i] = rec
      totalHeight += rec.height
    }

    // 移除已从 engine.nodes 中消失的记录。
    for (const [id, rec] of records) {
      if (liveIds.has(id)) continue
      detachRecordElement(rec)
      records.delete(id)
    }

    const range = scroll.getWindowRange()
    const mountFlags = new Uint8Array(count)
    let firstMounted = -1
    let lastMounted = -1
    for (let i = 0; i < count; i++) {
      const rec = recs[i]
      const top = tops[i]
      const bottom = top + rec.height
      const inView = bottom >= range.min && top <= range.max
      const pinned = !rec.node.closed || i === count - 1
      if (inView || pinned) {
        mountFlags[i] = 1
        if (firstMounted === -1) firstMounted = i
        lastMounted = i
      }
    }

    let gapStart = -1
    let gapEnd = -1
    if (firstMounted !== -1) {
      for (let i = firstMounted + 1; i < lastMounted; i++) {
        if (mountFlags[i] === 0) {
          gapStart = i
          let j = i
          while (j < lastMounted && mountFlags[j] === 0) j++
          gapEnd = j - 1
          break
        }
      }
    }

    const topPad = firstMounted >= 0 ? tops[firstMounted] : 0
    const midPad = gapStart !== -1 ? tops[gapEnd] + recs[gapEnd].height - tops[gapStart] : 0
    const lastRec = lastMounted >= 0 ? recs[lastMounted] : null
    const bottomPad =
      lastRec !== null ? Math.max(0, totalHeight - (tops[lastMounted] + lastRec.height)) : 0

    const mountedRecs = []
    const desired = [topSpacer]
    let insertedMid = false
    for (let i = 0; i < count; i++) {
      const rec = recs[i]
      if (mountFlags[i] === 1) {
        if (gapStart !== -1 && !insertedMid && i > gapEnd) {
          desired.push(midSpacer)
          insertedMid = true
        }
        updateRecordElement(rec, rec.node)
        desired.push(rec.el)
        mountedRecs.push(rec)
      } else if (rec.el !== null) {
        unobserveRec(rec)
        resetRecHighlight(rec)
        rec.el.remove()
        rec.el = null
        rec.handle = null
        rec.intrinsicApplied = false
      }
    }
    if (!insertedMid && midSpacer.parentNode === mountEl) midSpacer.remove()
    desired.push(bottomSpacer)
    // 先增高占位垫片、再增删节点、最后收缩垫片，避免中间态滚动高度变小触发浏览器钳制 scrollTop。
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
    mountedBlockCount = mountedRecs.length

    for (let i = 0; i < mountedRecs.length; i++) {
      const rec = mountedRecs[i]
      if (rec.closed) {
        observeRec(rec)
        requestHighlight(rec)
      } else {
        unobserveRec(rec)
        resetRecHighlight(rec)
      }
    }
  }

  /** Phase 1 写：同帧合批后的字符串一次写入 engine 并回放补丁同步 DOM。 */
  function writeFrame(mergedChunk) {
    if (mergedChunk.length > 0) {
      const parseStart = nowMs()
      engine.write(mergedChunk)
      parseMs += nowMs() - parseStart
      if (engine.patches.length > 0) {
        replayPatches()
        commitFrames++
      }
    }
    syncWindow()
  }

  /** Phase 1 写：结束流并回放最终闭合补丁。 */
  function finishFrame() {
    const parseStart = nowMs()
    engine.end()
    parseMs += nowMs() - parseStart
    if (engine.patches.length > 0) {
      replayPatches()
      commitFrames++
    }
    syncWindow()
  }

  /** Phase 2 读：统一读取视口尺寸与新闭合块 offsetHeight，不做任何 DOM 写操作。 */
  function readMetrics() {
    scroll.readViewport()
    if (pendingMeasure.length === 0) return
    for (let i = 0; i < pendingMeasure.length; i++) {
      const rec = pendingMeasure[i]
      rec.measureQueued = false
      if (rec.el === null) continue
      const height = rec.el.offsetHeight
      if (height > 0) {
        if (!rec.measured || Math.abs(height - rec.height) > 0.5) {
          rec.height = height
          rec.measured = true
          rec.intrinsicApplied = false
          queueIntrinsic(rec)
        } else if (!rec.intrinsicApplied) {
          queueIntrinsic(rec)
        }
      }
    }
    pendingMeasure = []
  }

  /** Phase 3 贴底写：仅当 stickyBottom 为真时自动跟底，用户回看时不抢滚动条。 */
  function commitScroll(autoScroll) {
    if (autoScroll && scroll.stickyBottom) {
      scroll.stickToBottom()
    }
    syncWindow()
  }

  /** 用户滚动或同步滚动时：先读视口，再还原滚回的闭合块。 */
  function onScroll() {
    scroll.onScroll()
    syncWindow()
  }

  function getLastScrollHeight() {
    return scroll.lastScrollHeight
  }

  function getFullHtml() {
    return renderer.renderToString(engine.nodes)
  }

  function getStats() {
    return {
      tailAppends,
      partialPatches,
      fullRebuilds,
      mountedBlocks: mountedBlockCount,
      totalBlocks: engine.nodes.length,
      mountedElements: mountEl.querySelectorAll('*').length,
      commitFrames,
      parseMs,
      stickyBottom: scroll.stickyBottom,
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

  function destroy() {
    cancelResizeSync()
    resizeWatcher.disconnect()
    for (const rec of records.values()) resetRecHighlight(rec)
    if (unsubscribeHighlighter !== null) {
      unsubscribeHighlighter()
      unsubscribeHighlighter = null
    }
  }

  attachHighlighter(codeHighlighter)

  return {
    reset,
    writeFrame,
    finishFrame,
    readMetrics,
    commitScroll,
    onScroll,
    getLastScrollHeight,
    getFullHtml,
    getStats,
    setCodeHighlighter,
    destroy,
  }
}
