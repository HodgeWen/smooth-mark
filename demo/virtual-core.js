/**
 * Demo 虚拟化渲染共享工具：滚动挤压、方向感知 overscan、占位顺序批提交与帧统计。
 * 仅浏览器消费端使用，核心库零 DOM 耦合。
 */

export const FRAME_BUDGET_MS = 16.7
const DEFAULT_VIEWPORT_HEIGHT = 440
const STICKY_MARGIN = 24

export function nowMs() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index]
}

/** 估算尚未实测块的初始高度（px），用于首帧虚拟化、占位垫片与 Worker 载荷。 */
export function estimateBlockHeight(node) {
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

export function createFrameMetrics() {
  let totalMs = 0
  let peakFrameMs = 0
  let droppedFrames = 0
  let commitFrames = 0
  let frameTimes = []

  return {
    record(elapsed) {
      totalMs += elapsed
      commitFrames++
      frameTimes.push(elapsed)
      if (elapsed > peakFrameMs) peakFrameMs = elapsed
      if (elapsed > FRAME_BUDGET_MS) droppedFrames++
    },
    reset() {
      totalMs = 0
      peakFrameMs = 0
      droppedFrames = 0
      commitFrames = 0
      frameTimes = []
    },
    getStats() {
      return {
        totalMs,
        peakFrameMs,
        p95Ms: percentile(frameTimes, 0.95),
        droppedFrames,
        commitFrames,
      }
    },
  }
}

/**
 * 智能贴底 + 方向感知滚动状态。
 * 仅做同步内存状态维护；DOM 读取全部集中在 readViewport / onScroll 的读阶段。
 */
export function createScrollController({ scrollEl, stickyMargin = STICKY_MARGIN }) {
  let stickyBottom = true
  let scrollDir = 1
  let viewportTop = 0
  let viewportHeight = DEFAULT_VIEWPORT_HEIGHT
  let lastScrollHeight = 0
  let lastScrollTop = 0
  /** 程序化贴底写入的 scrollTop；-1 表示没有待确认的程序化滚动。 */
  let programmaticTarget = -1

  function reset() {
    stickyBottom = true
    scrollDir = 1
    viewportTop = 0
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT
    lastScrollHeight = 0
    lastScrollTop = 0
    programmaticTarget = -1
  }

  function syncViewportState(top, height, scrollHeight) {
    const isProgrammatic = programmaticTarget >= 0 && Math.abs(top - programmaticTarget) <= 2
    const previousScrollHeight = lastScrollHeight
    const delta = top - viewportTop
    if (delta > 1) scrollDir = 1
    else if (delta < -1) scrollDir = -1
    viewportTop = top
    viewportHeight = height
    lastScrollHeight = scrollHeight

    if (isProgrammatic) {
      // 程序化贴底期间内容仍在增长，不能按距离或方向误判为用户上滚。
      programmaticTarget = -1
      scrollDir = 1
      lastScrollTop = top
      return { top, height, scrollHeight, movedUp: false }
    }
    programmaticTarget = -1
    const distance = scrollHeight - top - height
    const movedUp = top < lastScrollTop - 2
    lastScrollTop = top
    // 内容在用户滚到底的同一帧仍在增长时，按上一帧底部位置识别“已滚到底”的意图。
    const reachedPreviousBottom =
      previousScrollHeight > 0 &&
      top >= previousScrollHeight - height - stickyMargin &&
      top <= previousScrollHeight - height + stickyMargin
    if (distance <= stickyMargin || reachedPreviousBottom) {
      stickyBottom = true
    } else if (movedUp) {
      stickyBottom = false
    }
    return { top, height, scrollHeight, movedUp }
  }

  function readViewport() {
    const top = scrollEl.scrollTop
    const height = scrollEl.clientHeight || viewportHeight
    const scrollHeight = scrollEl.scrollHeight
    return syncViewportState(top, height, scrollHeight)
  }

  function onScroll() {
    const top = scrollEl.scrollTop
    const height = scrollEl.clientHeight || viewportHeight
    const scrollHeight = scrollEl.scrollHeight
    return syncViewportState(top, height, scrollHeight)
  }

  function stickToBottom() {
    const maxTop = Math.max(0, lastScrollHeight - viewportHeight)
    scrollEl.scrollTop = maxTop
    programmaticTarget = maxTop
    scrollDir = 1
    viewportTop = maxTop
    lastScrollTop = maxTop
  }

  function getOverscan() {
    if (scrollDir < 0) return { top: 1000, bottom: 300 }
    return { top: 300, bottom: 600 }
  }

  function getWindowRange() {
    const overscan = getOverscan()
    return {
      min: Math.max(0, viewportTop - overscan.top),
      max: viewportTop + viewportHeight + overscan.bottom,
      top: overscan.top,
      bottom: overscan.bottom,
    }
  }

  return {
    reset,
    readViewport,
    onScroll,
    stickToBottom,
    getOverscan,
    getWindowRange,
    get stickyBottom() {
      return stickyBottom
    },
    get scrollDir() {
      return scrollDir
    },
    get viewportTop() {
      return viewportTop
    },
    get viewportHeight() {
      return viewportHeight
    },
    get lastScrollHeight() {
      return lastScrollHeight
    },
  }
}

/**
 * 把 mountEl 的直接子节点批量为期望顺序。
 * 连续新增（尚未挂载）的节点先进入同一个 DocumentFragment，最后只做一次 insertBefore；
 * 已就位节点不会重复移动，从而保证 top/mid/bottom spacer 与已有块顺序稳定。
 */
export function commitMountedOrder(mountEl, desiredNodes) {
  let prev = null
  let fragment = null
  let fragmentLast = null

  const flush = () => {
    if (fragment === null) return
    const anchor = prev === null ? mountEl.firstChild : prev.nextSibling
    mountEl.insertBefore(fragment, anchor)
    prev = fragmentLast
    fragment = null
    fragmentLast = null
  }

  for (let i = 0; i < desiredNodes.length; i++) {
    const node = desiredNodes[i]
    if (node === null || node === undefined) continue
    if (node.parentNode === mountEl) {
      flush()
      if (node.previousSibling !== prev) {
        mountEl.insertBefore(node, prev === null ? mountEl.firstChild : prev.nextSibling)
      }
      prev = node
    } else {
      if (fragment === null) fragment = document.createDocumentFragment()
      fragment.appendChild(node)
      fragmentLast = node
    }
  }
  flush()
}

/** 单例 ResizeObserver 包装；回调在观察队列内执行，调用方应延迟写 DOM 以避免循环。 */
export function createResizeWatcher(onResize) {
  const supported = typeof ResizeObserver !== 'undefined'
  let observer = null
  if (supported) {
    observer = new ResizeObserver((entries) => {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const box = entry.borderBoxSize
        let height = 0
        if (box) {
          const first = Array.isArray(box) ? box[0] : box
          if (first) height = first.blockSize
        }
        if (!height) height = entry.contentRect.height
        onResize(entry.target, height)
      }
    })
  }
  return {
    supported,
    observe(element) {
      if (observer !== null) observer.observe(element)
    },
    unobserve(element) {
      if (observer !== null) observer.unobserve(element)
    },
    disconnect() {
      if (observer !== null) observer.disconnect()
    },
  }
}
