/** 零分配事件流 token 枚举。 */
export const StreamToken = {
  Document: 1,
  Paragraph: 2,
  Heading1: 3,
  Heading2: 4,
  Heading3: 5,
  Heading4: 6,
  Heading5: 7,
  Heading6: 8,
  Blockquote: 9,
  ListUnordered: 10,
  ListOrdered: 11,
  ListItem: 12,
  Checkbox: 13,
  CodeBlock: 14,
  CodeFence: 15,
  CodeInline: 16,
  Emphasis: 17,
  Strong: 18,
  Strikethrough: 19,
  Link: 20,
  Autolink: 21,
  Image: 22,
  LineBreak: 23,
  ThematicBreak: 24,
  Table: 25,
  TableRow: 26,
  TableHeaderCell: 27,
  TableCell: 28,
  MathBlock: 29,
  MathInline: 30,
  HtmlBlock: 31,
  HtmlInline: 32,
  Container: 33,
} as const

/** 零分配事件流属性枚举。 */
export const StreamAttr = {
  Href: 1,
  Src: 2,
  Lang: 3,
  Checked: 4,
  Start: 5,
  Align: 6,
  Name: 7,
} as const

export type StreamTokenType = (typeof StreamToken)[keyof typeof StreamToken]
export type StreamAttrType = (typeof StreamAttr)[keyof typeof StreamAttr]

/** 事件流下游回调接口；`attr` 始终作用于当前栈顶已打开的 token。 */
export interface MarkdownStreamHandler {
  open(token: StreamTokenType): void
  close(token: StreamTokenType): void
  text(value: string): void
  attr?(attr: StreamAttrType, value: string): void
  /**
   * 顶层块边界通知（仅在栈深 sp 在 1↔2 之间切换时触发）：
   * - open：新顶层块开始，offset 为该块在输入流中的字符起始偏移
   * - close：当前顶层块闭合，offset 为闭合时的输入流字符结束偏移
   * 未提供此回调时内核零分支开销。
   */
  block?(phase: 'open' | 'close', token: StreamTokenType, offset: number): void
}

/** 单遍乐观 push 事件流实例。 */
export interface MarkdownStream {
  /** 增量写入文本分片，同步向 handler 推送事件。 */
  write(chunk: string): void
  /** 刷新残余缓冲、闭合全部已打开 token 并自动重置内部状态，之后可直接复用开始新文档。 */
  end(): void
  /** 立即丢弃未闭合状态并重置内部缓冲，不触发未闭合 token 的 `close` 回调。 */
  reset(): void
}
