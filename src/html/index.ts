import type { ParserExtension } from '../parser/extension'
import { htmlBlock } from './block'
import { htmlInline } from './inline'

/**
 * 创建原始 HTML 扩展：CommonMark HTML 块与行内标签/注释透传。
 *
 * 基础入口默认不含 HTML；启用方式：
 * `createMarkdownEngine({ extensions: [html()] })`。
 */
export function html(): ParserExtension {
  return { block: htmlBlock, inline: htmlInline }
}

export { htmlBlock } from './block'
export { htmlInline } from './inline'
