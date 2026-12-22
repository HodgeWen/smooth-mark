import type { ParserExtension } from '../model'
import type { InlineExtension, InternalParserExtension } from '../parser/extension'
import { autolink, checkAutolinkCandidate, checkEmailCandidateAhead } from './autolink'
import { strikethrough } from './strikethrough'
import { tableBlock } from './table'
import { taskList } from './task-list'

const gfmInline: InlineExtension = {
  fastAppendSafe: true,
  reuseOpeners: '~',
  candidateTriggers: '~hwHW@',
  checkCandidate(source, position, index) {
    return checkAutolinkCandidate(source, position, index, true)
  },
  aheadTriggers: '_!&*`',
  checkAhead: checkEmailCandidateAhead,
  // 邮箱本地部分可由字母数字与 `.`、`-`、`_`、`+` 起始，删除线由 `~` 起始
  matchTriggers: '0123456789AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQqRrSsTtUuVvWwXxYyZz._-+~',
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
  const extension: InternalParserExtension = { block: tableBlock, inline: gfmInline, taskList }
  return extension as unknown as ParserExtension
}
