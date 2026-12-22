import type { ParserExtension } from '../model'
import type { InlineExtension, InternalParserExtension } from '../parser/extension'
import { autolink, checkAutolinkCandidate, checkEmailCandidateAhead } from './autolink'
import { strikethrough } from './strikethrough'
import { tableBlock } from './table'
import { taskList } from './task-list'

/** GFM 扩展配置；未指定的子特性默认全部开启。 */
export interface GfmOptions {
  /** 启用 GFM 表格（默认 true）。 */
  table?: boolean
  /** 启用任务列表复选框（默认 true）。 */
  taskList?: boolean
  /** 启用删除线 `~~text~~`（默认 true）。 */
  strikethrough?: boolean
  /** 启用裸 URL / `www.` / 邮箱自动链接（默认 true）。 */
  autolink?: boolean
}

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
 * 创建 GFM 扩展：默认开启表格、任务列表、删除线与裸 URL/邮箱自动链接，
 * 可通过 `options` 按需关闭任意子特性。
 *
 * 启用方式：`createMarkdownEngine({ extensions: [gfm()] })`。
 */
export function gfm(options: GfmOptions = {}): ParserExtension {
  const enableTable = options.table ?? true
  const enableTaskList = options.taskList ?? true
  const enableStrikethrough = options.strikethrough ?? true
  const enableAutolink = options.autolink ?? true

  const extension: InternalParserExtension = {}
  if (enableTable) extension.block = tableBlock
  if (enableTaskList) extension.taskList = taskList
  if (enableStrikethrough && enableAutolink) {
    extension.inline = gfmInline
  } else if (enableStrikethrough) {
    extension.inline = strikethrough
  } else if (enableAutolink) {
    extension.inline = autolink
  }
  return extension as unknown as ParserExtension
}
