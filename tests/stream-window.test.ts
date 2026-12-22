import { describe, expect, it } from 'vite-plus/test'
import {
  container,
  createMarkdownEngine,
  gfm,
  parseMarkdown,
  type MarkdownNode,
} from '../src/index'
import { parseBlocks } from '../src/parser'
import { createStream, createStreamStats, type StreamStats } from '../src/stream'

const extensions = [gfm(), container()]

/** 四种长结构的写入单元：单元内各行拼成一片写入（末行无换行），再补换行收尾。 */
const shapes = [
  {
    name: '列表',
    open: [] as string[],
    close: [] as string[],
    unit: (index: number) => [`- item ${index} with text`],
  },
  {
    name: '引用块',
    open: [] as string[],
    close: [] as string[],
    unit: (index: number) => [`> quoted line ${index}`, '>'],
  },
  {
    name: '自定义容器',
    open: ['::: thinking'],
    close: [':::'],
    unit: (index: number) => [`thought paragraph ${index}a`, '', `thought paragraph ${index}b`],
  },
  {
    name: '表格',
    open: ['| head a | head b |', '| :--- | ---: |'],
    close: [] as string[],
    unit: (index: number) => [`| cell a ${index} | cell b ${index} |`],
  },
]

/** 按单元两片写入流式构建；返回引擎与完整源码。 */
function streamShape(
  shape: (typeof shapes)[number],
  units: number,
): { engine: ReturnType<typeof createStream>; stats: StreamStats; source: string } {
  const stats = createStreamStats()
  const engine = createStream({ extensions, stats })
  const units1: string[][] = [shape.open]
  for (let index = 0; index < units; index++) units1.push(shape.unit(index))
  if (shape.close.length > 0) units1.push(shape.close)
  let source = ''
  for (const lines of units1) {
    const text = lines.join('\n')
    if (text === '') continue
    engine.write(text)
    engine.write('\n')
    source += text + '\n'
  }
  return { engine, stats, source }
}

describe('续解析窗口复杂度', () => {
  it('四种长结构的解析节点数随规模线性增长', () => {
    // 实测约 10–22 节点/单元且不随 N 变化（列表 16.9、引用块 10.0、容器 12.0、表格 22.0）；
    // 二次方实现（无续解析）在 N=240 时会到数万节点，远超该界。
    const perUnitBound = 40
    for (const shape of shapes) {
      const small = streamShape(shape, 60).stats
      const large = streamShape(shape, 240).stats
      expect(large.parsedNodeCount).toBeLessThanOrEqual(240 * perUnitBound)
      expect(large.parsedNodeCount / 240).toBeLessThan((small.parsedNodeCount / 60) * 1.6)
      expect(small.reparseCount).toBeGreaterThan(60)
    }
  })

  it('流式长结构终态与 parseMarkdown 一致', () => {
    for (const shape of shapes) {
      const { engine, source } = streamShape(shape, 40)
      engine.end()
      const reference = parseMarkdown(source, { extensions })
      expect(normalize(engine.nodes)).toEqual(normalize(reference))
    }
  })
})

describe('链接定义守卫', () => {
  it('活跃列表内的定义被登记后禁用提示，引用仍然解析正确', () => {
    const lines = ['- [ref]: /url']
    for (let index = 2; index <= 12; index++) lines.push(`- uses [ref] in item ${index}`)
    const source = lines.join('\n')
    const engine = createMarkdownEngine({ extensions })
    for (const line of lines) {
      engine.write(line)
      engine.write('\n')
    }
    engine.end()
    const reference = parseMarkdown(source, { extensions })
    expect(normalize(engine.nodes)).toEqual(normalize(reference))
    // [ref] 确实解析成了链接
    const link = JSON.stringify(normalize(engine.nodes))
    expect(link).toContain('"link"')
  })

  it('活跃容器内的定义被登记后禁用提示，引用仍然解析正确', () => {
    const lines = ['::: thinking', '[ref]: /url']
    for (let index = 1; index <= 10; index++) {
      lines.push(`para ${index} uses [ref] here`, '')
    }
    lines.push(':::')
    const source = lines.join('\n')
    const engine = createMarkdownEngine({ extensions })
    for (const line of lines) {
      engine.write(line)
      engine.write('\n')
    }
    engine.end()
    const reference = parseMarkdown(source, { extensions })
    expect(normalize(engine.nodes)).toEqual(normalize(reference))
    expect(JSON.stringify(normalize(engine.nodes))).toContain('"link"')
  })
})

describe('末行未结束时块闭合并接上新块', () => {
  const cases = [
    {
      name: '列表',
      chunks: ['- a\n', '- b\n', '- c', ' d\n', '\n', '# head\n'],
    },
    {
      name: '表格',
      chunks: ['| a | b |\n', '| --- | --- |\n', '| x |', ' y |\n', '\n', 'after\n'],
    },
    {
      name: '容器',
      chunks: ['::: thinking\n', 'body', ' text\n', '::', ':', '\n', 'after\n'],
    },
  ]
  for (const { name, chunks } of cases) {
    it(`${name}在末行未结束时闭合并接上新块，中间态符合不变量`, () => {
      const engine = createMarkdownEngine({ extensions })
      let input = ''
      for (const chunk of chunks) {
        engine.write(chunk)
        input += chunk
        const expected = parseBlocks(input, { closed: false, extensions }).nodes
        expect(normalize(engine.nodes, true)).toEqual(normalize(expected, true))
      }
      engine.end()
      const reference = parseMarkdown(input, { extensions })
      expect(normalize(engine.nodes)).toEqual(normalize(reference))
    })
  }
})

/** 去掉 id / version，保留类型、层级、字段、文本；`dropClosed` 时连 closed 一起去掉。 */
function normalize(nodes: readonly MarkdownNode[], dropClosed = false): unknown[] {
  return nodes.map((node) => {
    const record: Record<string, unknown> = {}
    for (const key of Object.keys(node).sort()) {
      if (key === 'id' || key === 'version' || (dropClosed && key === 'closed')) continue
      if (key === 'children') {
        record.children = normalize(
          (node as MarkdownNode & { children: MarkdownNode[] }).children,
          dropClosed,
        )
        continue
      }
      record[key] = (node as unknown as Record<string, unknown>)[key]
    }
    return record
  })
}
