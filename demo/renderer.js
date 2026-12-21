/**
 * Demo 轻量化渲染函数：把引擎节点树转成极简语义 HTML 字符串。
 *
 * 引擎本身不内置任何渲染实现；这套 Renderer<string> 只存在于 demo 中，
 * 去掉调试属性与冗余包装层，压低 HTML 体积与实时 DOM 节点数。
 */

/** 无正则快路径 HTML 转义：无特殊字符时直接返回原字符串。 */
export function escapeHtml(value) {
  const text = String(value)
  const length = text.length
  let out = ''
  let last = 0
  for (let i = 0; i < length; i++) {
    const code = text.charCodeAt(i)
    let entity = ''
    if (code === 38) entity = '&amp;'
    else if (code === 60) entity = '&lt;'
    else if (code === 62) entity = '&gt;'
    else if (code === 34) entity = '&quot;'
    else if (code === 39) entity = '&#39;'
    else continue
    if (last < i) out += text.slice(last, i)
    out += entity
    last = i + 1
  }
  if (last === 0) return text
  return last < length ? out + text.slice(last) : out
}

const escapeAttr = escapeHtml

function plainText(nodes) {
  let out = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (typeof node.value === 'string') out += node.value
    if (node.children) out += plainText(node.children)
  }
  return out
}

export function extractCodeLanguage(node) {
  const trimmed = node.info.trim()
  if (trimmed === '') return { language: '', label: node.fenced ? 'text' : 'indented' }
  const space = trimmed.search(/\s/)
  const language = space === -1 ? trimmed : trimmed.slice(0, space)
  return { language, label: language }
}

export function formatContainerLabel(node) {
  let label = node.title ? `${node.name} · ${node.title}` : node.name
  const entries = Object.entries(node.params)
  if (entries.length > 0) {
    for (let i = 0; i < entries.length; i++) {
      label += ` ${entries[i][0]}=${entries[i][1]}`
    }
  }
  return label
}

function renderCell(cell, header, context) {
  const tag = header ? 'th' : 'td'
  const align =
    cell.align === 'center' || cell.align === 'right' ? ` class="align-${cell.align}"` : ''
  return `<${tag}${align}>${context.render(cell.children).join('')}</${tag}>`
}

export const htmlRenderer = {
  text: (node) => {
    const value = node.value
    return [value.indexOf('\n') === -1 ? escapeHtml(value) : escapeHtml(value).replace(/\n/g, ' ')]
  },

  paragraph: (node, context) => {
    const content = context.render(node.children).join('')
    // 独立图片段落直接输出 figure，避免块级元素嵌在 <p> 里被浏览器纠正。
    if (node.children.length === 1 && node.children[0].type === 'image') return [content]
    return [`<p>${content}</p>`]
  },

  heading: (node, context) => [
    `<h${node.level}>${context.render(node.children).join('')}</h${node.level}>`,
  ],

  emphasis: (node, context) => [`<em>${context.render(node.children).join('')}</em>`],

  strong: (node, context) => [`<strong>${context.render(node.children).join('')}</strong>`],

  strikethrough: (node, context) => [`<del>${context.render(node.children).join('')}</del>`],

  codeSpan: (node) => [`<code>${escapeHtml(node.value)}</code>`],

  break: () => ['<br>'],

  link: (node, context) => {
    const title = node.title ? ` title="${escapeAttr(node.title)}"` : ''
    return [
      `<a href="${escapeAttr(node.destination)}"${title} target="_blank" rel="noreferrer">${context.render(node.children).join('')}</a>`,
    ]
  },

  image: (node) => {
    const alt = plainText(node.children)
    const title = node.title ? ` title="${escapeAttr(node.title)}"` : ''
    const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : ''
    return [
      `<figure class="md-image"><img src="${escapeAttr(node.destination)}" alt="${escapeAttr(alt)}"${title} loading="lazy">${caption}</figure>`,
    ]
  },

  autolink: (node) => [
    `<a class="md-autolink" href="${escapeAttr(node.destination)}" target="_blank" rel="noreferrer">${escapeHtml(node.value)}</a>`,
  ],

  blockquote: (node, context) => [
    `<blockquote>${context.render(node.children).join('')}</blockquote>`,
  ],

  container: (node, context) => {
    const label = formatContainerLabel(node)
    return [
      `<div class="container container--${escapeAttr(node.name)}" data-name="${escapeAttr(label)}">${context.render(node.children).join('')}</div>`,
    ]
  },

  list: (node, context) => {
    const tag = node.ordered ? 'ol' : 'ul'
    const start = node.ordered && node.start !== 1 ? ` start="${node.start}"` : ''
    const tight = node.tight ? ' class="md-list--tight"' : ''
    return [`<${tag}${start}${tight}>${context.render(node.children).join('')}</${tag}>`]
  },

  listItem: (node, context) => {
    const checkbox =
      node.checked === null
        ? ''
        : `<input type="checkbox" disabled${node.checked ? ' checked' : ''}>`
    return [`<li>${checkbox}${context.render(node.children).join('')}</li>`]
  },

  codeBlock: (node) => {
    const { language, label } = extractCodeLanguage(node)
    const langAttr = label ? ` data-lang="${escapeAttr(label)}"` : ''
    const codeClass = language ? ` class="language-${escapeAttr(language)}"` : ''
    return [`<pre${langAttr}><code${codeClass}>${escapeHtml(node.value)}</code></pre>`]
  },

  htmlBlock: (node) => [node.value],

  htmlInline: (node) => [node.value],

  mathBlock: (node) => [`<equation-block>${escapeHtml(node.value)}</equation-block>`],

  mathInline: (node) => [`<equation-inline>${escapeHtml(node.value)}</equation-inline>`],

  thematicBreak: () => ['<hr>'],

  table: (node, context) => [`<table>${context.render(node.children).join('')}</table>`],

  tableRow: (node, context) => {
    let cells = ''
    for (let i = 0; i < node.children.length; i++) {
      cells += renderCell(node.children[i], node.header, context)
    }
    return [`<tr>${cells}</tr>`]
  },

  tableCell: (node, context) => [renderCell(node, false, context)],
}
