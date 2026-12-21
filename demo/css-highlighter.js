/**
 * 零 <span> 代码高亮：CSS Custom Highlight API + 独立词法 Worker。
 * 文本节点保持纯文本，只给 Range 着色；不支持的环境静默降级。
 */

const TOKEN_NAMES = [
  '',
  'md-tok-keyword',
  'md-tok-string',
  'md-tok-comment',
  'md-tok-number',
  'md-tok-type',
  'md-tok-operator',
]

let sharedHighlightSets = null

export function isCssHighlightSupported() {
  return (
    typeof CSS !== 'undefined' &&
    CSS !== null &&
    'highlights' in CSS &&
    typeof Highlight !== 'undefined'
  )
}

function ensureHighlightSets() {
  if (!isCssHighlightSupported()) return null
  if (sharedHighlightSets !== null) return sharedHighlightSets
  const sets = [null]
  for (let type = 1; type <= 6; type++) {
    const name = TOKEN_NAMES[type]
    let highlight = CSS.highlights.get(name)
    if (!highlight) {
      highlight = new Highlight()
      CSS.highlights.set(name, highlight)
    }
    sets[type] = highlight
  }
  sharedHighlightSets = sets
  return sets
}

export function createCssCodeHighlighter({ enabled = true } = {}) {
  const supported = isCssHighlightSupported()
  const sets = supported ? ensureHighlightSets() : null
  let active = enabled !== false
  let destroyed = false
  let worker = null
  let workerBroken = false

  /** blockId -> { version, textNode, code, ranges: Array<{ type, range }> } */
  const blocks = new Map()
  /** blockId -> { version, textNode, code } */
  const pending = new Map()
  const listeners = new Set()
  const stats = {
    requests: 0,
    responses: 0,
    applied: 0,
    discarded: 0,
    errors: 0,
  }

  function notify() {
    for (const listener of listeners) {
      try {
        listener(active)
      } catch {
        // 订阅方异常不影响高亮生命周期。
      }
    }
  }

  function makeRange(textNode, start, end) {
    if (typeof StaticRange !== 'undefined') {
      try {
        return new StaticRange({
          startContainer: textNode,
          startOffset: start,
          endContainer: textNode,
          endOffset: end,
        })
      } catch {
        // 某些环境 StaticRange 构造受限时退回普通 Range。
      }
    }
    if (typeof document !== 'undefined' && typeof document.createRange === 'function') {
      try {
        const range = document.createRange()
        range.setStart(textNode, start)
        range.setEnd(textNode, end)
        return range
      } catch {
        return null
      }
    }
    return null
  }

  function clearRanges(blockId) {
    const entry = blocks.get(blockId)
    if (entry === undefined) return
    for (let i = 0; i < entry.ranges.length; i++) {
      const item = entry.ranges[i]
      const set = sets ? sets[item.type] : null
      if (!set) continue
      try {
        set.delete(item.range)
      } catch {
        // 忽略已失效 range。
      }
    }
    blocks.delete(blockId)
  }

  function clearAllInternal() {
    for (const blockId of Array.from(blocks.keys())) clearRanges(blockId)
    blocks.clear()
    pending.clear()
  }

  function handleWorkerMessage(event) {
    const message = event.data
    if (!message || typeof message !== 'object') return
    const blockId = message.blockId
    const request = pending.get(blockId)
    if (request === undefined) {
      stats.discarded++
      return
    }
    if (!active || destroyed || request.version !== message.version) {
      stats.discarded++
      return
    }
    pending.delete(blockId)
    stats.responses++
    const rawTokens = message.tokens
    if (!rawTokens || typeof rawTokens.length !== 'number') {
      stats.discarded++
      return
    }
    const tokens =
      rawTokens instanceof Uint32Array
        ? rawTokens
        : ArrayBuffer.isView(rawTokens) && rawTokens.byteLength % 4 === 0
          ? new Uint32Array(rawTokens.buffer, rawTokens.byteOffset, rawTokens.byteLength / 4)
          : null
    if (tokens === null || tokens.length % 3 !== 0) {
      stats.discarded++
      return
    }

    clearRanges(blockId)
    const textNode = request.textNode
    const code = request.code
    const maxLength = code.length
    const ranges = []
    let previousEnd = 0
    for (let i = 0; i < tokens.length; i += 3) {
      const type = tokens[i]
      const start = tokens[i + 1]
      const end = tokens[i + 2]
      if (type < 1 || type > 6) continue
      if (start < previousEnd || end <= start || end > maxLength) continue
      const range = makeRange(textNode, start, end)
      if (range === null) continue
      const set = sets ? sets[type] : null
      if (!set) continue
      try {
        set.add(range)
      } catch {
        continue
      }
      ranges.push({ type, range })
      previousEnd = end
    }
    blocks.set(blockId, {
      version: request.version,
      textNode,
      code,
      ranges,
    })
    stats.applied++
  }

  function ensureWorker() {
    if (worker !== null || workerBroken || destroyed || !supported) return worker
    if (typeof Worker === 'undefined') {
      workerBroken = true
      return null
    }
    try {
      worker = new Worker(new URL('./highlight-worker.js', import.meta.url), {
        type: 'module',
      })
      worker.onmessage = handleWorkerMessage
      worker.onerror = () => {
        stats.errors++
        pending.clear()
        if (worker !== null) {
          worker.terminate()
          worker = null
        }
        workerBroken = false
      }
    } catch {
      stats.errors++
      worker = null
      workerBroken = true
    }
    return worker
  }

  function clearBlock(blockId) {
    pending.delete(blockId)
    clearRanges(blockId)
  }

  function clearAll() {
    clearAllInternal()
  }

  function highlightBlock(blockId, textNode, language, version = 0) {
    if (!supported || !active || destroyed) {
      clearBlock(blockId)
      return
    }
    if (!textNode || typeof textNode !== 'object') return
    const code =
      typeof textNode.data === 'string' ? textNode.data : String(textNode.textContent || '')
    if (code.length === 0) {
      clearBlock(blockId)
      return
    }
    const completed = blocks.get(blockId)
    if (
      completed !== undefined &&
      completed.version === version &&
      completed.textNode === textNode &&
      completed.code === code
    ) {
      return
    }
    const inFlight = pending.get(blockId)
    if (
      inFlight !== undefined &&
      inFlight.version === version &&
      inFlight.textNode === textNode &&
      inFlight.code === code
    ) {
      return
    }
    const target = ensureWorker()
    if (target === null) return
    clearRanges(blockId)
    pending.set(blockId, { version, textNode, code })
    stats.requests++
    target.postMessage({
      type: 'tokenize',
      blockId,
      version,
      code,
      language: language || '',
    })
  }

  function setEnabled(next) {
    const value = next !== false
    if (value === active) return
    active = value
    if (!active) clearAllInternal()
    notify()
  }

  function subscribe(listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function destroy() {
    if (destroyed) return
    destroyed = true
    clearAllInternal()
    pending.clear()
    if (worker !== null) {
      worker.terminate()
      worker = null
    }
    listeners.clear()
  }

  return {
    get supported() {
      return supported
    },
    isEnabled() {
      return active
    },
    setEnabled,
    highlightBlock,
    clearBlock,
    clearAll,
    destroy,
    subscribe,
    getStats() {
      return {
        supported,
        enabled: active,
        blocks: blocks.size,
        pending: pending.size,
        ...stats,
      }
    },
  }
}
