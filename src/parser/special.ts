/** 行内扫描必须逐字符处理的核心语法字符。 */
const INLINE_SPECIAL_CODES = [
  10, // LF
  33, // !
  38, // &
  42, // *
  60, // <
  91, // [
  92, // backslash
  95, // _
  96, // backtick
]

/** 合并核心语法、扩展触发与扩展候选字符，生成行内扫描查找表。 */
export function createInlineSpecials(triggers: Uint8Array, candidates: Uint8Array): Uint8Array {
  const table = new Uint8Array(128)
  for (const code of INLINE_SPECIAL_CODES) table[code] = 1
  for (let code = 0; code < 128; code++) {
    if (triggers[code] === 1 || candidates[code] === 1) table[code] = 1
  }
  return table
}
