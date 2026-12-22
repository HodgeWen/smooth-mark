/**
 * 独立解析 Worker：主线程只接收轻量补丁与预渲染 HTML，不执行 Markdown 解析。
 * 模块 Worker 直接复用核心库与 demo 渲染函数。
 */

import {
  container,
  createMarkdownEngine,
  createMarkdownRenderer,
  createStreamCoalescer,
  gfm,
  html,
  math,
} from '../src/index.ts'
import { extractCodeLanguage, htmlRenderer } from './renderer.js'
import { estimateBlockHeight } from './virtual-core.js'

const extensions = [gfm(), math(), html(), container()]

const engine = createMarkdownEngine({
  extensions,
  inlineUnclosed: 'optimistic',
  trackPatches: true,
})
const renderer = createMarkdownRenderer({ renderer: htmlRenderer })

let ended = false
let cumulativeParseMs = 0

function tailTextIdOf(node) {
  if (node.type !== 'paragraph' && node.type !== 'heading') return 0
  const children = node.children
  if (!children || children.length === 0) return 0
  const last = children[children.length - 1]
  return last && last.type === 'text' ? last.id : 0
}

function codeLanguageOf(node) {
  if (node.type !== 'codeBlock') return ''
  return extractCodeLanguage(node).language || ''
}

function blockPayload(node, html, extra) {
  const payload = {
    blockId: node.id,
    blockType: node.type,
    version: node.version,
    closed: node.closed,
    estHeight: estimateBlockHeight(node),
    html,
    ...extra,
  }
  const tailTextId = tailTextIdOf(node)
  if (tailTextId) payload.tailTextId = tailTextId
  const lang = codeLanguageOf(node)
  if (lang) payload.lang = lang
  return payload
}

function findTopNode(blockId) {
  const list = engine.nodes
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].id === blockId) return list[i]
  }
  return undefined
}

function isDirectTextTarget(node, nodeId) {
  if (!node) return false
  if (node.type === 'codeBlock' || node.type === 'mathBlock') return nodeId === node.id
  if (node.type === 'paragraph' || node.type === 'heading') {
    const children = node.children
    if (!children || children.length === 0) return false
    const last = children[children.length - 1]
    return last.type === 'text' && last.id === nodeId
  }
  return false
}

function serializeTextPatch(patch) {
  const base = {
    op: patch.op,
    blockId: patch.blockId,
    nodeId: patch.nodeId,
  }
  if (patch.op === 'replaceText') {
    base.offset = patch.offset
    base.deleteCount = patch.deleteCount
  }
  base.text = patch.text
  const node = findTopNode(patch.blockId)
  if (!isDirectTextTarget(node, patch.nodeId)) {
    if (node !== undefined) {
      const html = renderer.renderNode(node)
      Object.assign(base, blockPayload(node, html))
    }
  }
  return base
}

function serializePatches() {
  const patches = engine.patches
  if (patches.length === 0) return []
  const serialized = []
  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i]
    switch (patch.op) {
      case 'appendText':
      case 'replaceText':
        serialized.push(serializeTextPatch(patch))
        break
      case 'insertBlock':
        serialized.push(
          blockPayload(patch.node, renderer.renderNode(patch.node), {
            op: 'insertBlock',
            index: patch.index,
          }),
        )
        break
      case 'replaceBlock':
        serialized.push(
          blockPayload(patch.node, renderer.renderNode(patch.node), {
            op: 'replaceBlock',
            index: patch.index,
            oldBlockId: patch.oldBlockId,
          }),
        )
        break
      case 'updateBlock': {
        const extra = { op: 'updateBlock', blockId: patch.blockId }
        if (patch.dirtyChildIds !== undefined) {
          extra.dirtyChildIds = Array.from(patch.dirtyChildIds)
        }
        serialized.push(blockPayload(patch.node, renderer.renderNode(patch.node), extra))
        break
      }
      case 'removeBlock':
        serialized.push({
          op: 'removeBlock',
          index: patch.index,
          blockId: patch.blockId,
        })
        break
      case 'closeBlock':
        serialized.push({ op: 'closeBlock', blockId: patch.blockId })
        break
    }
  }
  return serialized
}

function coalescerStats() {
  const stats = coalescer.stats
  return {
    pushedChunks: stats.pushedChunks,
    pushedChars: stats.pushedChars,
    flushCount: stats.flushCount,
    pendingChars: stats.pendingChars,
    currentIntervalMs: stats.currentIntervalMs,
  }
}

function postFrame(parseMs) {
  const patches = serializePatches()
  self.postMessage({
    type: 'frame',
    patches,
    totalBlocks: engine.nodes.length,
    parseMs,
    parseMsTotal: cumulativeParseMs,
    coalesce: coalescerStats(),
  })
}

function handleFlush(chunk) {
  const parseStart = performance.now()
  engine.write(chunk)
  const parseMs = performance.now() - parseStart
  cumulativeParseMs += parseMs
  postFrame(parseMs)
}

function handleEnd() {
  if (ended) return
  ended = true
  const parseStart = performance.now()
  engine.end()
  const parseMs = performance.now() - parseStart
  cumulativeParseMs += parseMs
  postFrame(parseMs)
  const html = renderer.renderToString(engine.nodes)
  self.postMessage({
    type: 'end',
    html,
    totalBlocks: engine.nodes.length,
    parseMs,
    parseMsTotal: cumulativeParseMs,
    coalesce: coalescerStats(),
  })
}

const coalescer = createStreamCoalescer({
  onFlush: handleFlush,
  onEnd: handleEnd,
})

function resetState() {
  coalescer.reset()
  engine.reset()
  renderer.invalidate()
  ended = false
  cumulativeParseMs = 0
}

self.onmessage = (event) => {
  const message = event.data
  if (!message || typeof message !== 'object') return
  switch (message.type) {
    case 'push':
      if (typeof message.chunk === 'string') coalescer.push(message.chunk)
      break
    case 'config':
      if (message.patch && typeof message.patch === 'object') {
        coalescer.configure(message.patch)
      }
      break
    case 'end': {
      const drainImmediately =
        message.drainImmediately === undefined ? true : Boolean(message.drainImmediately)
      coalescer.end(drainImmediately)
      break
    }
    case 'reset':
      resetState()
      break
  }
}
