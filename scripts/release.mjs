import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const BRANCH = 'main'
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:alpha|beta|rc|next)\.(0|[1-9]\d*))?$/

let mutated = false
let committed = false

function restoreWorkingTree() {
  spawnSync('git', ['restore', '--staged', '--worktree', '.'], { stdio: 'ignore' })
  spawnSync('git', ['clean', '-fd'], { stdio: 'ignore' })
}

function fail(message) {
  console.error(`✗ ${message}`)
  if (mutated && !committed) {
    restoreWorkingTree()
    console.error('已恢复工作区改动。')
  }
  process.exit(1)
}

function capture(command, args) {
  return spawnSync(command, args, { encoding: 'utf8' })
}

function step(label, command, args) {
  console.log(`▶ ${label}`)
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.status !== 0) fail(`${label}失败：${command} ${args.join(' ')}`)
}

function parseArgs() {
  const positional = []
  let dryRun = false
  for (const arg of process.argv.slice(2)) {
    if (arg === '--') continue
    if (arg === '--dry-run') {
      dryRun = true
    } else if (arg.startsWith('-')) {
      fail(`未知参数：${arg}`)
    } else {
      positional.push(arg)
    }
  }
  if (positional.length !== 1) fail('用法：bun run release -- <x.y.z> [--dry-run]')
  return { version: positional[0], dryRun }
}

function checkPreconditions(version) {
  const status = capture('git', ['status', '--porcelain'])
  if (status.status !== 0) fail('无法读取 git 状态')
  if (status.stdout.trim() !== '') fail(`工作区不干净：\n${status.stdout.trimEnd()}`)

  const branch = capture('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch.status !== 0 || branch.stdout.trim() !== BRANCH) {
    fail(`当前分支必须是 ${BRANCH}`)
  }

  const fetch = capture('git', ['fetch', 'origin', BRANCH])
  if (fetch.status !== 0) fail(`获取远端分支失败：${fetch.stderr.trim()}`)

  const head = capture('git', ['rev-parse', 'HEAD']).stdout.trim()
  const remoteHead = capture('git', ['rev-parse', `origin/${BRANCH}`]).stdout.trim()
  if (head !== remoteHead) {
    const ancestor = capture('git', ['merge-base', '--is-ancestor', remoteHead, head])
    if (ancestor.status !== 0) fail(`当前分支落后或分叉于 origin/${BRANCH}，请先同步远端`)
  }

  const pkgPath = join(process.cwd(), 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (pkg.private === true) fail('根包标记为 private，不能发布')
  if (typeof pkg.name !== 'string' || pkg.name.length === 0) fail('package.json 缺少 name')

  const origin = capture('git', ['remote', 'get-url', 'origin'])
  if (origin.status !== 0) fail('缺少 origin 远端')
  const normalized = origin.stdout
    .trim()
    .replace(/^git\+/, '')
    .replace(/\.git$/, '')
  const match = normalized.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/)
  if (match === null) fail(`origin 不是受支持的 GitHub HTTPS 地址：${origin.stdout.trim()}`)
  const expectedRepository = `git+https://github.com/${match[1]}/${match[2]}.git`
  if (pkg.repository?.url !== expectedRepository) {
    fail(
      `package.json repository.url 必须为 ${expectedRepository}（当前为 ${pkg.repository?.url ?? '未设置'}）`,
    )
  }

  const exists = capture('npm', ['view', pkg.name, 'name'])
  if (exists.status !== 0) {
    fail(`包 ${pkg.name} 尚未发布到 npmjs；首次发布请先完成新包首发并配置 trusted publisher`)
  }

  const changelogPath = join(process.cwd(), 'CHANGELOG.md')
  let changelog = ''
  try {
    changelog = readFileSync(changelogPath, 'utf8')
  } catch {
    fail('缺少 CHANGELOG.md')
  }
  const hasSection = changelog
    .split(/\r?\n/)
    .some(
      (line) =>
        line === `## ${version}` ||
        line.startsWith(`## ${version} `) ||
        line.startsWith(`## [${version}]`),
    )
  if (!hasSection) fail(`CHANGELOG.md 缺少 ${version} 一节，请先补全后再发版`)
  if (pkg.version === version) fail(`package.json 当前已是 ${version}，无需重复升版本`)

  const occupied = capture('npm', ['view', `${pkg.name}@${version}`, 'version'])
  if (occupied.status === 0 && occupied.stdout.trim() === version) {
    fail(`npm 上已存在 ${pkg.name}@${version}，请更换版本号`)
  }
  if (occupied.status !== 0 && !/E404/.test(occupied.stderr)) {
    fail(`查询 npm 版本占用失败：${occupied.stderr.trim()}`)
  }

  return { pkgPath, pkg }
}

function collectExportPaths(value, paths) {
  if (typeof value === 'string') {
    if (value.startsWith('./')) paths.push(value.slice(2))
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const item of Object.values(value)) collectExportPaths(item, paths)
}

function validateTarball(tarball, name, version) {
  const manifestResult = capture('tar', ['-xzOf', tarball, 'package/package.json'])
  if (manifestResult.status !== 0)
    fail(`无法读取 tarball manifest：${manifestResult.stderr.trim()}`)
  const manifest = JSON.parse(manifestResult.stdout)
  if (manifest.name !== name || manifest.version !== version) {
    fail(`tarball 内 name/version 不匹配：${manifest.name}@${manifest.version}`)
  }
  for (const field of [
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
    'devDependencies',
  ]) {
    const deps = manifest[field]
    if (deps === undefined) continue
    for (const [dep, range] of Object.entries(deps)) {
      if (String(range).includes('workspace:') || String(range).includes('catalog:')) {
        fail(`tarball 依赖 ${field}.${dep} 残留协议：${range}`)
      }
    }
  }

  const listResult = capture('tar', ['-tzf', tarball])
  if (listResult.status !== 0) fail(`无法读取 tarball 文件列表：${listResult.stderr.trim()}`)
  const entries = listResult.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((entry) => entry.replace(/^package\//, ''))
  const fileSet = new Set(entries)
  const forbidden = entries.filter(
    (entry) => /(^|\/)\.env/.test(entry) || /(^|\/)\.npmrc$/.test(entry),
  )
  if (forbidden.length > 0) fail(`tarball 包含敏感文件：${forbidden.join('、')}`)

  const required = []
  if (typeof manifest.types === 'string') required.push(manifest.types)
  if (typeof manifest.main === 'string') required.push(manifest.main)
  if (typeof manifest.module === 'string') required.push(manifest.module)
  if (typeof manifest.bin === 'string') required.push(manifest.bin)
  if (manifest.bin && typeof manifest.bin === 'object') {
    required.push(...Object.values(manifest.bin).filter((item) => typeof item === 'string'))
  }
  collectExportPaths(manifest.exports, required)
  for (const path of required) {
    if (!fileSet.has(path.replace(/^\.\//, ''))) fail(`tarball 缺少入口文件：${path}`)
  }

  const sizeKb = (statSync(tarball).size / 1024).toFixed(2)
  console.log(`tarball：${basename(tarball)}（${sizeKb} KB，${entries.length} 个条目）`)
}

const { version, dryRun } = parseArgs()
if (!VERSION_PATTERN.test(version)) fail(`版本号格式不合法：${version}`)
const { pkgPath, pkg } = checkPreconditions(version)
console.log(`▶ 目标：${pkg.name} ${pkg.version} → ${version}（${BRANCH}）`)

const nextPkg = { ...pkg, version }
writeFileSync(pkgPath, `${JSON.stringify(nextPkg, null, 2)}\n`)
mutated = true

step('同步 lockfile', 'bun', ['install'])
step('类型与格式检查', 'bun', ['run', 'check'])
step('运行测试', 'bun', ['run', 'test'])
step('构建产物', 'bun', ['run', 'build'])

const packDir = mkdtempSync(join(tmpdir(), 'smooth-mark-pack-'))
try {
  step('打包 tarball', 'bun', ['pm', 'pack', '--destination', packDir])
  const tarballs = readdirSync(packDir).filter((file) => file.endsWith('.tgz'))
  if (tarballs.length !== 1) fail(`打包应生成 1 个 tarball，实际 ${tarballs.length} 个`)
  validateTarball(join(packDir, tarballs[0]), pkg.name, version)
} finally {
  rmSync(packDir, { recursive: true, force: true })
}

if (dryRun) {
  const files = capture('git', ['status', '--porcelain']).stdout.trimEnd()
  console.log('dry-run 将提交的文件：')
  console.log(files)
  console.log(`dry-run 完成：${pkg.name}@${version} 未提交、未推送。`)
  restoreWorkingTree()
  process.exit(0)
}

step('暂存改动', 'git', ['add', '-A'])
console.log('暂存文件：')
console.log(capture('git', ['diff', '--cached', '--name-only']).stdout.trimEnd())
step('创建发版提交', 'git', ['commit', '-m', `chore(release): 发布 v${version}`])
committed = true
mutated = false

const push = spawnSync('git', ['push', 'origin', `HEAD:${BRANCH}`], { stdio: 'inherit' })
if (push.status !== 0) {
  const hash = capture('git', ['rev-parse', 'HEAD']).stdout.trim()
  console.error(
    `✗ 推送失败；本地已创建发版提交 ${hash}，请同步远端后执行 git push origin HEAD:${BRANCH}`,
  )
  process.exit(1)
}

const hash = capture('git', ['rev-parse', 'HEAD']).stdout.trim()
const distTag = version.includes('-')
  ? version.slice(version.indexOf('-') + 1).split('.')[0]
  : 'latest'
console.log(`✓ 已推送 ${pkg.name}@${version}（dist-tag: ${distTag}，提交 ${hash}）`)
console.log('CI 将构建并发布到 npm，验证后创建 v' + version + ' tag 与 GitHub Release。')
