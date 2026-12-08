import type { TaskListExtension } from '../parser'

const CHAR_TAB = 9
const CHAR_SPACE = 32
const CHAR_OPEN_BRACKET = 91
const CHAR_CLOSE_BRACKET = 93
const CHAR_LOWER_X = 120
const CHAR_UPPER_X = 88

/**
 * 识别 GFM 任务列表标记 `[ ]` / `[x]`。
 *
 * 标记允许缩进，但必须位于列表项首行内容开头；标记后必须是空白或行尾。
 */
export const taskList: TaskListExtension = {
  triggers: '[',
  match(text) {
    let index = 0
    while (index < text.length && isSpaceOrTab(text.charCodeAt(index))) index++
    if (text.charCodeAt(index) !== CHAR_OPEN_BRACKET) return null
    const status = text.charCodeAt(index + 1)
    if (status !== CHAR_SPACE && status !== CHAR_LOWER_X && status !== CHAR_UPPER_X) return null
    if (text.charCodeAt(index + 2) !== CHAR_CLOSE_BRACKET) return null

    let contentStart = index + 3
    if (contentStart < text.length && !isSpaceOrTab(text.charCodeAt(contentStart))) return null
    while (contentStart < text.length && isSpaceOrTab(text.charCodeAt(contentStart))) contentStart++

    return { checked: status !== CHAR_SPACE, content: text.slice(contentStart) }
  },
}

function isSpaceOrTab(code: number): boolean {
  return code === CHAR_SPACE || code === CHAR_TAB
}
