import type { ParserExtension } from '../parser/extension'
import { mathBlock } from './block'
import { mathInline } from './inline'

/**
 * 创建 LaTeX 数学扩展：行内 `$...$` / `$$...$$` 与块级 `$$...$$`。
 *
 * 基础入口默认不含数学；启用方式：
 * `createMarkdownEngine({ extensions: [math()] })`。
 */
export function math(): ParserExtension {
  return { block: mathBlock, inline: mathInline }
}

export { mathBlock } from './block'
export { mathInline } from './inline'
