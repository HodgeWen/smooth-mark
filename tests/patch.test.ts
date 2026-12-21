import { describe, expect, it } from 'vite-plus/test'
import {
  container,
  createMarkdownEngine,
  gfm,
  html,
  math,
  type BlockNode,
  type MarkdownNode,
  type ParagraphNode,
  type StreamPatch,
  type TextNode,
} from '../src/index'

type RawNode = MarkdownNode & { children?: RawNode[] }

function cloneNode(node: RawNode): RawNode {
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(node)) {
    const value = (node as unknown as Record<string, unknown>)[key]
    if (key === 'children' && Array.isArray(value)) {
      copy.children = (value as RawNode[]).map((child) => cloneNode(child))
    } else if (key === 'align' && Array.isArray(value)) {
      copy.align = (value as unknown[]).slice()
    } else if (key === 'params' && value !== null && typeof value === 'object') {
      copy.params = { ...(value as Record<string, string>) }
    } else {
      copy[key] = value
    }
  }
  return copy as unknown as RawNode
}

function stripNode(node: RawNode): unknown {
  const record: Record<string, unknown> = {}
  for (const key of Object.keys(node).sort()) {
    if (key === 'version' || key === 'closed') continue
    const value = (node as unknown as Record<string, unknown>)[key]
    if (key === 'children' && Array.isArray(value)) {
      record.children = (value as RawNode[]).map((child) => stripNode(child))
    } else {
      record[key] = value
    }
  }
  return record
}

function findNodeById(node: RawNode, id: number): RawNode | undefined {
  if (node.id === id) return node
  const children = node.children
  if (!Array.isArray(children)) return undefined
  for (const child of children) {
    const found = findNodeById(child, id)
    if (found !== undefined) return found
  }
  return undefined
}

/** 依据补丁顺序回放顶层块与文本状态，验证可重建最新节点树。 */
class PatchReplay {
  blocks: RawNode[] = []

  apply(patches: readonly StreamPatch[]): void {
    for (const patch of patches) {
      switch (patch.op) {
        case 'appendText':
        case 'replaceText': {
          const block = this.blocks.find((node) => node.id === patch.blockId)
          expect(block, `missing block ${patch.blockId}`).toBeDefined()
          const target = findNodeById(block!, patch.nodeId)
          expect(target, `missing node ${patch.nodeId}`).toBeDefined()
          const holder = target as unknown as { value?: unknown }
          expect(typeof holder.value).toBe('string')
          const value = holder.value as string
          if (patch.op === 'appendText') {
            holder.value = value + patch.text
          } else {
            holder.value =
              value.slice(0, patch.offset) +
              patch.text +
              value.slice(patch.offset + patch.deleteCount)
          }
          break
        }
        case 'insertBlock': {
          expect(this.blocks[patch.index]).toBeUndefined()
          this.blocks.splice(patch.index, 0, cloneNode(patch.node as RawNode))
          break
        }
        case 'removeBlock': {
          expect(this.blocks[patch.index]?.id).toBe(patch.blockId)
          this.blocks.splice(patch.index, 1)
          break
        }
        case 'replaceBlock': {
          expect(this.blocks[patch.index]?.id).toBe(patch.oldBlockId)
          this.blocks.splice(patch.index, 1, cloneNode(patch.node as RawNode))
          break
        }
        case 'updateBlock': {
          const index = this.blocks.findIndex((node) => node.id === patch.blockId)
          expect(index, `missing update block ${patch.blockId}`).toBeGreaterThanOrEqual(0)
          expect(patch.node.id).toBe(patch.blockId)
          this.blocks.splice(index, 1, cloneNode(patch.node as RawNode))
          break
        }
        case 'closeBlock': {
          const block = this.blocks.find((node) => node.id === patch.blockId)
          expect(block, `missing close block ${patch.blockId}`).toBeDefined()
          block!.closed = true
          break
        }
      }
    }
  }

  snapshot(): unknown[] {
    return this.blocks.map((node) => stripNode(node))
  }
}

function drive(
  engine: ReturnType<typeof createMarkdownEngine<string>>,
  replay: PatchReplay,
  chunk: string,
): readonly StreamPatch[] {
  engine.write(chunk)
  const patches = engine.patches
  replay.apply(patches)
  expect(replay.snapshot()).toEqual(engine.nodes.map((node) => stripNode(node as RawNode)))
  return patches
}

function finish(
  engine: ReturnType<typeof createMarkdownEngine<string>>,
  replay: PatchReplay,
): readonly StreamPatch[] {
  engine.end()
  const patches = engine.patches
  replay.apply(patches)
  expect(replay.snapshot()).toEqual(engine.nodes.map((node) => stripNode(node as RawNode)))
  return patches
}

describe('StreamPatch 文本增量', () => {
  it('段落纯文本追加产出 appendText，尾随空白不产出', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, 'hello')
    const paragraph = engine.nodes[0] as ParagraphNode
    const text = paragraph.children[0] as TextNode

    const patches = drive(engine, replay, ' world')
    expect(patches).toEqual([
      { op: 'appendText', blockId: paragraph.id, nodeId: text.id, text: ' world' },
    ])

    expect(drive(engine, replay, ' ')).toEqual([])
    expect(drive(engine, replay, '!')).toEqual([
      { op: 'appendText', blockId: paragraph.id, nodeId: text.id, text: ' !' },
    ])
    finish(engine, replay)
  })

  it('新建 TextNode 时产出 updateBlock 而不是 appendText', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, '**a**')
    const paragraph = engine.nodes[0] as ParagraphNode

    const patches = drive(engine, replay, 'b')
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      op: 'updateBlock',
      blockId: paragraph.id,
      node: paragraph,
    })
    expect(patches[0]).not.toHaveProperty('dirtyChildIds')
    finish(engine, replay)
  })

  it('围栏代码块纯追加 appendText、占位换行前插入 replaceText', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, '```ts\n')
    const block = engine.nodes[0]!

    const appended = drive(engine, replay, 'const a')
    expect(appended).toEqual([
      { op: 'appendText', blockId: block.id, nodeId: block.id, text: 'const a\n' },
    ])

    const inserted = drive(engine, replay, ' = 1\n')
    expect(inserted).toEqual([
      {
        op: 'replaceText',
        blockId: block.id,
        nodeId: block.id,
        offset: 7,
        deleteCount: 0,
        text: ' = 1',
      },
    ])

    expect((drive(engine, replay, 'const b') as StreamPatch[])[0]).toMatchObject({
      op: 'appendText',
      blockId: block.id,
      nodeId: block.id,
      text: 'const b\n',
    })
    expect((drive(engine, replay, ' = 2\n') as StreamPatch[])[0]).toMatchObject({
      op: 'replaceText',
      blockId: block.id,
      nodeId: block.id,
      offset: 19,
      deleteCount: 0,
      text: ' = 2',
    })

    const closed = drive(engine, replay, '```\n')
    expect(closed).toContainEqual({ op: 'closeBlock', blockId: block.id })
    expect((engine.nodes[0] as { value: string }).value).toBe('const a = 1\nconst b = 2\n')
    finish(engine, replay)
  })

  it('缩进代码块行中追加在占位换行前插入 replaceText', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, '    code')
    const block = engine.nodes[0]!

    const patches = drive(engine, replay, 'more')
    expect(patches).toEqual([
      {
        op: 'replaceText',
        blockId: block.id,
        nodeId: block.id,
        offset: 4,
        deleteCount: 0,
        text: 'more',
      },
    ])
    expect((engine.nodes[0] as { value: string }).value).toBe('codemore\n')
    finish(engine, replay)
  })

  it('数学块与 HTML 块原样追加产出 appendText', () => {
    const mathEngine = createMarkdownEngine<string>({
      extensions: [math()],
      renderer: { text: (node) => node.value },
    })
    const mathReplay = new PatchReplay()
    drive(mathEngine, mathReplay, '$$\n')
    drive(mathEngine, mathReplay, 'a = b\n')
    const mathBlock = mathEngine.nodes[0]!
    const mathPatches = drive(mathEngine, mathReplay, 'c = d')
    expect(mathPatches).toEqual([
      { op: 'appendText', blockId: mathBlock.id, nodeId: mathBlock.id, text: '\nc = d' },
    ])

    const htmlEngine = createMarkdownEngine<string>({
      extensions: [html()],
      renderer: { text: (node) => node.value },
    })
    const htmlReplay = new PatchReplay()
    drive(htmlEngine, htmlReplay, '<div>abc')
    const htmlBlock = htmlEngine.nodes[0]!
    const htmlPatches = drive(htmlEngine, htmlReplay, 'def')
    expect(htmlPatches).toEqual([
      { op: 'appendText', blockId: htmlBlock.id, nodeId: htmlBlock.id, text: 'def' },
    ])
  })
})

describe('StreamPatch 结构增量', () => {
  it('表格单元格结构化重解析产出 updateBlock 与 dirtyChildIds', () => {
    const engine = createMarkdownEngine<string>({
      extensions: [gfm()],
      renderer: { text: (node) => node.value },
    })
    const replay = new PatchReplay()
    drive(engine, replay, '| a | b |\n| --- | --- |\n| x')
    const table = engine.nodes[0] as BlockNode & { children: BlockNode[] }
    const row = table.children[table.children.length - 1]!
    const patches = drive(engine, replay, ' **y**')
    expect(patches).toHaveLength(1)
    expect(patches[0]).toMatchObject({
      op: 'updateBlock',
      blockId: table.id,
      node: table,
      dirtyChildIds: [row.id],
    })
    finish(engine, replay)
  })

  it('parseTail 对账变化顶层块收集直接子项 id', () => {
    const engine = createMarkdownEngine<string>({
      extensions: [gfm()],
      renderer: { text: (node) => node.value },
    })
    const replay = new PatchReplay()
    drive(engine, replay, '| a | b |\n| --- | --- |\n| 1 | 2 |\n')
    const patches = drive(engine, replay, '| 3 | 4 |\n')
    const table = engine.nodes[0] as BlockNode & { children: BlockNode[] }
    const addedRow = table.children[table.children.length - 1]!
    const update = patches.find((patch) => patch.op === 'updateBlock')
    expect(update).toBeDefined()
    if (update?.op === 'updateBlock') {
      expect(update.node.type).toBe('table')
      expect(update.dirtyChildIds).toContain(addedRow.id)
    }
    finish(engine, replay)
  })

  it('顶层增删与类型突变产出 insertBlock / removeBlock / replaceBlock', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, 'a')
    drive(engine, replay, '\n\n')
    const inserted = drive(engine, replay, 'b')
    expect(inserted).toEqual([expect.objectContaining({ op: 'insertBlock', index: 1 })])

    const thematic = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const thematicReplay = new PatchReplay()
    drive(thematic, thematicReplay, '***')
    const oldId = thematic.nodes[0]!.id
    const replaced = drive(thematic, thematicReplay, 'x')
    expect(replaced).toEqual([
      expect.objectContaining({
        op: 'replaceBlock',
        index: 0,
        oldBlockId: oldId,
      }),
    ])
    expect(thematic.nodes[0]?.type).toBe('paragraph')
    finish(thematic, thematicReplay)

    const link = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const linkReplay = new PatchReplay()
    drive(link, linkReplay, '[a]:')
    const blockId = link.nodes[0]!.id
    const removed = drive(link, linkReplay, ' /url')
    expect(removed).toEqual([{ op: 'removeBlock', index: 0, blockId }])
    expect(link.nodes).toEqual([])
  })

  it('闭合仅产出 closeBlock，内容变化时先 updateBlock 再 closeBlock', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const replay = new PatchReplay()
    drive(engine, replay, 'hello')
    const blockId = engine.nodes[0]!.id

    const closed = finish(engine, replay)
    expect(closed).toEqual([{ op: 'closeBlock', blockId }])

    const closingContent = createMarkdownEngine<string>({
      extensions: [container()],
      renderer: { text: (node) => node.value },
    })
    const contentReplay = new PatchReplay()
    drive(closingContent, contentReplay, '::: note\nbody\n:::')
    const ops = finish(closingContent, contentReplay).map((patch) => patch.op)
    expect(ops.at(-1)).toBe('closeBlock')
    expect(ops).toContain('updateBlock')
  })

  it('trackPatches=false 时不收集指令且节点与渲染一致', () => {
    const track = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    const untracked = createMarkdownEngine<string>({
      trackPatches: false,
      renderer: { text: (node) => node.value },
    })
    const chunks = [
      '# 标题\n\n',
      '- item **a**\n',
      '```ts\nconst a = 1\n```\n',
      '$$\nx = y\n$$\n',
      'tail',
    ]
    const extensions = [gfm(), math(), html()]
    const trackedFull = createMarkdownEngine<string>({
      extensions,
      renderer: { text: (node) => node.value },
    })
    const untrackedFull = createMarkdownEngine<string>({
      extensions,
      trackPatches: false,
      renderer: { text: (node) => node.value },
    })
    for (const chunk of chunks) {
      track.write(chunk)
      untracked.write(chunk)
      trackedFull.write(chunk)
      untrackedFull.write(chunk)
      expect(untracked.patches).toEqual([])
      expect(untrackedFull.patches).toEqual([])
      expect(untracked.nodes.map((node) => stripNode(node as RawNode))).toEqual(
        track.nodes.map((node) => stripNode(node as RawNode)),
      )
    }
    track.end()
    untracked.end()
    trackedFull.end()
    untrackedFull.end()
    expect(untrackedFull.patches).toEqual([])
    expect(untrackedFull.render()).toEqual(trackedFull.render())
    expect(untracked.render()).toEqual(track.render())
  })

  it('空字符串 write 与 reset 都会清空 patches', () => {
    const engine = createMarkdownEngine<string>({ renderer: { text: (node) => node.value } })
    engine.write('hello')
    expect(engine.patches.length).toBeGreaterThan(0)

    engine.write('')
    expect(engine.patches).toEqual([])
    expect(engine.nodes).toHaveLength(1)

    engine.write('!')
    expect(engine.patches.length).toBeGreaterThan(0)
    engine.reset()
    expect(engine.patches).toEqual([])
    expect(engine.nodes).toEqual([])
  })

  it('混合文档逐片回放补丁可重建完整节点树', () => {
    const extensions = [gfm(), math(), html()]
    const sources = [
      '# Title\n\nParagraph with **bold** and `code`.\n\n- a\n- b\n  - c\n\n> quote\n>\n> more\n',
      '```ts\nconst a = 1\nconst b = 2\n```\n\n$$\nx = y\n$$\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n',
      '<div>\nraw <span>html</span>\n</div>\n\n---\n\nlast line\nsecond **line**\n\n[a]: /url\n\n[a]\n',
      '```\r\ncode\r\nmore\r\n```\r\n\r\n# title ###\r\n\r\ntext  \nnext\r\n',
      '::: thinking\nstep **one**\n\n- item\n- [x] done\n:::\n\n$$\n\\frac{1}{2}\n$$\n',
    ]
    for (const source of sources) {
      for (const size of [1, 3, 7]) {
        const engine = createMarkdownEngine<string>({
          extensions,
          renderer: { text: (node) => node.value },
        })
        const replay = new PatchReplay()
        for (let index = 0; index < source.length; index += size) {
          drive(engine, replay, source.slice(index, index + size))
        }
        finish(engine, replay)
      }
    }
  })
})
