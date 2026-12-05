/** 所有块级与行内节点的公共字段。 */
export interface NodeBase {
  /** 稳定标识，节点存续期间不变。 */
  id: number
  /** 单调递增的修订版本，闭合后不再变化。 */
  version: number
  /** 是否已闭合冻结。 */
  closed: boolean
}

/** 原始文本行内节点。 */
export interface TextNode extends NodeBase {
  type: 'text'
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

export type BlockNode = ParagraphNode | HeadingNode | CodeBlockNode | ThematicBreakNode
export type InlineNode = TextNode
export type MarkdownNode = BlockNode | InlineNode
export type MarkdownNodeType = MarkdownNode['type']
