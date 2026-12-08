/**
 * Demo 渲染函数：把引擎节点树转成 HTML 字符串。
 *
 * 引擎本身不内置任何渲染实现；这套 Renderer<string> 只存在于 demo 中，
 * 用来展示消费端可以怎样接管渲染。所有 `md-*` 类名都只服务于演示样式。
 */

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char])
const escapeAttr = escapeHtml

function plainText(nodes) {
  const pieces = []
  for (const node of nodes) {
    if (typeof node.value === 'string') pieces.push(node.value)
    if (node.children) pieces.push(plainText(node.children))
  }
  return pieces.join('')
}

/** 把节点身份带到 DOM 上，方便在开发者工具里对照解析树。 */
const nodeAttrs = (node) =>
  `data-node="${node.type}" data-node-id="${node.id}" data-closed="${node.closed}"`

const copyButton = '<button class="md-copy" type="button" title="复制代码">复制</button>'

export const htmlRenderer = {
  text: (node) => [escapeHtml(node.value).replace(/\n/g, ' ')],

  paragraph: (node, context) => {
    const content = context.render(node.children).join('')
    // 独立图片段落直接输出 figure，避免块级元素嵌在 <p> 里被浏览器纠正。
    if (node.children.length === 1 && node.children[0].type === 'image') return [content]
    return [`<p class="md-p" ${nodeAttrs(node)}>${content}</p>`]
  },

  heading: (node, context) => [
    `<h${node.level} class="md-h md-h${node.level}" ${nodeAttrs(node)}>${context.render(node.children).join('')}</h${node.level}>`,
  ],

  emphasis: (node, context) => [
    `<em class="md-em" ${nodeAttrs(node)}>${context.render(node.children).join('')}</em>`,
  ],

  strong: (node, context) => [
    `<strong class="md-strong" ${nodeAttrs(node)}>${context.render(node.children).join('')}</strong>`,
  ],

  strikethrough: (node, context) => [
    `<del class="md-del" ${nodeAttrs(node)}>${context.render(node.children).join('')}</del>`,
  ],

  codeSpan: (node) => [
    `<code class="md-code-inline" ${nodeAttrs(node)}>${escapeHtml(node.value)}</code>`,
  ],

  break: (node) => [`<br class="md-break" ${nodeAttrs(node)}>`],

  link: (node, context) => {
    const title = node.title ? ` title="${escapeAttr(node.title)}"` : ''
    return [
      `<a class="md-link" href="${escapeAttr(node.destination)}"${title} ${nodeAttrs(node)} target="_blank" rel="noreferrer">${context.render(node.children).join('')}</a>`,
    ]
  },

  image: (node) => {
    const alt = plainText(node.children)
    const title = node.title ? ` title="${escapeAttr(node.title)}"` : ''
    const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : ''
    return [
      `<figure class="md-image" ${nodeAttrs(node)}><img src="${escapeAttr(node.destination)}" alt="${escapeAttr(alt)}"${title} loading="lazy">${caption}</figure>`,
    ]
  },

  autolink: (node) => [
    `<a class="md-link md-autolink" href="${escapeAttr(node.destination)}" ${nodeAttrs(node)} target="_blank" rel="noreferrer">${escapeHtml(node.value)}</a>`,
  ],

  blockquote: (node, context) => [
    `<blockquote class="md-quote" ${nodeAttrs(node)}>${context.render(node.children).join('')}</blockquote>`,
  ],

  container: (node, context) => {
    const params = Object.entries(node.params)
      .map(([key, value]) => `<em>${escapeHtml(key)}=${escapeHtml(value)}</em>`)
      .join('')
    return [
      `<section class="md-container md-container--${escapeAttr(node.name)}" ${nodeAttrs(node)}>
        <header class="md-container-head">
          <span class="md-container-dot"></span>
          <span class="md-container-name">${escapeHtml(node.name)}</span>
          ${params}
        </header>
        <div class="md-container-body">${context.render(node.children).join('')}</div>
      </section>`,
    ]
  },

  list: (node, context) => {
    const tag = node.ordered ? 'ol' : 'ul'
    const start = node.ordered && node.start !== 1 ? ` start="${node.start}"` : ''
    const tight = node.tight ? ' md-list--tight' : ''
    return [
      `<${tag}${start} class="md-list md-list--${node.ordered ? 'ordered' : 'unordered'}${tight}" ${nodeAttrs(node)}>${context.render(node.children).join('')}</${tag}>`,
    ]
  },

  listItem: (node, context) => {
    const task = node.checked === null ? '' : ' md-li--task'
    const checkbox =
      node.checked === null
        ? ''
        : `<input class="md-check" type="checkbox" disabled${node.checked ? ' checked' : ''}>`
    return [
      `<li class="md-li${task}" ${nodeAttrs(node)}>${checkbox}${context.render(node.children).join('')}</li>`,
    ]
  },

  codeBlock: (node) => {
    const language = node.info.trim().split(/\s+/)[0]
    const label = language || (node.fenced ? 'text' : 'indented')
    return [
      `<figure class="md-code-block" ${nodeAttrs(node)}>
        <figcaption><span class="md-code-lang">${escapeHtml(label)}</span>${copyButton}</figcaption>
        <pre><code${language ? ` class="language-${escapeAttr(language)}"` : ''}>${escapeHtml(node.value)}</code></pre>
      </figure>`,
    ]
  },

  htmlBlock: (node) => [`<div class="md-html-block" ${nodeAttrs(node)}>${node.value}</div>`],

  htmlInline: (node) => [node.value],

  mathBlock: (node) => [
    `<figure class="md-math-block" ${nodeAttrs(node)}>
      <figcaption><span>LaTeX</span><i>block</i></figcaption>
      <div class="md-math-body">${escapeHtml(node.value)}</div>
    </figure>`,
  ],

  mathInline: (node) => [
    `<span class="md-math-inline" ${nodeAttrs(node)}>${escapeHtml(node.value)}</span>`,
  ],

  thematicBreak: (node) => [`<hr class="md-hr" ${nodeAttrs(node)}>`],

  table: (node, context) => [
    `<div class="md-table-wrap" ${nodeAttrs(node)}><table class="md-table">${context.render(node.children).join('')}</table></div>`,
  ],

  tableRow: (node, context) => [
    `<tr class="${node.header ? 'md-tr md-tr--header' : 'md-tr'}" ${nodeAttrs(node)}>${context.render(node.children).join('')}</tr>`,
  ],

  tableCell: (node, context) => [
    `<td class="md-td${node.align ? ` align-${node.align}` : ''}" ${nodeAttrs(node)}>${context.render(node.children).join('')}</td>`,
  ],
}
