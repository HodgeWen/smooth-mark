import type { Attr, Renderer, Token } from 'streaming-markdown'
import {
  StreamAttr,
  StreamToken,
  type BlockNode,
  type InlineNode,
  type MarkdownStreamHandler,
  type StreamAttrType,
  type StreamTokenType,
} from '../src/index'

/** 高速原生 HTML 转义：无特殊字符时直接返回原字符串，避开正则开销。 */
export function escapeHtml(value: string): string {
  const length = value.length
  let out = ''
  let last = 0
  for (let i = 0; i < length; i++) {
    const code = value.charCodeAt(i)
    let entity = ''
    if (code === 38) entity = '&amp;'
    else if (code === 60) entity = '&lt;'
    else if (code === 62) entity = '&gt;'
    else if (code === 34) entity = '&quot;'
    else if (code === 39) entity = '&#39;'
    else continue
    if (last < i) out += value.slice(last, i)
    out += entity
    last = i + 1
  }
  if (last === 0) return value
  return last < length ? out + value.slice(last) : out
}

function renderInlines(nodes: readonly InlineNode[]): string {
  let out = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!
    switch (node.type) {
      case 'text':
        out += escapeHtml(node.value)
        break
      case 'strong':
        out += `<strong>${renderInlines(node.children)}</strong>`
        break
      case 'emphasis':
        out += `<em>${renderInlines(node.children)}</em>`
        break
      case 'strikethrough':
        out += `<del>${renderInlines(node.children)}</del>`
        break
      case 'codeSpan':
        out += `<code>${escapeHtml(node.value)}</code>`
        break
      case 'link':
        out +=
          node.title !== null
            ? `<a href="${escapeHtml(node.destination)}" title="${escapeHtml(node.title)}">${renderInlines(node.children)}</a>`
            : `<a href="${escapeHtml(node.destination)}">${renderInlines(node.children)}</a>`
        break
      case 'image':
        out +=
          node.title !== null
            ? `<img src="${escapeHtml(node.destination)}" alt="${escapeHtml(extractText(node.children))}" title="${escapeHtml(node.title)}"/>`
            : `<img src="${escapeHtml(node.destination)}" alt="${escapeHtml(extractText(node.children))}"/>`
        break
      case 'autolink':
        out += `<a href="${escapeHtml(node.destination)}">${escapeHtml(node.value)}</a>`
        break
      case 'break':
        out += '<br/>'
        break
      case 'mathInline':
        out += `<equation-inline>${escapeHtml(node.value)}</equation-inline>`
        break
      case 'htmlInline':
        out += node.value
        break
    }
  }
  return out
}

function extractText(nodes: readonly InlineNode[]): string {
  let out = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!
    if (node.type === 'text' || node.type === 'codeSpan' || node.type === 'mathInline') {
      out += node.value
    } else if (node.type === 'autolink') {
      out += node.value
    } else if (node.type === 'htmlInline') {
      out += node.value
    } else if (node.type === 'break') {
      out += '\n'
    } else {
      out += extractText(node.children)
    }
  }
  return out
}

/** 紧凑递归序列化全量 BlockNode AST 为 HTML 字符串。 */
export function renderBlocksToHtml(nodes: readonly BlockNode[]): string {
  let out = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!
    switch (node.type) {
      case 'heading':
        out += `<h${node.level}>${renderInlines(node.children)}</h${node.level}>`
        break
      case 'paragraph':
        out += `<p>${renderInlines(node.children)}</p>`
        break
      case 'list': {
        const tag = node.ordered ? 'ol' : 'ul'
        let items = ''
        for (let j = 0; j < node.children.length; j++) {
          const item = node.children[j]!
          items +=
            item.checked === null
              ? `<li>${renderBlocksToHtml(item.children)}</li>`
              : `<li><input type="checkbox" disabled${item.checked ? ' checked' : ''}/>${renderBlocksToHtml(item.children)}</li>`
        }
        out +=
          node.ordered && node.start !== 1
            ? `<ol start="${node.start}">${items}</ol>`
            : `<${tag}>${items}</${tag}>`
        break
      }
      case 'blockquote':
        out += `<blockquote>${renderBlocksToHtml(node.children)}</blockquote>`
        break
      case 'codeBlock': {
        if (node.fenced && node.info) {
          const space = node.info.indexOf(' ')
          const lang = space === -1 ? node.info : node.info.slice(0, space)
          out += `<pre><code class="language-${escapeHtml(lang)}">${escapeHtml(node.value)}</code></pre>`
        } else {
          out += `<pre><code>${escapeHtml(node.value)}</code></pre>`
        }
        break
      }
      case 'table': {
        out += '<table>'
        const rows = node.children
        for (let r = 0; r < rows.length; r++) {
          const row = rows[r]!
          const cellTag = row.header ? 'th' : 'td'
          out += '<tr>'
          const cells = row.children
          for (let c = 0; c < cells.length; c++) {
            const cell = cells[c]!
            out +=
              cell.align !== null
                ? `<${cellTag} style="text-align:${cell.align}">${renderInlines(cell.children)}</${cellTag}>`
                : `<${cellTag}>${renderInlines(cell.children)}</${cellTag}>`
          }
          out += '</tr>'
        }
        out += '</table>'
        break
      }
      case 'mathBlock':
        out += `<equation-block>${escapeHtml(node.value)}</equation-block>`
        break
      case 'htmlBlock':
        out += node.value
        break
      case 'container':
        out += `<div class="container" data-name="${escapeHtml(node.name)}">${renderBlocksToHtml(node.children)}</div>`
        break
      case 'thematicBreak':
        out += '<hr/>'
        break
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// 静态开闭标签表：smooth-mark 事件流（1..33）与 streaming-markdown（1..31）
// ---------------------------------------------------------------------------

const SMOOTH_OPEN: readonly string[] = [
  '',
  '', // 1 Document
  '<p>', // 2 Paragraph
  '<h1>', // 3 Heading1
  '<h2>', // 4 Heading2
  '<h3>', // 5 Heading3
  '<h4>', // 6 Heading4
  '<h5>', // 7 Heading5
  '<h6>', // 8 Heading6
  '<blockquote>', // 9 Blockquote
  '<ul>', // 10 ListUnordered
  '<ol', // 11 ListOrdered (attr slot)
  '<li>', // 12 ListItem
  '<input type="checkbox" disabled', // 13 Checkbox (attr slot)
  '<pre><code>', // 14 CodeBlock
  '<pre><code', // 15 CodeFence (attr slot)
  '<code>', // 16 CodeInline
  '<em>', // 17 Emphasis
  '<strong>', // 18 Strong
  '<del>', // 19 Strikethrough
  '<a', // 20 Link (attr slot)
  '<a', // 21 Autolink (attr slot)
  '<img', // 22 Image (attr slot)
  '<br/>', // 23 LineBreak
  '<hr/>', // 24 ThematicBreak
  '<table>', // 25 Table
  '<tr>', // 26 TableRow
  '<th', // 27 TableHeaderCell (attr slot)
  '<td', // 28 TableCell (attr slot)
  '<equation-block>', // 29 MathBlock
  '<equation-inline>', // 30 MathInline
  '', // 31 HtmlBlock
  '', // 32 HtmlInline
  '<div class="container"', // 33 Container (attr slot)
]

const SMOOTH_HEAD_END: readonly string[] = [
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '>', // 11 ListOrdered
  '',
  '/>', // 13 Checkbox
  '',
  '>', // 15 CodeFence
  '',
  '',
  '',
  '',
  '>', // 20 Link
  '>', // 21 Autolink
  ' alt="', // 22 Image
  '',
  '',
  '',
  '',
  '>', // 27 TableHeaderCell
  '>', // 28 TableCell
  '',
  '',
  '',
  '',
  '>', // 33 Container
]

const SMOOTH_CLOSE: readonly string[] = [
  '',
  '', // 1 Document
  '</p>', // 2 Paragraph
  '</h1>', // 3 Heading1
  '</h2>', // 4 Heading2
  '</h3>', // 5 Heading3
  '</h4>', // 6 Heading4
  '</h5>', // 7 Heading5
  '</h6>', // 8 Heading6
  '</blockquote>', // 9 Blockquote
  '</ul>', // 10 ListUnordered
  '</ol>', // 11 ListOrdered
  '</li>', // 12 ListItem
  '', // 13 Checkbox
  '</code></pre>', // 14 CodeBlock
  '</code></pre>', // 15 CodeFence
  '</code>', // 16 CodeInline
  '</em>', // 17 Emphasis
  '</strong>', // 18 Strong
  '</del>', // 19 Strikethrough
  '</a>', // 20 Link
  '</a>', // 21 Autolink
  '"/>', // 22 Image
  '', // 23 LineBreak
  '', // 24 ThematicBreak
  '</table>', // 25 Table
  '</tr>', // 26 TableRow
  '</th>', // 27 TableHeaderCell
  '</td>', // 28 TableCell
  '</equation-block>', // 29 MathBlock
  '</equation-inline>', // 30 MathInline
  '', // 31 HtmlBlock
  '', // 32 HtmlInline
  '</div>', // 33 Container
]

/** smooth-mark HTML 字符串事件流处理器：复用数组缓冲与 O(1) 属性槽位回填。 */
export interface SmoothHtmlHandler extends MarkdownStreamHandler {
  getHtml(): string
  reset(): void
}

/** 创建零分配、面向基准对比的 smooth-mark HTML 事件流处理器。 */
export function createSmoothHtmlHandler(): SmoothHtmlHandler {
  const parts: string[] = []
  let stack = new Uint8Array(64)
  let slots = new Int32Array(64)
  let len = 0
  let sp = 0
  let rawDepth = 0

  return {
    open(token: StreamTokenType): void {
      if (sp === stack.length) {
        const nextStack = new Uint8Array(sp * 2)
        nextStack.set(stack)
        stack = nextStack
        const nextSlots = new Int32Array(sp * 2)
        nextSlots.set(slots)
        slots = nextSlots
      }
      stack[sp] = token
      const headEnd = SMOOTH_HEAD_END[token]!
      if (headEnd !== '') {
        slots[sp] = len
        parts[len++] = SMOOTH_OPEN[token]!
        parts[len++] = headEnd
      } else {
        slots[sp] = -1
        const openTag = SMOOTH_OPEN[token]!
        if (openTag !== '') parts[len++] = openTag
        else if (token === StreamToken.HtmlBlock || token === StreamToken.HtmlInline) rawDepth++
      }
      sp++
    },
    close(token: StreamTokenType): void {
      sp--
      const closeTag = SMOOTH_CLOSE[token]!
      if (closeTag !== '') parts[len++] = closeTag
      else if (token === StreamToken.HtmlBlock || token === StreamToken.HtmlInline) rawDepth--
    },
    text(value: string): void {
      parts[len++] = rawDepth > 0 ? value : escapeHtml(value)
    },
    attr(attr: StreamAttrType, value: string): void {
      if (sp === 0) return
      const slot = slots[sp - 1]!
      if (slot < 0) return
      switch (attr) {
        case StreamAttr.Href:
          parts[slot] += ` href="${escapeHtml(value)}"`
          break
        case StreamAttr.Src:
          parts[slot] += ` src="${escapeHtml(value)}"`
          break
        case StreamAttr.Lang:
          parts[slot] += ` class="language-${escapeHtml(value)}"`
          break
        case StreamAttr.Checked:
          if (value !== 'false') parts[slot] += ' checked'
          break
        case StreamAttr.Start:
          parts[slot] += ` start="${escapeHtml(value)}"`
          break
        case StreamAttr.Align:
          parts[slot] += ` style="text-align:${escapeHtml(value)}"`
          break
        case StreamAttr.Name:
          parts[slot] += ` data-name="${escapeHtml(value)}"`
          break
      }
    },
    getHtml(): string {
      if (len === 0) return ''
      if (len < parts.length) parts.length = len
      return parts.join('')
    },
    reset(): void {
      parts.length = 0
      len = 0
      sp = 0
      rawDepth = 0
    },
  }
}

// 与 streaming-markdown/smd.d.ts 常量保持严格一致，保持零运行时外部依赖。
const SMD_HREF = 1
const SMD_SRC = 2
const SMD_LANG = 4
const SMD_CHECKED = 8
const SMD_START = 16

const SMD_OPEN: readonly string[] = [
  '',
  '', // 1 DOCUMENT
  '<p>', // 2 PARAGRAPH
  '<h1>', // 3 HEADING_1
  '<h2>', // 4 HEADING_2
  '<h3>', // 5 HEADING_3
  '<h4>', // 6 HEADING_4
  '<h5>', // 7 HEADING_5
  '<h6>', // 8 HEADING_6
  '<pre><code>', // 9 CODE_BLOCK
  '<pre><code', // 10 CODE_FENCE (attr slot)
  '<code>', // 11 CODE_INLINE
  '<em>', // 12 ITALIC_AST
  '<em>', // 13 ITALIC_UND
  '<strong>', // 14 STRONG_AST
  '<strong>', // 15 STRONG_UND
  '<del>', // 16 STRIKE
  '<a', // 17 LINK (attr slot)
  '<a', // 18 RAW_URL (attr slot)
  '<img', // 19 IMAGE (attr slot)
  '<blockquote>', // 20 BLOCKQUOTE
  '<br/>', // 21 LINE_BREAK
  '<hr/>', // 22 RULE
  '<ul>', // 23 LIST_UNORDERED
  '<ol', // 24 LIST_ORDERED (attr slot)
  '<li>', // 25 LIST_ITEM
  '<input type="checkbox" disabled', // 26 CHECKBOX (attr slot)
  '<table>', // 27 TABLE
  '<tr>', // 28 TABLE_ROW
  '<td>', // 29 TABLE_CELL
  '<equation-block>', // 30 EQUATION_BLOCK
  '<equation-inline>', // 31 EQUATION_INLINE
]

const SMD_HEAD_END: readonly string[] = [
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '>', // 10 CODE_FENCE
  '',
  '',
  '',
  '',
  '',
  '',
  '>', // 17 LINK
  '>', // 18 RAW_URL
  ' alt="', // 19 IMAGE
  '',
  '',
  '',
  '',
  '>', // 24 LIST_ORDERED
  '',
  '/>', // 26 CHECKBOX
  '',
  '',
  '',
  '',
  '',
]

const SMD_CLOSE: readonly string[] = [
  '',
  '', // 1 DOCUMENT
  '</p>', // 2 PARAGRAPH
  '</h1>', // 3 HEADING_1
  '</h2>', // 4 HEADING_2
  '</h3>', // 5 HEADING_3
  '</h4>', // 6 HEADING_4
  '</h5>', // 7 HEADING_5
  '</h6>', // 8 HEADING_6
  '</code></pre>', // 9 CODE_BLOCK
  '</code></pre>', // 10 CODE_FENCE
  '</code>', // 11 CODE_INLINE
  '</em>', // 12 ITALIC_AST
  '</em>', // 13 ITALIC_UND
  '</strong>', // 14 STRONG_AST
  '</strong>', // 15 STRONG_UND
  '</del>', // 16 STRIKE
  '</a>', // 17 LINK
  '</a>', // 18 RAW_URL
  '"/>', // 19 IMAGE
  '</blockquote>', // 20 BLOCKQUOTE
  '', // 21 LINE_BREAK
  '', // 22 RULE
  '</ul>', // 23 LIST_UNORDERED
  '</ol>', // 24 LIST_ORDERED
  '</li>', // 25 LIST_ITEM
  '', // 26 CHECKBOX
  '</table>', // 27 TABLE
  '</tr>', // 28 TABLE_ROW
  '</td>', // 29 TABLE_CELL
  '</equation-block>', // 30 EQUATION_BLOCK
  '</equation-inline>', // 31 EQUATION_INLINE
]

interface SmdHtmlData {
  parts: string[]
  stack: Uint8Array
  slots: Int32Array
  len: number
  sp: number
}

/** streaming-markdown HTML 字符串渲染器：与 createSmoothHtmlHandler 使用完全同构的逃逸、缓冲与标签表。 */
export interface SmdHtmlRenderer extends Renderer<SmdHtmlData> {
  getHtml(): string
  reset(): void
}

function smdAddToken(data: SmdHtmlData, token: Token): void {
  const sp = data.sp
  if (sp === data.stack.length) {
    const nextStack = new Uint8Array(sp * 2)
    nextStack.set(data.stack)
    data.stack = nextStack
    const nextSlots = new Int32Array(sp * 2)
    nextSlots.set(data.slots)
    data.slots = nextSlots
  }
  data.stack[sp] = token
  const headEnd = SMD_HEAD_END[token]!
  if (headEnd !== '') {
    data.slots[sp] = data.len
    data.parts[data.len++] = SMD_OPEN[token]!
    data.parts[data.len++] = headEnd
  } else {
    data.slots[sp] = -1
    const openTag = SMD_OPEN[token]!
    if (openTag !== '') data.parts[data.len++] = openTag
  }
  data.sp = sp + 1
}

function smdEndToken(data: SmdHtmlData): void {
  if (data.sp === 0) return
  const sp = --data.sp
  const token = data.stack[sp]!
  const closeTag = SMD_CLOSE[token]!
  if (closeTag !== '') data.parts[data.len++] = closeTag
}

function smdAddText(data: SmdHtmlData, text: string): void {
  data.parts[data.len++] = escapeHtml(text)
}

function smdSetAttr(data: SmdHtmlData, attr: Attr, value: string): void {
  if (data.sp === 0) return
  const slot = data.slots[data.sp - 1]!
  if (slot < 0) return
  switch (attr) {
    case SMD_HREF:
      data.parts[slot] += ` href="${escapeHtml(value)}"`
      break
    case SMD_SRC:
      data.parts[slot] += ` src="${escapeHtml(value)}"`
      break
    case SMD_LANG:
      data.parts[slot] += ` class="language-${escapeHtml(value)}"`
      break
    case SMD_CHECKED:
      if (value !== 'false') data.parts[slot] += ' checked'
      break
    case SMD_START:
      data.parts[slot] += ` start="${escapeHtml(value)}"`
      break
  }
}

/** 创建与 createSmoothHtmlHandler 绝对同口径的 streaming-markdown HTML 渲染器。 */
export function createSmdHtmlRenderer(): SmdHtmlRenderer {
  const data: SmdHtmlData = {
    parts: [],
    stack: new Uint8Array(64),
    slots: new Int32Array(64),
    len: 0,
    sp: 0,
  }
  return {
    data,
    add_token: smdAddToken,
    end_token: smdEndToken,
    add_text: smdAddText,
    set_attr: smdSetAttr,
    getHtml(): string {
      if (data.len === 0) return ''
      if (data.len < data.parts.length) data.parts.length = data.len
      return data.parts.join('')
    },
    reset(): void {
      data.parts.length = 0
      data.len = 0
      data.sp = 0
    },
  }
}

// ---------------------------------------------------------------------------
// 浏览器原生 DOM 直出处理器：对齐 smd.default_renderer(root)
// ---------------------------------------------------------------------------

/** 最小 DOM 节点契约（兼容 tsconfig 无 DOM lib 的情况，浏览器原生 HTMLElement 自动满足）。 */
export interface DomElement {
  appendChild<T>(node: T): T
  setAttribute(name: string, value: string): void
  type?: string
  disabled?: boolean
  className?: string
}

interface DomText {
  appendData(data: string): void
}

interface DomDocument {
  createElement(tagName: string): DomElement
  createTextNode(data: string): DomText
}

declare const document: DomDocument

const SMOOTH_DOM_TAGS: readonly string[] = [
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
  'code', // 14 CodeBlock (wrapped in pre)
  'code', // 15 CodeFence (wrapped in pre)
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

/** smooth-mark 原生 DOM 事件流处理器，支持 reset(nextRoot) 复跑。 */
export interface SmoothDomHandler extends MarkdownStreamHandler {
  reset(nextRoot?: DomElement): void
}

/** 创建使用 document.createElement + 元素栈 + Text.appendData 直出 DOM 的处理器。 */
export function createSmoothDomHandler(root: DomElement): SmoothDomHandler {
  const nodes: DomElement[] = [root]
  let index = 0
  let lastText: DomText | null = null

  return {
    open(token: StreamTokenType): void {
      lastText = null
      if (token === StreamToken.Document) {
        const current = nodes[index]!
        nodes[++index] = current
        return
      }
      let parent = nodes[index]!
      if (token === StreamToken.CodeBlock || token === StreamToken.CodeFence) {
        parent = parent.appendChild(document.createElement('pre'))
      }
      const element = document.createElement(SMOOTH_DOM_TAGS[token]!)
      if (token === StreamToken.Checkbox) {
        element.type = 'checkbox'
        element.disabled = true
      } else if (token === StreamToken.Container) {
        element.className = 'container'
      }
      nodes[++index] = parent.appendChild(element)
    },
    close(_token: StreamTokenType): void {
      lastText = null
      if (index > 0) index--
    },
    text(value: string): void {
      if (lastText !== null) {
        lastText.appendData(value)
        return
      }
      const node = document.createTextNode(value)
      nodes[index]!.appendChild(node)
      lastText = node
    },
    attr(attr: StreamAttrType, value: string): void {
      const element = nodes[index]!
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
    },
    reset(nextRoot?: DomElement): void {
      if (nextRoot !== undefined) nodes[0] = nextRoot
      nodes.length = 1
      index = 0
      lastText = null
    },
  }
}
