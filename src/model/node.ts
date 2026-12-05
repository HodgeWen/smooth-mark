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

export type BlockNode = ParagraphNode
export type InlineNode = TextNode
export type MarkdownNode = BlockNode | InlineNode
export type MarkdownNodeType = MarkdownNode['type']
