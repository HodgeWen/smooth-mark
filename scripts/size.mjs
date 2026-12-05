import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const baseBudget = 12 * 1024
const fullBudget = 18 * 1024

/** 可选语法实现独有的字符串标记；基础产物中出现即说明未被摇掉。 */
const optionalMarkers = {
  gfm: 'www.',
  html: '<![CDATA[',
  container: ':::',
}
const optionalChunks = /^(?:gfm|math|html|container)-.*\.js$/

function listJavaScript(dir) {
  const files = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) files.push(...listJavaScript(path))
    else if (name.endsWith('.js')) files.push(path)
  }
  return files
}

/** 解析产物中的相对静态导入，返回去重后的完整依赖图。 */
function collectGraph(entry) {
  const seen = new Set()
  const pending = [resolve(entry)]
  while (pending.length > 0) {
    const file = pending.pop()
    if (seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/["'](\.{1,2}\/[^"']+\.js)["']/g)) {
      pending.push(resolve(dirname(file), match[1]))
    }
  }
  return [...seen].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
}

function gzipBytes(file) {
  return gzipSync(readFileSync(file), { level: 9 }).byteLength
}

function product(entry) {
  const files = collectGraph(entry)
  // 网络按文件独立 gzip 传输，产物体积按各依赖文件之和统计。
  const size = files.reduce((total, file) => total + gzipBytes(file), 0)
  const content = files.map((file) => readFileSync(file, 'utf8')).join('\n')
  const bundledSize = gzipSync(content, { level: 9 }).byteLength
  return { entry, files, size, bundledSize, content }
}

function format(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`
}

function report(label, result) {
  console.log(
    `${label}: ${format(result.size)} gzip（${result.files.length} 个文件，合并后 ${format(result.bundledSize)}）`,
  )
  for (const file of result.files) {
    console.log(`  ${format(gzipBytes(file)).padStart(9)}  ${relative(root, file)}`)
  }
}

const jsFiles = listJavaScript(dist)
if (jsFiles.length === 0) {
  console.error('dist 中没有 JS 产物，请先运行 vp pack')
  process.exit(1)
}

const base = product(join(dist, 'index.js'))
const full = product(join(dist, 'full.js'))

report('基础语法', base)
report('全功能', full)

const leaked = Object.entries(optionalMarkers).filter(([, marker]) => base.content.includes(marker))
if (leaked.length > 0) {
  console.error(`基础产物包含可选语法标记：${leaked.map(([name]) => name).join('、')}`)
  process.exit(1)
}
const leakedChunks = base.files.filter((file) => optionalChunks.test(relative(dist, file)))
if (leakedChunks.length > 0) {
  console.error(
    `基础产物包含可选语法块：${leakedChunks.map((file) => relative(root, file)).join('、')}`,
  )
  process.exit(1)
}
const missing = Object.entries(optionalMarkers).filter(
  ([, marker]) => !full.content.includes(marker),
)
if (missing.length > 0) {
  console.error(`全功能产物缺少可选语法标记：${missing.map(([name]) => name).join('、')}`)
  process.exit(1)
}
const missingChunks = ['gfm', 'math', 'html', 'container'].filter(
  (name) => !full.files.some((file) => relative(dist, file).startsWith(`${name}-`)),
)
if (missingChunks.length > 0) {
  console.error(`全功能产物缺少可选语法块：${missingChunks.join('、')}`)
  process.exit(1)
}
if (base.size >= full.size) {
  console.error('基础语法产物未小于全功能产物')
  process.exit(1)
}
if (base.size > baseBudget) {
  console.error(`基础语法 ESM 产物 ${format(base.size)} gzip 超过预算 ${format(baseBudget)}`)
  process.exit(1)
}
if (full.size > fullBudget) {
  console.error(`全功能 ESM 产物 ${format(full.size)} gzip 超过预算 ${format(fullBudget)}`)
  process.exit(1)
}
console.log(`产物满足预算：基础 ${format(baseBudget)}、全功能 ${format(fullBudget)} gzip`)
