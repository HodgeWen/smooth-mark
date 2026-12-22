import type { ParserExtension } from '../model'
import type { InternalParserExtension } from '../parser/extension'
import { createMathBlock } from './block'
import { createMathInline } from './inline'

/** LaTeX 数学扩展配置。 */
export interface MathOptions {
  /** 是否同时支持 `\(...\)`（行内）与 `\[...\]`（块级）定界符；默认 true。 */
  brackets?: boolean
}

/**
 * 创建 LaTeX 数学扩展：行内 `$...$` / `$$...$$` / `\(...\)` 与块级 `$$...$$` / `\[...\]`。
 *
 * 基础入口默认不含数学；启用方式：
 * `createMarkdownEngine({ extensions: [math()] })`。
 */
export function math(options: MathOptions = {}): ParserExtension {
  const brackets = options.brackets ?? true
  const extension: InternalParserExtension = {
    block: createMathBlock(brackets),
    inline: createMathInline(brackets),
  }
  return extension as unknown as ParserExtension
}
