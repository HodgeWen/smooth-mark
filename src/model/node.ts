/** 所有块级与行内节点的公共字段。 */
export interface NodeBase {
  /** 稳定标识，节点存续期间不变。 */
  id: number
  /** 单调递增的修订版本，闭合后不再变化。 */
  version: number
  /** 是否已闭合冻结。 */
  closed: boolean
}

/** 原始文本行内节点；软换行保留为文本中的 `\n`。 */
export interface TextNode extends NodeBase {
  type: 'text'
  value: string
}

/** 强调（斜体）行内节点。 */
export interface EmphasisNode extends NodeBase {
  type: 'emphasis'
  children: InlineNode[]
}

/** 加粗行内节点。 */
export interface StrongNode extends NodeBase {
  type: 'strong'
  children: InlineNode[]
}

/** 删除线行内节点（GFM `~~text~~`）。 */
export interface StrikethroughNode extends NodeBase {
  type: 'strikethrough'
  children: InlineNode[]
}

/** 行内代码节点，value 为按 CommonMark 规则处理后、未做实体或转义解码的原文。 */
export interface CodeSpanNode extends NodeBase {
  type: 'codeSpan'
  value: string
}

/** 硬换行节点；软换行保留为文本中的 `\n`。 */
export interface BreakNode extends NodeBase {
  type: 'break'
}

/** 行内链接；`children` 为链接文本的行内结构。 */
export interface LinkNode extends NodeBase {
  type: 'link'
  destination: string
  title: string | null
  children: InlineNode[]
}

/** 行内图片；`children` 为 alt 文本的行内结构。 */
export interface ImageNode extends NodeBase {
  type: 'image'
  destination: string
  title: string | null
  children: InlineNode[]
}

/** CommonMark 自动链接；`value` 为 `<...>` 内的展示文本。 */
export interface AutolinkNode extends NodeBase {
  type: 'autolink'
  /** URI 自动链接为目标本身，邮箱自动链接为 `mailto:` 前缀形式。 */
  destination: string
  value: string
}

/** 段落块，子节点为行内节点。 */
export interface ParagraphNode extends NodeBase {
  type: 'paragraph'
  children: InlineNode[]
}

/** 标题级别。 */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

/** ATX / Setext 标题块，子节点为行内节点。 */
export interface HeadingNode extends NodeBase {
  type: 'heading'
  level: HeadingLevel
  children: InlineNode[]
}

/** 围栏或缩进代码块，内容原样保留。 */
export interface CodeBlockNode extends NodeBase {
  type: 'codeBlock'
  value: string
  /** 围栏代码块的 info string，缩进代码块为空字符串。 */
  info: string
  /** 是否由围栏语法产生。 */
  fenced: boolean
}

/** 主题分隔线。 */
export interface ThematicBreakNode extends NodeBase {
  type: 'thematicBreak'
}

/** 原始 HTML 块；`value` 为未消毒的块源码原文。 */
export interface HtmlBlockNode extends NodeBase {
  type: 'htmlBlock'
  value: string
}

/** 行内原始 HTML；`value` 为未消毒的标签/注释源码原文。 */
export interface HtmlInlineNode extends NodeBase {
  type: 'htmlInline'
  value: string
}

/** 块级 LaTeX 数学；`value` 为 `$$` 定界符之间的源码原文。 */
export interface MathBlockNode extends NodeBase {
  type: 'mathBlock'
  value: string
}

/** 行内 LaTeX 数学；`value` 为 `$` 定界符之间的源码原文。 */
export interface MathInlineNode extends NodeBase {
  type: 'mathInline'
  value: string
}

/** 表格列对齐方式；null 表示默认对齐。 */
export type TableAlignment = 'left' | 'center' | 'right'

/** GFM 表格块，行节点按表头与正文顺序排列。 */
export interface TableNode extends NodeBase {
  type: 'table'
  /** 按列顺序声明的对齐方式。 */
  align: (TableAlignment | null)[]
  children: TableRowNode[]
}

/** 表格行；表头行固定为第一行且 `header=true`。 */
export interface TableRowNode extends NodeBase {
  type: 'tableRow'
  header: boolean
  children: TableCellNode[]
}

/** 表格单元格，子节点为行内节点。 */
export interface TableCellNode extends NodeBase {
  type: 'tableCell'
  align: TableAlignment | null
  children: InlineNode[]
}

/** 引用块，子节点为任意块。 */
export interface BlockquoteNode extends NodeBase {
  type: 'blockquote'
  children: BlockNode[]
}

/** 自定义块级容器，子节点为任意块。 */
export interface ContainerNode extends NodeBase {
  type: 'container'
  /** 经规则校验后的容器名称。 */
  name: string
  /** 容器标题（自由文本）；无标题时为 null。 */
  title: string | null
  /** 名称之后提取的键值参数。 */
  params: Record<string, string>
  children: BlockNode[]
}

/** 列表项，子节点为任意块。 */
export interface ListItemNode extends NodeBase {
  type: 'listItem'
  /** 任务列表状态；普通列表项为 null。 */
  checked: boolean | null
  children: BlockNode[]
}

/** 有序或无序列表。 */
export interface ListNode extends NodeBase {
  type: 'list'
  /** 是否为有序列表。 */
  ordered: boolean
  /** 有序列表的起始编号；无序列表固定为 1。 */
  start: number
  /** 列表是否紧凑：项目与项目内直接子块之间均无空行。 */
  tight: boolean
  children: ListItemNode[]
}

export type BlockNode =
  | ParagraphNode
  | HeadingNode
  | CodeBlockNode
  | ThematicBreakNode
  | HtmlBlockNode
  | MathBlockNode
  | BlockquoteNode
  | ContainerNode
  | ListNode
  | ListItemNode
  | TableNode
export type InlineNode =
  | TextNode
  | EmphasisNode
  | StrongNode
  | StrikethroughNode
  | CodeSpanNode
  | BreakNode
  | LinkNode
  | ImageNode
  | AutolinkNode
  | HtmlInlineNode
  | MathInlineNode
export type MarkdownNode = BlockNode | TableRowNode | TableCellNode | InlineNode
export type MarkdownNodeType = MarkdownNode['type']
