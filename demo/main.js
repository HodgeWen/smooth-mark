import {
  container,
  createMarkdownEngine,
  createMarkdownRenderer,
  gfm,
  html,
  math,
  parseMarkdown,
} from '../src/index.ts'
import { readStreamStats } from '../src/stream/index.ts'
import { escapeHtml, htmlRenderer } from './renderer.js'

const $ = (id) => document.getElementById(id)
const sourceEl = $('source')
const previewEl = $('preview')
const statusEl = $('status')
const latencyEl = $('latency')
const progressBar = $('progress-bar')
const playButton = $('play')
const onceButton = $('once')
const resetButton = $('reset')
const policySelect = $('policy')
const speedSelect = $('speed')
const statChunks = $('stat-chunks')
const statTotal = $('stat-total')
const statActive = $('stat-active')
const statReparsed = $('stat-reparsed')
const statUpdated = $('stat-updated')

const extensions = [gfm(), math(), html(), container()]

function createEngine() {
  return createMarkdownEngine({
    extensions,
    inlineUnclosed: policySelect.value,
    renderer: htmlRenderer,
  })
}

const PLACEHOLDER =
  '<p class="placeholder">点击「流式播放」，查看 4～16 字符分片下的增量解析效果。</p>'

let engine = createEngine()
const fullRenderer = createMarkdownRenderer({ renderer: htmlRenderer })
let fullNodes = []
let mode = 'stream'
let blockElements = new Map()
let pendingChanges = new Set()
let renderScheduled = false
let playing = false
let runToken = 0
let chunkCount = 0
let inputTimer

function dedent(text) {
  const lines = text.replace(/^\n+/, '').replace(/\s+$/, '').split('\n')
  let indent = Infinity
  for (const line of lines) {
    if (line.trim() === '') continue
    indent = Math.min(indent, line.match(/^ */)[0].length)
  }
  return lines.map((line) => line.slice(indent === Infinity ? 0 : indent)).join('\n')
}

sourceEl.value = dedent(document.getElementById('sample').textContent) + '\n'

function setStatus(text) {
  statusEl.textContent = text
}

function walk(nodes) {
  let total = 0
  let active = 0
  const stack = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    total++
    if (!node.closed) active++
    if (node.children) {
      for (const child of node.children) stack.push(child)
    }
  }
  return { total, active }
}

function updateStats() {
  const stats = mode === 'stream' ? readStreamStats(engine) : undefined
  const { total, active } = walk(mode === 'stream' ? engine.nodes : fullNodes)
  statChunks.textContent = String(chunkCount)
  statTotal.textContent = String(total)
  statActive.textContent = String(active)
  statReparsed.textContent = String(stats?.reparsedNodeCount ?? 0)
}

function clearBlocks() {
  for (const wrapper of blockElements.values()) wrapper.remove()
  blockElements.clear()
  pendingChanges.clear()
}

function parseFull(text) {
  mode = 'full'
  fullNodes = parseMarkdown(text, { extensions })
  clearBlocks()
}

function collectChanges() {
  for (const node of engine.changes) pendingChanges.add(node)
}

function render() {
  const started = performance.now()
  let updated = 0
  try {
    const list = mode === 'stream' ? engine.nodes : fullNodes
    const renderer = mode === 'stream' ? engine : fullRenderer
    const dirty = pendingChanges
    pendingChanges = new Set()
    if (list.length > 0) previewEl.querySelector('.placeholder')?.remove()

    const live = new Set()
    let previous = null
    for (const node of list) {
      live.add(node.id)
      let wrapper = blockElements.get(node.id)
      if (wrapper === undefined) {
        wrapper = document.createElement('div')
        wrapper.className = 'md-block'
        wrapper.dataset.blockId = String(node.id)
        blockElements.set(node.id, wrapper)
      }
      if (
        dirty.has(node) ||
        wrapper.dataset.version !== String(node.version) ||
        wrapper.dataset.rendered !== '1'
      ) {
        wrapper.innerHTML = renderer.renderNode(node).join('')
        wrapper.dataset.version = String(node.version)
        wrapper.dataset.rendered = '1'
        updated++
      }
      if (previous === null) {
        if (previewEl.firstElementChild !== wrapper) {
          previewEl.insertBefore(wrapper, previewEl.firstChild)
        }
      } else if (previous.nextElementSibling !== wrapper) {
        previewEl.insertBefore(wrapper, previous.nextElementSibling)
      }
      previous = wrapper
    }

    for (const [id, wrapper] of blockElements) {
      if (live.has(id)) continue
      wrapper.remove()
      blockElements.delete(id)
    }
  } catch (error) {
    previewEl.innerHTML = `<pre>${escapeHtml(String(error))}</pre>`
  }
  latencyEl.textContent = `${(performance.now() - started).toFixed(2)} ms · 更新 ${updated} 块`
  statUpdated.textContent = String(updated)
  updateStats()
}

function scheduleRender() {
  if (renderScheduled) return
  renderScheduled = true
  requestAnimationFrame(() => {
    renderScheduled = false
    render()
  })
}

function stopIfPlaying() {
  if (!playing) return
  playing = false
  runToken++
  previewEl.classList.remove('is-streaming')
  sourceEl.readOnly = false
  playButton.textContent = '▶ 流式播放'
  playButton.classList.remove('is-playing')
  setStatus('已停止')
}

function finishPlayback() {
  playing = false
  previewEl.classList.remove('is-streaming')
  sourceEl.readOnly = false
  playButton.textContent = '▶ 流式播放'
  playButton.classList.remove('is-playing')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function splitChunks(text) {
  const chunks = []
  let index = 0
  while (index < text.length) {
    const size = 4 + Math.floor(Math.random() * 13)
    chunks.push(text.slice(index, index + size))
    index += size
  }
  return chunks
}

async function play() {
  if (playing) {
    stopIfPlaying()
    return
  }
  const text = sourceEl.value
  if (text.length === 0) return

  engine.reset()
  mode = 'stream'
  chunkCount = 0
  playing = true
  const token = ++runToken
  clearBlocks()
  previewEl.innerHTML = ''
  previewEl.classList.add('is-streaming')
  sourceEl.readOnly = true
  playButton.textContent = '■ 停止'
  playButton.classList.add('is-playing')
  progressBar.style.width = '0%'
  setStatus('流式解析中…')
  updateStats()

  const chunks = splitChunks(text)
  let written = 0
  for (const chunk of chunks) {
    if (!playing || token !== runToken) return
    engine.write(chunk)
    collectChanges()
    chunkCount++
    written += chunk.length
    scheduleRender()
    progressBar.style.width = `${(written / text.length) * 100}%`
    await sleep(Number(speedSelect.value))
  }
  if (!playing || token !== runToken) return

  engine.end()
  collectChanges()
  render()
  progressBar.style.width = '100%'
  setStatus(`完成 · ${chunks.length} 个分片`)
  finishPlayback()
}

function once() {
  stopIfPlaying()
  parseFull(sourceEl.value)
  chunkCount = 1
  render()
  progressBar.style.width = '100%'
  setStatus('parseMarkdown()')
}

function resetDemo() {
  stopIfPlaying()
  engine.reset()
  fullNodes = []
  mode = 'stream'
  chunkCount = 0
  clearBlocks()
  previewEl.innerHTML = PLACEHOLDER
  progressBar.style.width = '0%'
  latencyEl.textContent = '—'
  statUpdated.textContent = '0'
  setStatus('就绪')
  updateStats()
}

playButton.addEventListener('click', play)
onceButton.addEventListener('click', once)
resetButton.addEventListener('click', resetDemo)

sourceEl.addEventListener('input', () => {
  if (playing) return
  clearTimeout(inputTimer)
  inputTimer = setTimeout(() => {
    parseFull(sourceEl.value)
    chunkCount = 0
    render()
    progressBar.style.width = '100%'
    setStatus('parseMarkdown()')
  }, 90)
})

policySelect.addEventListener('change', () => {
  stopIfPlaying()
  engine = createEngine()
  parseFull(sourceEl.value)
  chunkCount = 0
  render()
  progressBar.style.width = '100%'
  setStatus(`策略：${policySelect.value}`)
})

document.addEventListener('click', async (event) => {
  const button = event.target.closest('.md-copy')
  if (!button) return
  const code = button.closest('.md-code-block')?.querySelector('code')?.textContent ?? ''
  try {
    await navigator.clipboard.writeText(code)
    button.textContent = '已复制'
  } catch {
    button.textContent = '复制失败'
  }
  setTimeout(() => {
    button.textContent = '复制'
  }, 1200)
})

parseFull(sourceEl.value)
render()
setStatus('parseMarkdown()')
