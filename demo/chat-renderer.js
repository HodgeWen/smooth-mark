/**
 * 面向 AI Chat 的极致流式渲染控制器（纯 demo 消费端，核心库零 DOM 耦合）。
 *
 * 能力：
 * 1. 活跃块零整块重建：codeBlock / mathBlock / 段落 / 标题尾部直接 Text.appendData / replaceData；
 *    list / table / blockquote / container 按子块 id + version 局部复用 DOM。
 * 2. 已闭合块两级减负：
 *    - 第一级：.is-closed 启用 contain: layout style paint + content-visibility: auto，
 *      帧尾读阶段实测 offsetHeight，下帧写阶段回填 contain-intrinsic-size。
 *    - 第二级：基于 engine.nodes + 闭合块高度缓存的块级虚拟化，视口外已闭合块卸载 DOM
 *      只留顶部/底部占位垫片，滚回时走 engine.renderNode(node) 缓存还原，末尾活跃块锁定不卸载。
 * 3. 严格读写分离：writeFrame / finishFrame 只写 DOM；readMetrics 只读几何；commitScroll 只写 scrollTop。
 */

import { extractCodeLanguage, formatContainerLabel } from './renderer.js'

const DEFAULT_OVERSCAN = 600

function normalizeText(value) {
  return value.indexOf('\n') === -1 ? value : value.replace(/\n/g, ' ')
}

/** 增量更新单个 Text 节点：优先 appendData，围栏占位换行前插入时 O(1) 探测 replaceData。 */
function patchTextNode(textNode, prev, next) {
  if (prev === next) return false
  if (next.startsWith(prev)) {
    textNode.appendData(next.slice(prev.length))
    return true
  }
  const prevLen = prev.length
  const nextLen = next.length
  // 围栏代码块未闭合末行常带占位 '\n'，新增字符插在倒数第 1 个字符之前。
  if (
    prevLen > 0 &&
    prev.charCodeAt(prevLen - 1) === 10 &&
    nextLen > prevLen &&
    next.startsWith(prev.slice(0, prevLen - 1))
  ) {
    textNode.replaceData(prevLen - 1, 1, next.slice(prevLen - 1))
    return true
  }
  const limit = Math.min(prevLen, nextLen)
  let prefix = 0
  while (prefix < limit && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++
  textNode.replaceData(prefix, prevLen - prefix, next.slice(prefix))
  return true
}

/** 估算尚未实测块的初始高度（px），用于首帧虚拟化与占位垫片。 */
function estimateBlockHeight(node) {
  switch (node.type) {
    case 'heading':
      return node.level === 1 ? 56 : node.level === 2 ? 46 : 38
    case 'thematicBreak':
      return 34
    case 'codeBlock': {
      let lines = 1
      const val = node.value
      for (let i = 0; i < val.length; i++) {
        if (val.charCodeAt(i) === 10) lines++
      }
      return 48 + lines * 21
    }
    case 'mathBlock':
      return 74
    case 'table':
      return 44 + node.children.length * 36
    case 'list':
      return 24 + node.children.length * 30
    case 'container':
      return 64 + node.children.length * 44
    case 'blockquote':
      return 36 + node.children.length * 36
    default: {
      const children = node.children
      if (!children) return 44
      let chars = 0
      for (let i = 0; i < children.length; i++) {
        const val = children[i].value
        if (typeof val === 'string') chars += val.length
      }
      return Math.max(36, Math.ceil(chars / 48) * 24 + 18)
    }
  }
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
    handle: { kind: 'code', textNode, lastValue: node.value, language, label },
  }
}

function createMathElement(node) {
  const el = document.createElement('equation-block')
  const textNode = document.createTextNode(node.value)
  el.appendChild(textNode)
  return {
    root: el,
    handle: { kind: 'math', textNode, lastValue: node.value },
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
    lastTextValue: normalizeText(last.value),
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
  const nextValue = normalizeText(last.value)
  patchTextNode(handle.lastDomText, handle.lastTextValue, nextValue)
  handle.lastTextValue = nextValue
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
  mountEl,
  scrollEl,
  overscan = DEFAULT_OVERSCAN,
}) {
  const topSpacer = document.createElement('div')
  topSpacer.className = 'md-vspacer'
  const bottomSpacer = document.createElement('div')
  bottomSpacer.className = 'md-vspacer'

  /** @type {Map<number, any>} */
  const records = new Map()
  /** @type {any[]} */
  let pendingMeasure = []
  /** @type {any[]} */
  let pendingIntrinsic = []

  const midSpacer = document.createElement('div')
  midSpacer.className = 'md-vspacer'

  let viewportTop = 0
  let viewportHeight = 440
  let lastScrollHeight = 0

  let tailAppends = 0
  let partialPatches = 0
  let fullRebuilds = 0
  let mountedBlockCount = 0

  function reset() {
    records.clear()
    pendingMeasure = []
    pendingIntrinsic = []
    viewportTop = 0
    viewportHeight = 440
    lastScrollHeight = 0
    tailAppends = 0
    partialPatches = 0
    fullRebuilds = 0
    mountedBlockCount = 0
    topSpacer.style.height = '0px'
    midSpacer.style.height = '0px'
    bottomSpacer.style.height = '0px'
    mountEl.textContent = ''
    mountEl.appendChild(topSpacer)
    mountEl.appendChild(bottomSpacer)
  }

  /** 把单个节点（含嵌套子块）渲染到给定容器元素，优先走零重建局部更新。 */
  function createNodeDom(node) {
    if (node.type === 'codeBlock') {
      const { root, handle } = createCodeElement(node)
      return { el: root, handle }
    }
    if (node.type === 'mathBlock') {
      const { root, handle } = createMathElement(node)
      return { el: root, handle }
    }
    const html = engine.renderNode(node).join('')
    const temp = document.createElement('template')
    temp.innerHTML = html
    const first = temp.content.firstElementChild
    if (first && (node.type === 'paragraph' || node.type === 'heading')) {
      return { el: first, handle: captureInlineHandle(first, node) }
    }
    if (first && isContainerType(node.type)) {
      return { el: first, handle: initContainerHandle(first, node) }
    }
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
            lastValue: child.value,
            language,
            label,
          }
        }
      } else if (child.type === 'mathBlock') {
        if (domEl.firstChild && domEl.firstChild.nodeType === 3) {
          childHandle = { kind: 'math', textNode: domEl.firstChild, lastValue: child.value }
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
      patchTextNode(handle.textNode, handle.lastValue, node.value)
      handle.lastValue = node.value
      return true
    }
    if (handle.kind === 'math' && node.type === 'mathBlock') {
      patchTextNode(handle.textNode, handle.lastValue, node.value)
      handle.lastValue = node.value
      return true
    }
    if (handle.kind === 'inline' && (node.type === 'paragraph' || node.type === 'heading')) {
      return tryPatchInlineHandle(handle, node)
    }
    return false
  }

  function renderRecordFresh(rec, node) {
    const wrapper = rec.el
    wrapper.textContent = ''
    rec.handle = null
    if (node.type === 'codeBlock') {
      const { root, handle } = createCodeElement(node)
      wrapper.appendChild(root)
      rec.handle = handle
    } else if (node.type === 'mathBlock') {
      const { root, handle } = createMathElement(node)
      wrapper.appendChild(root)
      rec.handle = handle
    } else {
      wrapper.innerHTML = engine.renderNode(node).join('')
      const first = wrapper.firstElementChild
      if (first && (node.type === 'paragraph' || node.type === 'heading')) {
        rec.handle = captureInlineHandle(first, node)
      } else if (first && isContainerType(node.type)) {
        rec.handle = initContainerHandle(first, node)
      }
    }
    rec.type = node.type
    rec.version = node.version
    rec.closed = node.closed
    fullRebuilds++
  }

  function updateRecordElement(rec, node, dirty) {
    if (rec.el === null) {
      const wrapper = document.createElement('div')
      wrapper.className = node.closed ? 'md-block is-closed' : 'md-block'
      if (rec.measured && node.closed) {
        wrapper.style.containIntrinsicSize = `auto ${rec.height}px`
        rec.intrinsicApplied = true
      } else {
        rec.intrinsicApplied = false
      }
      rec.el = wrapper
      renderRecordFresh(rec, node)
      if (node.closed && !rec.measured) pendingMeasure.push(rec)
      return
    }

    const versionChanged = dirty.has(node) || rec.version !== node.version
    const typeChanged = rec.type !== node.type
    const wasClosed = rec.closed

    if (typeChanged) {
      renderRecordFresh(rec, node)
    } else if (versionChanged) {
      if (tryPatchLeaf(rec.handle, node)) {
        rec.version = node.version
        tailAppends++
      } else if (isContainerType(node.type) && tryPatchContainer(rec.handle, node)) {
        rec.version = node.version
      } else {
        renderRecordFresh(rec, node)
      }
    }

    if (node.closed && !wasClosed) {
      rec.closed = true
      rec.el.classList.add('is-closed')
      if (!rec.measured) pendingMeasure.push(rec)
    } else if (!node.closed && wasClosed) {
      rec.closed = false
      rec.measured = false
      rec.intrinsicApplied = false
      rec.el.classList.remove('is-closed')
      rec.el.style.containIntrinsicSize = ''
    }
  }

  function applyPendingIntrinsic() {
    if (pendingIntrinsic.length === 0) return
    for (let i = 0; i < pendingIntrinsic.length; i++) {
      const rec = pendingIntrinsic[i]
      if (rec.el !== null && rec.closed && rec.measured) {
        rec.el.style.containIntrinsicSize = `auto ${rec.height}px`
        rec.intrinsicApplied = true
      }
    }
    pendingIntrinsic.length = 0
  }

  /**
   * 按缓存的视口区间同步 DOM 挂载与上下占位垫片高度。
   * 末尾块与所有未闭合活跃块始终锁定挂载，绝不卸载。
   */
  function syncWindow(dirty) {
    applyPendingIntrinsic()

    const list = engine.nodes
    const count = list.length
    const liveIds = new Set()

    // 第一遍：确保记录存在，更新未实测块估算高度，并计算前缀高度。
    let totalHeight = 0
    const tops = Array.from({ length: count }, () => 0)
    const recs = Array.from({ length: count }, () => null)
    for (let i = 0; i < count; i++) {
      const node = list[i]
      liveIds.add(node.id)
      let rec = records.get(node.id)
      if (rec === undefined) {
        rec = {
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
        }
        records.set(node.id, rec)
      } else {
        rec.node = node
        if (!rec.measured && (dirty?.has(node) || rec.version !== node.version)) {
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
      if (rec.el !== null) rec.el.remove()
      records.delete(id)
    }

    const windowMin = Math.max(0, viewportTop - overscan)
    const windowMax = viewportTop + viewportHeight + overscan

    // 确定视口可见区间 [visStart, visEnd] 与必须锁定挂载的末尾/未闭合块。
    let visStart = count
    let visEnd = -1
    const mountFlags = new Uint8Array(count)
    for (let i = 0; i < count; i++) {
      const rec = recs[i]
      const top = tops[i]
      const bottom = top + rec.height
      const inView = bottom >= windowMin && top <= windowMax
      const pinned = !rec.node.closed || i === count - 1
      if (inView) {
        if (i < visStart) visStart = i
        if (i > visEnd) visEnd = i
      }
      if (inView || pinned) mountFlags[i] = 1
    }

    // 把挂载块分为连续视口段 + 可选的固定尾部段，避免流式期间滚回顶部时被迫挂载全部中间块。
    let topPad = 0
    let midPad = 0
    let bottomPad = 0
    let firstMounted = -1
    let lastMounted = -1
    for (let i = 0; i < count; i++) {
      if (mountFlags[i] === 1) {
        if (firstMounted === -1) firstMounted = i
        lastMounted = i
      }
    }

    // 找出第一段未挂载空洞（若存在，用 midSpacer 精确占位）。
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
      topPad = tops[firstMounted]
      if (gapStart !== -1) {
        midPad = tops[gapEnd] + recs[gapEnd].height - tops[gapStart]
      }
      bottomPad = Math.max(0, totalHeight - (tops[lastMounted] + recs[lastMounted].height))
    }

    // 卸载窗口外且未锁定的已闭合块 DOM（保留 rec.height 缓存）。
    let prevNode = topSpacer
    let mounted = 0
    if (mountEl.firstChild !== topSpacer) {
      mountEl.insertBefore(topSpacer, mountEl.firstChild)
    }

    let insertedMid = false
    const emptyDirty = dirty ?? new Set()
    for (let i = 0; i < count; i++) {
      const rec = recs[i]
      if (mountFlags[i] === 1) {
        if (gapStart !== -1 && !insertedMid && i > gapEnd) {
          if (prevNode.nextSibling !== midSpacer) {
            mountEl.insertBefore(midSpacer, prevNode.nextSibling)
          }
          prevNode = midSpacer
          insertedMid = true
        }
        updateRecordElement(rec, rec.node, emptyDirty)
        const el = rec.el
        if (prevNode.nextSibling !== el) {
          mountEl.insertBefore(el, prevNode.nextSibling)
        }
        prevNode = el
        mounted++
      } else if (rec.el !== null) {
        rec.el.remove()
        rec.el = null
        rec.handle = null
        rec.intrinsicApplied = false
      }
    }

    if (!insertedMid && midSpacer.parentNode === mountEl) midSpacer.remove()
    if (prevNode.nextSibling !== bottomSpacer) {
      mountEl.insertBefore(bottomSpacer, prevNode.nextSibling)
    }
    topSpacer.style.height = `${topPad}px`
    midSpacer.style.height = `${midPad}px`
    bottomSpacer.style.height = `${bottomPad}px`
    mountedBlockCount = mounted
  }

  /** Phase 1 写：同帧合批后的字符串一次写入 engine 并增量同步 DOM。 */
  function writeFrame(mergedChunk) {
    const dirty = new Set()
    if (mergedChunk.length > 0) {
      engine.write(mergedChunk)
      const changes = engine.changes
      for (let i = 0; i < changes.length; i++) dirty.add(changes[i])
    }
    syncWindow(dirty)
  }

  /** Phase 1 写：结束流并刷新最终闭合状态。 */
  function finishFrame() {
    engine.end()
    const dirty = new Set()
    const changes = engine.changes
    for (let i = 0; i < changes.length; i++) dirty.add(changes[i])
    syncWindow(dirty)
  }

  /** Phase 2 读：统一读取视口尺寸与新闭合块 offsetHeight，不做任何 DOM 写操作。 */
  function readMetrics() {
    viewportTop = scrollEl.scrollTop
    viewportHeight = scrollEl.clientHeight || viewportHeight
    lastScrollHeight = scrollEl.scrollHeight

    if (pendingMeasure.length === 0) return
    for (let i = 0; i < pendingMeasure.length; i++) {
      const rec = pendingMeasure[i]
      if (rec.el === null) continue
      const h = rec.el.offsetHeight
      if (h > 0) {
        if (!rec.measured || Math.abs(h - rec.height) > 0.5) {
          rec.height = h
          rec.measured = true
          pendingIntrinsic.push(rec)
        } else if (!rec.intrinsicApplied) {
          pendingIntrinsic.push(rec)
        }
      }
    }
    pendingMeasure.length = 0
  }

  /** Phase 3 贴底写：统一写 scrollTop 并同步 JS 缓存视口位置（供下帧卸载顶部闭合块）。 */
  function commitScroll(autoScroll) {
    if (autoScroll) {
      scrollEl.scrollTop = lastScrollHeight
      viewportTop = Math.max(0, lastScrollHeight - viewportHeight)
    }
  }

  /** 用户滚动或同步滚动时：先读视口，再还原滚回的闭合块。 */
  function onScroll() {
    viewportTop = scrollEl.scrollTop
    viewportHeight = scrollEl.clientHeight || viewportHeight
    syncWindow(null)
  }

  function getLastScrollHeight() {
    return lastScrollHeight
  }

  function getFullHtml() {
    return engine.render().join('')
  }

  function getStats() {
    return {
      tailAppends,
      partialPatches,
      fullRebuilds,
      mountedBlocks: mountedBlockCount,
      totalBlocks: engine.nodes.length,
      mountedElements: mountEl.querySelectorAll('*').length,
    }
  }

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
  }
}
