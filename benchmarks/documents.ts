/** 基准文档：覆盖基础语法与全部可选扩展，按完整小节拼接。 */
export interface BenchmarkDocument {
  readonly label: string
  readonly text: string
  readonly bytes: number
  readonly sections: number
}

/** 生成确定性基准文本；内容为 ASCII，字符数即字节数。 */
export function createBenchmarkDocument(targetBytes: number): BenchmarkDocument {
  const parts: string[] = []
  let bytes = 0
  let sections = 0
  while (bytes < targetBytes) {
    const section = renderSection(sections + 1)
    parts.push(section)
    bytes += section.length
    sections++
  }
  return {
    label: `${Math.round(targetBytes / 1024)} KB`,
    text: parts.join(''),
    bytes,
    sections,
  }
}

function renderSection(id: number): string {
  return `## Section ${id}

Streaming **markdown** stays *responsive* while \`inline code\`, [a link](https://example.com/section/${id}), <https://example.com/auto/${id}>, and https://example.com/bare/${id} arrive in tiny chunks.

- bullet **${id}** with \`code\`
- second item with *emphasis* and ~~struck text~~
  - nested item with [link](https://example.com/nested/${id})
- [x] completed task
- [ ] pending task

> Quoted paragraph with **strong** text and \`code\`.
>
> Second quoted line with $E = mc^2$ and a [link](https://example.com/quote/${id}).

\`\`\`ts
export function section${id}(input: string): number {
  return input.length + ${id}
}
\`\`\`

| left | center | right |
| :--- | :----: | ----: |
| value ${id} | **bold** | \`code\` |
| alpha | beta | gamma |

$$
\\sum_{i=0}^{${id}} i = \\frac{${id}(${id}+1)}{2}
$$

::: thinking
Considering **section ${id}** with $O(1)$ updates.
- first thought
- second thought
:::

<div data-section="${id}">raw <span>html</span> block</div>

Trailing paragraph with entities &amp; &#169; and <kbd>inline html</kbd>.

`
}

/** 冻结测试用长块场景：闭合后追加内容不应重算已闭合前缀。 */
export interface FreezeScenario {
  readonly name: string
  readonly build: (units: number) => string
}

/** 长活跃块场景：单元不断追加进同一个未闭合块，用于暴露对活跃块长度的二次方开销。 */
export interface LongBlockScenario {
  readonly name: string
  /** 一个单元的展示名，如「行」「句」。 */
  readonly unit: string
  /** 基准规模；对比规模为其 2 倍，2N 规模文本约 100–200 KB。 */
  readonly units: number
  readonly build: (units: number) => string
}

export const longBlockScenarios: readonly LongBlockScenario[] = [
  {
    name: '长围栏代码块',
    unit: '行',
    units: 1000,
    build(units) {
      let body = '```ts\n'
      for (let index = 1; index <= units; index++) {
        body += `  const value${index} = transform(compute(${index}, ${index})) // step ${index}\n`
      }
      return `${body}\`\`\`\n\n`
    },
  },
  {
    name: '长平铺列表',
    unit: '项',
    units: 1000,
    build(units) {
      let body = ''
      for (let index = 1; index <= units; index++) {
        body += `- item **${index}** keeps \`code ${index}\` and [link](https://example.com/item/${index})\n`
      }
      return `${body}\n`
    },
  },
  {
    name: '长自定义容器',
    unit: '个段落',
    units: 500,
    build(units) {
      let body = '::: thinking\n'
      for (let index = 1; index <= units; index++) {
        body += `Paragraph **${index}** weighs \`topic ${index}\` and keeps the running summary **current** for review.\n\n`
      }
      return `${body}:::\n\n`
    },
  },
  {
    name: '长自然段落',
    unit: '句',
    units: 1000,
    build(units) {
      const sentences: string[] = []
      for (let index = 1; index <= units; index++) {
        sentences.push(`Sentence ${index} reads a chunk, updates state, and stores the value.`)
      }
      return `${sentences.join(' ')}\n\n`
    },
  },
]

export const freezeScenarios: readonly FreezeScenario[] = [
  {
    name: '长思考块',
    build(units) {
      let body = '::: thinking\n'
      for (let index = 1; index <= units; index++) {
        body += `thought ${index} with **bold** text and \`code\`.\n\n`
      }
      return `${body}:::\n\n# after thinking\n\n`
    },
  },
  {
    name: '长列表',
    build(units) {
      let body = ''
      for (let index = 1; index <= units; index++) {
        body += `- list item ${index} with *emphasis* and [link](https://example.com/${index})\n`
      }
      return `${body}\n# after list\n\n`
    },
  },
  {
    name: '长引用',
    build(units) {
      let body = ''
      for (let index = 1; index <= units; index++) {
        body += `> quote paragraph ${index} with **bold** and \`code\`.\n>\n`
      }
      return `${body}\n# after quote\n\n`
    },
  },
]
