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
