/**
 * smooth-mark 统一性能基准（单库独立子进程顺序执行 + 任务间冷却）。
 *
 * 用法：
 *   bun benchmarks/index.ts [--only=oneshot,stream,markstream,reparse,long-block,freeze,render]
 *                           [--sizes=10,50] [--cooldown=120]
 */
import * as os from 'node:os'
import { freezeScenarios, longBlockScenarios } from './documents'
import type {
  BenchCase,
  FreezeOutput,
  MarkstreamStreamOutput,
  RenderCacheOutput,
  TimingOutput,
} from './runner'
import { formatDuration, formatSpeedup } from './timing'

type TrackName =
  | 'oneshot'
  | 'stream'
  | 'markstream'
  | 'reparse'
  | 'long-block'
  | 'freeze'
  | 'render'

const ALL_TRACKS: readonly TrackName[] = [
  'oneshot',
  'stream',
  'markstream',
  'reparse',
  'long-block',
  'freeze',
  'render',
]
const CHUNK_SIZES = [4, 8, 16] as const
const SMD_SUPPORTED_LONG_BLOCKS = new Set(['长围栏代码块', '长平铺列表', '长自然段落'])

interface CliOptions {
  readonly tracks: Set<TrackName>
  readonly sizesKb: readonly number[]
  readonly cooldownMs: number
}

function parseCli(): CliOptions {
  let tracks = new Set<TrackName>(ALL_TRACKS)
  let sizesKb: number[] = [10, 50]
  let cooldownMs = 120

  for (const arg of Bun.argv.slice(2)) {
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法：bun benchmarks/index.ts [选项]',
          '  --only=<list>      赛道筛选：oneshot,stream,markstream,reparse,long-block,freeze,render',
          '  --sizes=<list>     文档规模（KB），默认 10,50',
          '  --cooldown=<ms>    子进程间冷却时间（ms），默认 120',
        ].join('\n'),
      )
      return { tracks: new Set(), sizesKb: [], cooldownMs }
    }
    if (arg.startsWith('--only=')) {
      const names = arg
        .slice('--only='.length)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean) as TrackName[]
      for (const name of names) {
        if (!ALL_TRACKS.includes(name)) {
          throw new Error(`未知赛道：${name}（可选：${ALL_TRACKS.join(', ')}）`)
        }
      }
      tracks = new Set(names)
    } else if (arg.startsWith('--sizes=')) {
      sizesKb = arg
        .slice('--sizes='.length)
        .split(',')
        .map((item) => Number(item.trim()))
        .filter((value) => Number.isFinite(value) && value > 0)
      if (sizesKb.length === 0) throw new Error('--sizes 至少需要一个正整数')
    } else if (arg.startsWith('--cooldown=')) {
      const value = Number(arg.slice('--cooldown='.length))
      if (!Number.isFinite(value) || value < 0) throw new Error('--cooldown 须为非负数字')
      cooldownMs = value
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  return { tracks, sizesKb, cooldownMs }
}

let ranSubprocess = false

/** 在干净的独立 Bun 子进程中顺序执行单个任务，执行前留足冷却时间。 */
async function runIsolated<T>(spec: BenchCase, cooldownMs: number): Promise<T> {
  if (ranSubprocess && cooldownMs > 0) {
    await Bun.sleep(cooldownMs)
  }
  ranSubprocess = true
  const result = Bun.spawnSync(['bun', 'benchmarks/runner.ts', JSON.stringify(spec)], {
    cwd: Bun.cwd,
  })
  if (!result.success) {
    const stderr = result.stderr.toString().trim()
    throw new Error(`子进程失败 (${JSON.stringify(spec)}): ${stderr || `exit ${result.exitCode}`}`)
  }
  const stdout = result.stdout.toString().trim()
  const lastLine = stdout.split('\n').pop() ?? ''
  return JSON.parse(lastLine) as T
}

// ---------- 终端宽字符对齐表格 ----------

function charDisplayWidth(code: number): number {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return 2
  }
  return 1
}

function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += charDisplayWidth(ch.codePointAt(0) ?? 0)
  }
  return width
}

function padCell(text: string, width: number, align: 'left' | 'right'): string {
  const pad = Math.max(0, width - displayWidth(text))
  const spaces = ' '.repeat(pad)
  return align === 'right' ? spaces + text : text + spaces
}

function printTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  aligns: readonly ('left' | 'right')[],
): void {
  const widths = headers.map((header, column) => {
    let max = displayWidth(header)
    for (const row of rows) {
      const cellWidth = displayWidth(row[column] ?? '')
      if (cellWidth > max) max = cellWidth
    }
    return max
  })

  const formatRow = (cells: readonly string[]) =>
    '| ' +
    cells
      .map((cell, column) => padCell(cell, widths[column]!, aligns[column] ?? 'left'))
      .join(' | ') +
    ' |'

  const separator = '|-' + widths.map((width) => '-'.repeat(width)).join('-|-') + '-|'

  console.log(formatRow(headers))
  console.log(separator)
  for (const row of rows) {
    console.log(formatRow(row))
  }
}

function ratioText(other: number, base: number): string {
  if (base <= 0) return '∞'
  return `${(other / base).toFixed(2)}×`
}

function mark(passed: boolean): string {
  return passed ? 'PASS' : 'FAIL'
}

// ---------- 各赛道执行 ----------

async function runOneshotTrack(sizesKb: readonly number[], cooldownMs: number): Promise<boolean> {
  console.log('\n## 1. 全量解析 vs commonmark（smooth-mark 开启全扩展）')
  const rows: string[][] = []
  let passed = true

  for (const sizeKb of sizesKb) {
    const sizeBytes = sizeKb * 1024
    for (const mode of ['core', 'html'] as const) {
      const smooth = await runIsolated<TimingOutput>(
        { kind: 'oneshot', sizeBytes, mode, lib: 'smooth-mark' },
        cooldownMs,
      )
      const cm = await runIsolated<TimingOutput>(
        { kind: 'oneshot', sizeBytes, mode, lib: 'commonmark' },
        cooldownMs,
      )
      const ok = smooth.medianMs < cm.medianMs
      passed = passed && ok
      rows.push([
        `${sizeKb} KB`,
        mode === 'core' ? '纯核心解析' : 'HTML 端到端',
        formatDuration(smooth.medianMs),
        formatDuration(cm.medianMs),
        ratioText(cm.medianMs, smooth.medianMs),
        mark(ok),
      ])
    }
  }

  printTable(['规模', '口径', 'smooth-mark', 'commonmark', '领先倍率', '判定'], rows, [
    'left',
    'left',
    'right',
    'right',
    'right',
    'left',
  ])
  return passed
}

async function runStreamTrack(
  sizesKb: readonly number[],
  cooldownMs: number,
): Promise<{ passed: boolean; engine10Kb: Map<number, number> }> {
  console.log('\n## 2. 流式解析 vs streaming-markdown')
  const rows: string[][] = []
  const engine10Kb = new Map<number, number>()
  let passed = true

  for (const sizeKb of sizesKb) {
    const sizeBytes = sizeKb * 1024
    for (const chunkSize of CHUNK_SIZES) {
      const smoothPure = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes, chunkSize, mode: 'pure', lib: 'smooth-mark' },
        cooldownMs,
      )
      const smdPure = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes, chunkSize, mode: 'pure', lib: 'streaming-markdown' },
        cooldownMs,
      )
      const engine = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes, chunkSize, mode: 'pure', lib: 'smooth-engine' },
        cooldownMs,
      )
      if (sizeKb === 10) engine10Kb.set(chunkSize, engine.medianMs)

      const pureOk = smoothPure.medianMs < smdPure.medianMs
      passed = passed && pureOk
      rows.push([
        `${sizeKb} KB`,
        `${chunkSize} 字符`,
        '纯事件流',
        formatDuration(smoothPure.medianMs),
        formatDuration(smdPure.medianMs),
        ratioText(smdPure.medianMs, smoothPure.medianMs),
        formatDuration(engine.medianMs),
        mark(pureOk),
      ])

      const smoothHtml = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes, chunkSize, mode: 'html', lib: 'smooth-mark' },
        cooldownMs,
      )
      const smdHtml = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes, chunkSize, mode: 'html', lib: 'streaming-markdown' },
        cooldownMs,
      )
      const htmlOk = smoothHtml.medianMs < smdHtml.medianMs
      passed = passed && htmlOk
      rows.push([
        `${sizeKb} KB`,
        `${chunkSize} 字符`,
        'HTML 端到端',
        formatDuration(smoothHtml.medianMs),
        formatDuration(smdHtml.medianMs),
        ratioText(smdHtml.medianMs, smoothHtml.medianMs),
        '—',
        mark(htmlOk),
      ])
    }
  }

  printTable(
    ['规模', '分片', '口径', 'smooth-stream', 'streaming-md', '领先倍率', 'engine 参考', '判定'],
    rows,
    ['left', 'left', 'left', 'right', 'right', 'right', 'right', 'left'],
  )
  return { passed, engine10Kb }
}

async function runMarkstreamTrack(
  sizesKb: readonly number[],
  cooldownMs: number,
): Promise<boolean> {
  console.log('\n## 3. vs markstream-vue（stream-markdown-parser 框架无关解析内核）')
  let passed = true

  console.log('\n### 3.1 全量解析')
  const oneshotRows: string[][] = []
  for (const sizeKb of sizesKb) {
    const sizeBytes = sizeKb * 1024
    const smooth = await runIsolated<TimingOutput>(
      { kind: 'markstream-oneshot', sizeBytes, lib: 'smooth-mark' },
      cooldownMs,
    )
    const ms = await runIsolated<TimingOutput>(
      { kind: 'markstream-oneshot', sizeBytes, lib: 'markstream' },
      cooldownMs,
    )
    const ok = smooth.medianMs < ms.medianMs
    passed = passed && ok
    oneshotRows.push([
      `${sizeKb} KB`,
      formatDuration(smooth.medianMs),
      formatDuration(ms.medianMs),
      ratioText(ms.medianMs, smooth.medianMs),
      mark(ok),
    ])
  }
  printTable(
    ['规模', 'smooth-mark（全扩展）', 'markstream-vue parser', '领先倍率', '判定'],
    oneshotRows,
    ['left', 'right', 'right', 'right', 'left'],
  )

  console.log('\n### 3.2 流式追加（逐片 write + end/final）')
  const patterns = [
    { id: 'fixed-16' as const, label: '16 字符' },
    { id: 'cycle' as const, label: '不定长 61–233' },
    { id: 'equal-120' as const, label: '120 等分' },
  ]
  const streamRows: string[][] = []
  const latencyRows: string[][] = []
  for (const sizeKb of sizesKb) {
    const sizeBytes = sizeKb * 1024
    for (const pattern of patterns) {
      const smooth = await runIsolated<MarkstreamStreamOutput>(
        {
          kind: 'markstream-stream',
          sizeBytes,
          chunkPattern: pattern.id,
          lib: 'smooth-engine',
        },
        cooldownMs,
      )
      const ms = await runIsolated<MarkstreamStreamOutput>(
        {
          kind: 'markstream-stream',
          sizeBytes,
          chunkPattern: pattern.id,
          lib: 'markstream',
        },
        cooldownMs,
      )
      const ok = smooth.medianMs < ms.medianMs
      passed = passed && ok
      streamRows.push([
        `${sizeKb} KB`,
        pattern.label,
        formatDuration(smooth.medianMs),
        formatDuration(ms.medianMs),
        ratioText(ms.medianMs, smooth.medianMs),
        String(smooth.chunks),
        mark(ok),
      ])
      latencyRows.push([
        `${sizeKb} KB · ${pattern.label}`,
        formatDuration(smooth.chunkP50Ms),
        formatDuration(smooth.chunkP95Ms),
        formatDuration(smooth.chunkMaxMs),
        formatDuration(smooth.finalFlushMs),
        formatDuration(ms.chunkP50Ms),
        formatDuration(ms.chunkP95Ms),
        formatDuration(ms.chunkMaxMs),
        formatDuration(ms.finalFlushMs),
      ])
    }
  }
  printTable(
    ['规模', '分片方式', 'smooth-engine', 'markstream-vue parser', '领先倍率', '片数', '判定'],
    streamRows,
    ['left', 'left', 'right', 'right', 'right', 'right', 'left'],
  )

  console.log('\n### 3.3 单片写入延迟（预热后逐片计时）')
  printTable(
    [
      '规模 · 分片',
      'smooth p50',
      'smooth p95',
      'smooth max',
      'smooth final',
      'ms p50',
      'ms p95',
      'ms max',
      'ms final',
    ],
    latencyRows,
    ['left', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right'],
  )
  return passed
}

async function runReparseTrack(
  engine10Kb: Map<number, number>,
  cooldownMs: number,
): Promise<boolean> {
  console.log('\n## 4. 增量引擎 vs commonmark 逐片重解析（10 KB，门禁 ≥10×）')
  const rows: string[][] = []
  let passed = true

  for (const chunkSize of CHUNK_SIZES) {
    let engineMs = engine10Kb.get(chunkSize)
    if (engineMs === undefined) {
      const engine = await runIsolated<TimingOutput>(
        { kind: 'stream', sizeBytes: 10 * 1024, chunkSize, mode: 'pure', lib: 'smooth-engine' },
        cooldownMs,
      )
      engineMs = engine.medianMs
    }
    const cm = await runIsolated<TimingOutput>(
      { kind: 'reparse', sizeBytes: 10 * 1024, chunkSize },
      cooldownMs,
    )
    const ok = cm.medianMs / engineMs >= 10
    passed = passed && ok
    rows.push([
      `${chunkSize} 字符`,
      formatDuration(engineMs),
      formatDuration(cm.medianMs),
      formatSpeedup(cm.medianMs, engineMs),
      mark(ok),
    ])
  }

  printTable(['分片', 'smooth-engine', 'commonmark 重解析', '领先倍率', '判定'], rows, [
    'left',
    'right',
    'right',
    'right',
    'left',
  ])
  return passed
}

async function runLongBlockTrack(cooldownMs: number): Promise<boolean> {
  console.log('\n## 5. 长活跃块线性度（16 字符分片，N → 2N，增长比门禁 ≤3×）')
  const rows: string[][] = []
  let passed = true

  for (let index = 0; index < longBlockScenarios.length; index++) {
    const scenario = longBlockScenarios[index]!
    const eng1 = await runIsolated<TimingOutput>(
      { kind: 'long-block', scenarioIndex: index, scale: 1, lib: 'smooth-engine' },
      cooldownMs,
    )
    const eng2 = await runIsolated<TimingOutput>(
      { kind: 'long-block', scenarioIndex: index, scale: 2, lib: 'smooth-engine' },
      cooldownMs,
    )
    const engGrowth = eng2.medianMs / eng1.medianMs
    const engOk = engGrowth <= 3
    passed = passed && engOk
    rows.push([
      scenario.name,
      'smooth-engine',
      `${formatDuration(eng1.medianMs)} (max ${formatDuration(eng1.maxChunkMs ?? 0)})`,
      `${formatDuration(eng2.medianMs)} (max ${formatDuration(eng2.maxChunkMs ?? 0)})`,
      `2N/N ${engGrowth.toFixed(2)}×`,
      mark(engOk),
    ])

    const stream1 = await runIsolated<TimingOutput>(
      { kind: 'long-block', scenarioIndex: index, scale: 1, lib: 'smooth-stream' },
      cooldownMs,
    )
    const stream2 = await runIsolated<TimingOutput>(
      { kind: 'long-block', scenarioIndex: index, scale: 2, lib: 'smooth-stream' },
      cooldownMs,
    )
    const streamGrowth = stream2.medianMs / stream1.medianMs
    const streamOk = streamGrowth <= 3
    passed = passed && streamOk
    rows.push([
      scenario.name,
      'smooth-stream',
      formatDuration(stream1.medianMs),
      formatDuration(stream2.medianMs),
      `2N/N ${streamGrowth.toFixed(2)}×`,
      mark(streamOk),
    ])

    if (SMD_SUPPORTED_LONG_BLOCKS.has(scenario.name)) {
      const smd1 = await runIsolated<TimingOutput>(
        { kind: 'long-block', scenarioIndex: index, scale: 1, lib: 'streaming-markdown' },
        cooldownMs,
      )
      const smd2 = await runIsolated<TimingOutput>(
        { kind: 'long-block', scenarioIndex: index, scale: 2, lib: 'streaming-markdown' },
        cooldownMs,
      )
      const vsSmdOk = stream1.medianMs < smd1.medianMs && stream2.medianMs < smd2.medianMs
      passed = passed && vsSmdOk
      rows.push([
        scenario.name,
        'streaming-md',
        formatDuration(smd1.medianMs),
        formatDuration(smd2.medianMs),
        `smooth 快 ${ratioText(smd1.medianMs, stream1.medianMs)} / ${ratioText(smd2.medianMs, stream2.medianMs)}`,
        mark(vsSmdOk),
      ])
    }
  }

  printTable(['场景', '引擎', 'N 耗时', '2N 耗时', '增长 / 对比', '判定'], rows, [
    'left',
    'left',
    'right',
    'right',
    'right',
    'left',
  ])
  return passed
}

async function runComplexityTrack(
  runFreeze: boolean,
  runRender: boolean,
  cooldownMs: number,
): Promise<boolean> {
  console.log('\n## 6. 冻结复杂度 & 渲染缓存（小规模 → 大规模，重算/调用恒定且耗时比 ≤3×）')
  const rows: string[][] = []
  let passed = true

  if (runFreeze) {
    for (let index = 0; index < freezeScenarios.length; index++) {
      const scenario = freezeScenarios[index]!
      const res = await runIsolated<FreezeOutput>(
        { kind: 'freeze', scenarioIndex: index },
        cooldownMs,
      )
      const ratio = res.smallP50 > 0 ? res.largeP50 / res.smallP50 : Infinity
      const ok = res.smallReparsed === res.largeReparsed && ratio <= 3
      passed = passed && ok
      rows.push([
        `冻结 · ${scenario.name}`,
        `${res.smallReparsed} → ${res.largeReparsed} 节点/写`,
        `${formatDuration(res.smallP50)} → ${formatDuration(res.largeP50)}`,
        `${ratio.toFixed(2)}×`,
        mark(ok),
      ])
    }
  }

  if (runRender) {
    const res = await runIsolated<RenderCacheOutput>({ kind: 'render-cache' }, cooldownMs)
    const ratio = res.smallP50 > 0 ? res.largeP50 / res.smallP50 : Infinity
    const ok = res.smallCalls === res.largeCalls
    passed = passed && ok
    rows.push([
      '渲染缓存 · 10→50 KB',
      `${res.smallCalls} → ${res.largeCalls} 次/写`,
      `${formatDuration(res.smallP50)} → ${formatDuration(res.largeP50)}`,
      `${ratio.toFixed(2)}×`,
      mark(ok),
    ])
  }

  printTable(['检查项', '工作量变化', 'p50 耗时变化', '耗时比', '判定'], rows, [
    'left',
    'right',
    'right',
    'right',
    'left',
  ])
  return passed
}

async function main(): Promise<void> {
  const options = parseCli()
  if (options.tracks.size === 0) return

  const cpu = os.cpus()[0]?.model ?? 'unknown'
  console.log('smooth-mark 顺序隔离性能基准（单库独立子进程，独占 CPU）')
  console.log(
    `环境：Bun ${Bun.version} · ${os.platform()}/${os.arch()} · ${cpu} · 进程冷却 ${options.cooldownMs} ms`,
  )

  const summary: { readonly label: string; readonly ok: boolean }[] = []
  let engine10Kb = new Map<number, number>()

  if (options.tracks.has('oneshot')) {
    const ok = await runOneshotTrack(options.sizesKb, options.cooldownMs)
    summary.push({ label: '全量 vs commonmark', ok })
  }
  if (options.tracks.has('stream')) {
    const res = await runStreamTrack(options.sizesKb, options.cooldownMs)
    engine10Kb = res.engine10Kb
    summary.push({ label: '流式 vs streaming-markdown', ok: res.passed })
  }
  if (options.tracks.has('markstream')) {
    const ok = await runMarkstreamTrack(options.sizesKb, options.cooldownMs)
    summary.push({ label: 'vs markstream-vue', ok })
  }
  if (options.tracks.has('reparse')) {
    const ok = await runReparseTrack(engine10Kb, options.cooldownMs)
    summary.push({ label: '增量 vs 重解析 ≥10×', ok })
  }
  if (options.tracks.has('long-block')) {
    const ok = await runLongBlockTrack(options.cooldownMs)
    summary.push({ label: '长活跃块线性度 & vs smd', ok })
  }
  if (options.tracks.has('freeze') || options.tracks.has('render')) {
    const ok = await runComplexityTrack(
      options.tracks.has('freeze'),
      options.tracks.has('render'),
      options.cooldownMs,
    )
    summary.push({ label: '冻结复杂度 & 渲染缓存', ok })
  }

  console.log('\n## 总结')
  console.log(summary.map((item) => `${item.label}：${mark(item.ok)}`).join(' ｜ '))

  if (summary.some((item) => !item.ok)) {
    throw new Error('存在未通过的性能门禁，请查看上方表格')
  }
}

await main()
