import { container, createMarkdownRenderer, gfm, html, math, parseMarkdown } from '../src/index.ts'
import { escapeHtml, htmlRenderer } from './renderer.js'

const md = (...lines) => lines.join('\n')

const examples = [
  {
    kind: 'heading',
    title: '标题层级',
    note: 'ATX 标题保留级别；每级标题都有自己的渲染函数。',
    tone: 'core',
    source: md('# 一级标题', '', '## 二级标题', '', '### 三级标题', '', '#### 四级标题'),
  },
  {
    kind: 'blockquote',
    title: '引用',
    note: '引用可以嵌套，内部的段落、列表与代码块仍然走同一套渲染函数。',
    tone: 'core',
    source: md(
      '> 流式解析的关键不是“更快地重新解析”，而是“只解析还在变化的部分”。',
      '>',
      '> > 引用也可以嵌套。',
      '>',
      '> 已闭合的块会被冻结。',
    ),
  },
  {
    kind: 'paragraph · text · emphasis · strong · strikethrough · codeSpan',
    title: '行内语法',
    note: '文本、强调、加粗、删除线与行内代码共享同一棵行内节点树。',
    tone: 'inline',
    wide: true,
    source: md(
      '普通文本里混排 **加粗**、*斜体*、***加粗斜体***、~~删除线~~ 和 `inlineCode`。',
      '',
      '实体与转义：&amp; 与 &#169;，以及 \\*这不是斜体\\*。',
      '',
      '第一行末尾两个空格，产生硬换行：  ',
      '第二行从新行开始。',
    ),
  },
  {
    kind: 'link · image · autolink',
    title: '链接与图片',
    note: '链接、图片替代文本和 GFM 裸链接都由行内节点直接分发。',
    tone: 'inline',
    wide: true,
    source: md(
      '[带标题的链接](https://example.com "示例网站") 与 <https://example.com>，以及 GFM 自动链接 https://github.com/openai',
      '',
      '![流式管线示意](./assets/pipeline.svg)',
    ),
  },
  {
    kind: 'list · listItem',
    title: '有序、无序与嵌套列表',
    note: '紧列表会带上 tight 标记，嵌套层级保留在子节点中。',
    tone: 'core',
    source: md(
      '- 第一项',
      '- 第二项',
      '  - 嵌套项',
      '  - 另一个嵌套项',
      '- 第三项',
      '',
      '1. 安装',
      '2. 创建引擎',
      '3. 渲染',
    ),
  },
  {
    kind: 'list · listItem (loose)',
    title: '松散列表',
    note: '项目之间有空行时 tight=false，列表项里的多个块会完整保留。',
    tone: 'core',
    source: md(
      '- 第一段',
      '',
      '  第二段，属于同一个列表项。',
      '',
      '- 下一个列表项',
      '',
      '  另一个段落。',
    ),
  },
  {
    kind: 'listItem · taskList',
    title: '任务列表',
    note: 'checked 为 true / false / null，渲染层可以把它们画成复选框。',
    tone: 'gfm',
    source: md('- [x] 任意分片与全量一致', '- [x] 闭合节点冻结', '- [ ] 把渲染层交给业务'),
  },
  {
    kind: 'thematicBreak',
    title: '主题分隔线',
    note: '一个没有子节点、也不需要渲染上下文的简单块。',
    tone: 'core',
    source: md('分隔线之上', '', '---', '', '分隔线之下'),
  },
  {
    kind: 'codeBlock',
    title: '围栏代码块',
    note: 'info string 保留在节点上，演示渲染器用它显示语言标签并提供复制按钮。',
    tone: 'core',
    wide: true,
    source: md(
      '```ts',
      'const engine = createMarkdownEngine<string>({ renderer })',
      "engine.write('## 你好')",
      'engine.end()',
      '',
      "console.log(engine.render().join(''))",
      '```',
    ),
  },
  {
    kind: 'table · tableRow · tableCell',
    title: 'GFM 表格',
    note: '列对齐信息保存在 table.align 与每个 cell.align 上。',
    tone: 'gfm',
    wide: true,
    source: md(
      '| 节点 | 闭合状态 | 说明 |',
      '| :--- | :---: | ---: |',
      '| heading | closed | 稳定 id |',
      '| list | streaming | 右脊柱活跃 |',
      '| codeBlock | closed | version 不变 |',
    ),
  },
  {
    kind: 'mathInline · mathBlock',
    title: 'LaTeX 数学',
    note: '引擎只负责识别定界符与内容；公式排版交给 KaTeX / MathJax 或你自己的渲染函数。',
    tone: 'extension',
    wide: true,
    source: md(
      '行内公式 $E = mc^2$，以及质能方程：',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '块级公式支持多行：',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
      '$$',
    ),
  },
  {
    kind: 'htmlBlock · htmlInline',
    title: '原始 HTML 透传',
    note: '引擎不转义、不执行、不消毒；透传节点把原文交给上层决定。',
    tone: 'extension',
    wide: true,
    source: md(
      '<mark>行内标记</mark> 会原样透传。',
      '',
      '<details>',
      '<summary>块级 HTML</summary>',
      '',
      '引擎不消毒、不执行，安全策略由渲染层决定。',
      '',
      '</details>',
    ),
  },
  {
    kind: 'container',
    title: '自定义块级容器',
    note: '容器名称与 key=value 参数都会进入节点，嵌套内容继续按块解析。',
    tone: 'extension',
    wide: true,
    source: md(
      '::: thinking',
      '先确认边界：渲染层负责审美，引擎只负责结构。',
      '',
      '- 已经闭合的节点不会跳动',
      '- 活跃路径才需要重算',
      ':::',
      '',
      '::: note tone=info',
      '容器参数会以 `params` 形式传给渲染函数。',
      ':::',
    ),
  },
  {
    kind: 'mixed',
    title: '综合片段',
    note: '同一个文档里混合标题、引用、表格、任务列表与代码块。',
    tone: 'mixed',
    wide: true,
    source: md(
      '# 综合片段',
      '',
      '> 一个文档里混合块级与行内节点。',
      '',
      '| 输入 | 输出 |',
      '| --- | --- |',
      '| `write` | 流式增量 |',
      '| `parseMarkdown` | 一次全量 |',
      '',
      '- [x] GFM',
      '- [x] Math',
      '- [x] HTML',
      '',
      '```js',
      "parseMarkdown('## 更新')",
      '```',
    ),
  },
]

const gallery = document.getElementById('gallery')
const extensions = [gfm(), math(), html(), container()]
const renderer = createMarkdownRenderer({ renderer: htmlRenderer })

function renderSource(source) {
  return renderer.render(parseMarkdown(source, { extensions })).join('')
}

gallery.innerHTML = examples
  .map(
    (example, index) => `
      <article class="node-card${example.wide ? ' node-card--wide' : ''}">
        <header class="node-card-head">
          <span class="node-kind node-kind--${example.tone}">${escapeHtml(example.kind)}</span>
          <span class="node-index">${String(index + 1).padStart(2, '0')}</span>
        </header>
        <h2>${escapeHtml(example.title)}</h2>
        <p class="node-note">${escapeHtml(example.note)}</p>
        <div class="node-render markdown-body">${renderSource(example.source)}</div>
        <details class="node-source">
          <summary>查看 Markdown</summary>
          <pre><code>${escapeHtml(example.source)}</code></pre>
        </details>
      </article>
    `,
  )
  .join('')

document.getElementById('node-count').textContent = `${examples.length} 组真实节点`

document.addEventListener('click', async (event) => {
  const button = event.target.closest('.md-copy')
  if (!button) return
  const code = button.closest('.md-code-block')?.querySelector('code')?.textContent ?? ''
  try {
    await navigator.clipboard.writeText(code)
    button.textContent = '已复制'
  } catch {
    button.textContent = '复制失败'
  }
  setTimeout(() => {
    button.textContent = '复制'
  }, 1200)
})
