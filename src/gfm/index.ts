import type { InlineExtension, ParserExtension } from '../parser/extension'
import { autolink, nextAutolinkCandidate } from './autolink'
import { strikethrough } from './strikethrough'
import { tableBlock } from './table'
import { taskList } from './task-list'

const gfmInline: InlineExtension = {
  fastAppendSafe: true,
  reuseOpeners: '~',
  nextCandidate(source, index) {
    return nextAutolinkCandidate(source, index, true)
  },
  match(source, index, context, closed) {
    return (
      strikethrough.match(source, index, context, closed) ??
      autolink.match(source, index, context, closed)
    )
  },
}

/**
 * 创建 GFM 核心扩展：表格、任务列表、删除线与裸 URL/邮箱自动链接。
 *
 * 基础入口默认不含 GFM；启用方式：
 * `createMarkdownEngine({ extensions: [gfm()] })`。
 */
export function gfm(): ParserExtension {
  return { block: tableBlock, inline: gfmInline, taskList }
}
