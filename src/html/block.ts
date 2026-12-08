import type { HtmlBlockNode } from '../model'
import type { BlockExtension } from '../parser/extension'
import { findLineBreak, isBlankLine, lineContentEnd, nextLineStart } from '../parser/line'

const CHAR_TAB = 9
const CHAR_LF = 10
const CHAR_CR = 13
const CHAR_SPACE = 32
const CHAR_BANG = 33
const CHAR_SLASH = 47
const CHAR_LT = 60
const CHAR_GT = 62

/** CommonMark 块级标签名，命中后按原始 HTML 块处理直至空行。 */
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'base',
  'basefont',
  'blockquote',
  'body',
  'caption',
  'center',
  'col',
  'colgroup',
  'dd',
  'details',
  'dialog',
  'dir',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'frame',
  'frameset',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'head',
  'header',
  'hr',
  'html',
  'iframe',
  'legend',
  'li',
  'link',
  'main',
  'menu',
  'menuitem',
  'nav',
  'noframes',
  'ol',
  'optgroup',
  'option',
  'p',
  'param',
  'search',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'title',
  'tr',
  'track',
  'ul',
])

interface HtmlBlockOpening {
  /** CommonMark HTML 块类型 1-6。 */
  kind: 1 | 2 | 3 | 4 | 5 | 6
  /** 类型 1-5 的行内结束条件；类型 6 为空字符串。 */
  end: string
}

/**
 * CommonMark 原始 HTML 块：script/pre/style/textarea、注释、处理指令、
 * 声明、CDATA 与块级标签。
 *
 * 类型 1-5 在结束条件出现行末尾闭合，类型 6 在空行处闭合；
 * `value` 为块源码原文，不做任何解析、解码或消毒。
 */
export const htmlBlock: BlockExtension = {
  triggers: '<',
  canStart(state, start, lineEnd) {
    return matchHtmlBlockOpening(state.source, start, lineEnd) !== null
  },
  parse(state, start, lineEnd, nextStart) {
    const source = state.source
    const opening = matchHtmlBlockOpening(source, start, lineEnd)
    if (opening === null) return nextStart

    const node: HtmlBlockNode = {
      id: state.context.nextId++,
      version: 0,
      closed: false,
      type: 'htmlBlock',
      value: '',
    }

    let lineStart = start
    let blockEnd = lineEnd
    let closed = state.closed
    while (lineStart < source.length) {
      const lineBreak = findLineBreak(source, lineStart)
      const contentEnd = lineContentEnd(source, lineBreak, lineStart)
      const lineNext = nextLineStart(source, lineBreak)

      if (opening.kind === 6 && lineStart !== start && isBlankLine(source, lineStart, contentEnd)) {
        closed = state.closed || lineBreak < source.length
        break
      }

      blockEnd = lineBreak < source.length ? lineNext : contentEnd
      if (opening.kind !== 6 && lineContainsEnd(source, lineStart, contentEnd, opening)) {
        closed = state.closed || lineBreak < source.length
        lineStart = lineNext
        break
      }
      lineStart = lineNext
    }

    node.value = source.slice(start, blockEnd)
    node.closed = closed
    state.nodes.push(node)
    return lineStart
  },
}

function matchHtmlBlockOpening(
  source: string,
  start: number,
  lineEnd: number,
): HtmlBlockOpening | null {
  if (source.charCodeAt(start) !== CHAR_LT) return null
  if (matches(source, start, lineEnd, '<!--')) return { kind: 2, end: '-->' }
  if (matches(source, start, lineEnd, '<![CDATA[')) return { kind: 5, end: ']]>' }
  if (matches(source, start, lineEnd, '<?')) return { kind: 3, end: '?>' }
  if (
    start + 2 < lineEnd &&
    source.charCodeAt(start + 1) === CHAR_BANG &&
    isAsciiLetter(source.charCodeAt(start + 2))
  ) {
    return { kind: 4, end: '>' }
  }

  let nameStart = start + 1
  if (source.charCodeAt(nameStart) === CHAR_SLASH) nameStart++
  if (!isAsciiLetter(source.charCodeAt(nameStart))) return null
  let nameEnd = nameStart + 1
  while (nameEnd < lineEnd && isTagNameChar(source.charCodeAt(nameEnd))) nameEnd++
  const name = source.slice(nameStart, nameEnd).toLowerCase()
  const closing = nameStart > start + 1

  if (!closing && isRawTag(name) && isRawTagBoundary(source, nameEnd, lineEnd)) {
    return { kind: 1, end: `</${name}>` }
  }
  if (BLOCK_TAGS.has(name) && isBlockTagBoundary(source, nameEnd, lineEnd)) {
    return { kind: 6, end: '' }
  }
  return null
}

function isRawTag(name: string): boolean {
  return name === 'script' || name === 'pre' || name === 'style' || name === 'textarea'
}

/** 类型 1 起始标签后必须是空白、`>` 或行尾。 */
function isRawTagBoundary(source: string, index: number, lineEnd: number): boolean {
  if (index >= lineEnd) return true
  const code = source.charCodeAt(index)
  return code === CHAR_GT || isTagSpace(code)
}

/** 类型 6 起始标签后必须是空白、`>`、`/>` 或行尾。 */
function isBlockTagBoundary(source: string, index: number, lineEnd: number): boolean {
  if (index >= lineEnd) return true
  const code = source.charCodeAt(index)
  if (code === CHAR_GT || isTagSpace(code)) return true
  return code === CHAR_SLASH && source.charCodeAt(index + 1) === CHAR_GT
}

function lineContainsEnd(
  source: string,
  start: number,
  end: number,
  opening: HtmlBlockOpening,
): boolean {
  if (opening.kind === 1) return findIgnoreCase(source, start, end, opening.end) >= 0
  const index = source.indexOf(opening.end, start)
  return index >= 0 && index < end
}

/** 在源码区间内按 ASCII 大小写不敏感查找小写 needle。 */
function findIgnoreCase(source: string, start: number, end: number, needle: string): number {
  const limit = end - needle.length
  for (let index = start; index <= limit; index++) {
    let offset = 0
    while (offset < needle.length) {
      let code = source.charCodeAt(index + offset)
      if (code >= 65 && code <= 90) code += 32
      if (code !== needle.charCodeAt(offset)) break
      offset++
    }
    if (offset === needle.length) return index
  }
  return -1
}

function matches(source: string, start: number, lineEnd: number, value: string): boolean {
  if (start + value.length > lineEnd) return false
  for (let index = 0; index < value.length; index++) {
    if (source.charCodeAt(start + index) !== value.charCodeAt(index)) return false
  }
  return true
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45
}

function isTagSpace(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB || code === CHAR_LF || code === CHAR_CR
}
