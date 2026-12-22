/**
 * smooth-mark 同进程稳态对照基准（性能验收的唯一测法）。
 *
 * 用法：
 *   bun benchmarks/baseline.ts 9c54235   # 先把基线提交的 src 副本导出到仓库外临时目录
 *   bun benchmarks/compare.ts baseline=<副本>/src/index.ts current=src/index.ts \
 *     --scenarios=all|oneshot|stream|stream10|stream50|<scenario-name>[,...] \
 *     [--rounds=8] [--alternations=150] [--out=/path/result.json] \
 *     [--batch-small=12] [--batch-large=4] [--max-warm-ms=4000]
 *
 * 口径：
 * - 每个 version = 仓库某一状态 src/index.ts 的动态导入（同进程多实例共存）。
 * - 每个场景：各 version 先独立自适应预热至稳定；随后 rounds 轮，每轮 alternations 次
 *   "交替"，一次交替 = 每个 version 按轮转顺序各跑一个批；批内多次迭代取总耗时，
 *   每次迭代的均摊耗时 = 批总耗时 / 迭代数。
 * - 全量场景：批 = N 次 parseMarkdown（小文档默认 12 次、大文档 4 次）。
 * - 流式场景：批 = 一条完整流（逐片 write + end），批耗时即累计耗时；
 *   每 CHUNK_SAMPLE_EVERY 条流采样一次单片耗时（write 单次计时，含时钟开销）。
 * - 文档与扩展配置与 benchmarks/ 完全一致（documents.ts 的确定性生成 + 全扩展）。
 * - 加速比 = 基线（第一个 version）中位 ÷ 对照中位；独立进程重复 3 次，判定时全部过线。
 */
import { createBenchmarkDocument, type BenchmarkDocument } from './documents'
import { formatDuration, median, now, percentile } from './timing'

interface Mod {
  parseMarkdown: (source: string, options: { extensions: unknown[] }) => unknown
  createMarkdownEngine: (options: { extensions: unknown[] }) => {
    write: (chunk: string) => void
    end: () => void
    render?: () => unknown
  }
  gfm: () => unknown
  math: () => unknown
  html: () => unknown
  container: () => unknown
}

interface VersionSpec {
  name: string
  mod: Mod
  extensions: unknown[]
}

interface WarmupInfo {
  batches: number
  iterations: number
  stable: boolean
  lastWindowMedianMs: number
}

interface VersionStats {
  min: number
  median: number
  p95: number
  mean: number
  samples: number
  roundMedians: number[]
}

interface ChunkStats {
  p50: number
  p95: number
  max: number
  mean: number
  samples: number
}

interface StreamVersionStats extends VersionStats {
  chunk: ChunkStats
}

// ---------- 场景定义 ----------

interface OneshotScenario {
  kind: 'oneshot'
  name: string
  document: BenchmarkDocument
  iterationsPerBatch: number
}

interface StreamScenario {
  kind: 'stream'
  name: string
  document: BenchmarkDocument
  chunkSize: number
  chunks: number
}

type Scenario = OneshotScenario | StreamScenario

const DOC_10 = createBenchmarkDocument(10 * 1024)
const DOC_50 = createBenchmarkDocument(50 * 1024)

const oneshotScenarios: OneshotScenario[] = [
  { kind: 'oneshot', name: 'oneshot-10kb', document: DOC_10, iterationsPerBatch: 12 },
  { kind: 'oneshot', name: 'oneshot-50kb', document: DOC_50, iterationsPerBatch: 4 },
]

const streamScenarios: StreamScenario[] = [DOC_10, DOC_50].flatMap((document) =>
  [4, 8, 16].map((chunkSize) => ({
    kind: 'stream' as const,
    name: `stream-${document.label.toLowerCase().replace(' ', '')}-${chunkSize}`,
    document,
    chunkSize,
    chunks: Math.ceil(document.text.length / chunkSize),
  })),
)

const allScenarios = [...oneshotScenarios, ...streamScenarios]
const scenarioByName = new Map(allScenarios.map((s) => [s.name, s]))

function resolveScenarios(spec: string): Scenario[] {
  const names = spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const out = new Map<string, Scenario>()
  for (const name of names) {
    if (name === 'all') allScenarios.forEach((s) => out.set(s.name, s))
    else if (name === 'oneshot') oneshotScenarios.forEach((s) => out.set(s.name, s))
    else if (name === 'stream') streamScenarios.forEach((s) => out.set(s.name, s))
    else if (name === 'stream10')
      streamScenarios.filter((s) => s.document === DOC_10).forEach((s) => out.set(s.name, s))
    else if (name === 'stream50')
      streamScenarios.filter((s) => s.document === DOC_50).forEach((s) => out.set(s.name, s))
    else {
      const s = scenarioByName.get(name)
      if (!s)
        throw new Error(`未知场景: ${name}（可选: ${allScenarios.map((x) => x.name).join(', ')}）`)
      out.set(name, s)
    }
  }
  return [...out.values()]
}

// ---------- 统计工具（benchmarks/timing.ts 的 nearest-rank 分位数口径） ----------

function statsOf(samples: number[], roundMedians: number[]): VersionStats {
  const sorted = [...samples].sort((a, b) => a - b)
  const total = sorted.reduce((t, v) => t + v, 0)
  return {
    min: sorted[0] ?? 0,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    mean: total / sorted.length,
    samples: sorted.length,
    roundMedians,
  }
}

// ---------- 计时执行 ----------

interface BatchResult {
  totalMs: number
  iterations: number
  chunkSamples?: number[]
}

type BatchRunner = (version: VersionSpec) => BatchResult

function makeOneshotRunner(scenario: OneshotScenario): BatchRunner {
  const { text } = scenario.document
  const iterations = scenario.iterationsPerBatch
  return (version) => {
    const parse = version.mod.parseMarkdown
    const options = { extensions: version.extensions }
    const start = now()
    for (let index = 0; index < iterations; index++) parse(text, options)
    return { totalMs: now() - start, iterations }
  }
}

const CHUNK_SAMPLE_EVERY = 40

let streamBatchCounter = 0

function makeStreamRunner(scenario: StreamScenario): BatchRunner {
  const chunkSize = scenario.chunkSize
  const source = scenario.document.text
  return (version) => {
    const engine = version.mod.createMarkdownEngine({ extensions: version.extensions })
    let chunkSamples: number[] | undefined
    let collect = false
    streamBatchCounter++
    if (streamBatchCounter % CHUNK_SAMPLE_EVERY === 0) {
      collect = true
      chunkSamples = []
    }
    const start = now()
    if (collect) {
      for (let offset = 0; offset < source.length; offset += chunkSize) {
        const begin = now()
        engine.write(source.slice(offset, offset + chunkSize))
        chunkSamples!.push(now() - begin)
      }
    } else {
      for (let offset = 0; offset < source.length; offset += chunkSize) {
        engine.write(source.slice(offset, offset + chunkSize))
      }
    }
    engine.end()
    return { totalMs: now() - start, iterations: 1, chunkSamples }
  }
}

function chunkStats(samples: number[]): ChunkStats {
  const sorted = [...samples].sort((a, b) => a - b)
  const total = sorted.reduce((t, v) => t + v, 0)
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? 0,
    mean: total / sorted.length,
    samples: sorted.length,
  }
}

/** 自适应预热：以 10 批为一窗，相邻两窗中位数相对差 < 3% 视为稳定；有最小工作量与上限兜底。 */
function warmup(runBatch: BatchRunner, version: VersionSpec, maxWarmMs: number): WarmupInfo {
  const window = 10
  const history: number[] = []
  let iterations = 0
  const start = now()
  let stable = false
  let lastWindowMedianMs = 0
  let guard = 0
  while (guard++ < 600) {
    const batch = runBatch(version)
    history.push(batch.totalMs / batch.iterations)
    iterations += batch.iterations
    if (history.length >= 2 * window && now() - start > 250) {
      const recent = median(history.slice(-window))
      const older = median(history.slice(-2 * window, -window))
      lastWindowMedianMs = recent
      if (Math.abs(recent - older) / older < 0.03) {
        stable = true
        break
      }
    }
    if (now() - start > maxWarmMs) break
  }
  return { batches: history.length, iterations, stable, lastWindowMedianMs }
}

// ---------- 主流程 ----------

interface Args {
  versions: { name: string; path: string }[]
  scenarios: Scenario[]
  rounds: number
  alternations: number
  out?: string
  batchSmall: number
  batchLarge: number
  maxWarmMs: number
}

function parseArgs(argv: string[]): Args {
  const versions: { name: string; path: string }[] = []
  let scenarioSpec = 'all'
  let rounds = 8
  let alternations = 150
  let out: string | undefined
  let batchSmall = 12
  let batchLarge = 4
  let maxWarmMs = 4000
  for (const arg of argv) {
    if (arg.startsWith('--scenarios=')) scenarioSpec = arg.slice('--scenarios='.length)
    else if (arg.startsWith('--rounds=')) rounds = Number(arg.split('=')[1])
    else if (arg.startsWith('--alternations=')) alternations = Number(arg.split('=')[1])
    else if (arg.startsWith('--out=')) out = arg.slice('--out='.length)
    else if (arg.startsWith('--batch-small=')) batchSmall = Number(arg.split('=')[1])
    else if (arg.startsWith('--batch-large=')) batchLarge = Number(arg.split('=')[1])
    else if (arg.startsWith('--max-warm-ms=')) maxWarmMs = Number(arg.split('=')[1])
    else if (arg.includes('=')) {
      const eq = arg.indexOf('=')
      versions.push({ name: arg.slice(0, eq), path: arg.slice(eq + 1) })
    } else throw new Error(`无法识别的参数: ${arg}`)
  }
  if (versions.length < 2) throw new Error('至少需要两个 version（name=path）')
  return {
    versions,
    scenarios: resolveScenarios(scenarioSpec),
    rounds,
    alternations,
    out,
    batchSmall,
    batchLarge,
    maxWarmMs,
  }
}

const args = parseArgs(Bun.argv.slice(2))
// 场景级的批迭代数覆盖（文档大小 → 批大小）
for (const scenario of args.scenarios) {
  if (scenario.kind === 'oneshot') {
    scenario.iterationsPerBatch =
      scenario.document.bytes > 20 * 1024 ? args.batchLarge : args.batchSmall
  }
}

const os = await import('node:os')
const loadBefore = os.loadavg()
const versions: VersionSpec[] = []
for (const { name, path } of args.versions) {
  // version 路径按进程 cwd 解析（如仓库根下运行时的 current=src/index.ts）
  const resolved = path.startsWith('/') ? path : `${Bun.cwd}/${path}`
  const mod = (await import(resolved)) as Mod
  versions.push({ name, mod, extensions: [mod.gfm(), mod.math(), mod.html(), mod.container()] })
}

// 时钟开销标定
{
  let sink = 0
  const start = now()
  for (let index = 0; index < 20000; index++) sink += now()
  const overhead = (now() - start) / 20000
  if (sink < 0) console.error(sink)
  console.error(`[meta] performance.now() 单次调用开销 ≈ ${(overhead * 1000).toFixed(1)}ns`)
}

interface ScenarioReport {
  kind: 'oneshot' | 'stream'
  documentBytes: number
  documentSections: number
  chunkSize?: number
  chunks?: number
  iterationsPerBatch?: number
  batchesPerVersion: number
  warmup: Record<string, WarmupInfo>
  versions: Record<string, VersionStats | StreamVersionStats>
  speedups: Record<string, { medianRatio: number; minRatio: number }>
}

const reports: Record<string, ScenarioReport> = {}

for (const scenario of args.scenarios) {
  console.error(`\n[scenario] ${scenario.name} (${scenario.document.bytes} B)`)
  const runBatch =
    scenario.kind === 'oneshot' ? makeOneshotRunner(scenario) : makeStreamRunner(scenario)
  streamBatchCounter = 0

  const warmups: Record<string, WarmupInfo> = {}
  for (const version of versions) {
    const info = warmup(runBatch, version, args.maxWarmMs)
    warmups[version.name] = info
    console.error(
      `  [warm] ${version.name}: ${info.batches} 批 / ${info.iterations} 次迭代, ` +
        `${info.stable ? '已稳定' : '达到上限未宣告稳定'}, 末窗中位 ${formatDuration(info.lastWindowMedianMs)}`,
    )
  }

  // 交替测量
  const samples = new Map<string, number[]>()
  const roundMedians = new Map<string, number[]>()
  const chunkPools = new Map<string, number[]>()
  for (const version of versions) {
    samples.set(version.name, [])
    roundMedians.set(version.name, [])
    chunkPools.set(version.name, [])
  }

  const totalVersions = versions.length
  for (let round = 0; round < args.rounds; round++) {
    for (let alt = 0; alt < args.alternations; alt++) {
      // 轮转顺序，抵消位置偏差
      for (let slot = 0; slot < totalVersions; slot++) {
        const version = versions[(alt + slot + round) % totalVersions]!
        const batch = runBatch(version)
        const perIteration = batch.totalMs / batch.iterations
        samples.get(version.name)!.push(perIteration)
        if (batch.chunkSamples) chunkPools.get(version.name)!.push(...batch.chunkSamples)
      }
    }
    for (const version of versions) {
      roundMedians.get(version.name)!.push(median(samples.get(version.name)!))
    }
    console.error(
      `  [round ${round + 1}/${args.rounds}] ` +
        versions.map((v) => `${v.name}=${formatDuration(median(samples.get(v.name)!))}`).join('  '),
    )
  }

  // 汇总
  const versionStats: Record<string, VersionStats | StreamVersionStats> = {}
  for (const version of versions) {
    const base = statsOf(samples.get(version.name)!, roundMedians.get(version.name)!)
    if (scenario.kind === 'stream') {
      const pool = chunkPools.get(version.name)!
      ;(base as StreamVersionStats).chunk = chunkStats(pool)
    }
    versionStats[version.name] = base
  }

  const speedups: Record<string, { medianRatio: number; minRatio: number }> = {}
  for (let i = 0; i < versions.length; i++) {
    for (let j = 0; j < versions.length; j++) {
      if (i === j) continue
      const a = versions[i]!.name
      const b = versions[j]!.name
      speedups[`${a}/vs/${b}`] = {
        medianRatio: versionStats[b]!.median / versionStats[a]!.median,
        minRatio: versionStats[b]!.min / versionStats[a]!.min,
      }
    }
  }

  reports[scenario.name] = {
    kind: scenario.kind,
    documentBytes: scenario.document.bytes,
    documentSections: scenario.document.sections,
    chunkSize: scenario.kind === 'stream' ? scenario.chunkSize : undefined,
    chunks: scenario.kind === 'stream' ? scenario.chunks : undefined,
    iterationsPerBatch: scenario.kind === 'oneshot' ? scenario.iterationsPerBatch : undefined,
    batchesPerVersion: args.rounds * args.alternations,
    warmup: warmups,
    versions: versionStats,
    speedups,
  }

  // 人读输出
  console.log(
    `\n## ${scenario.name}（${scenario.document.bytes} B / ${scenario.document.sections} 小节` +
      (scenario.kind === 'stream'
        ? ` / ${scenario.chunkSize} 字符分片 × ${scenario.chunks} 片`
        : ` / 批内 ${scenario.iterationsPerBatch} 次`) +
      `）`,
  )
  console.log(
    `   ${args.rounds} 轮 × ${args.alternations} 次交替，每 version ${args.rounds * args.alternations} 批`,
  )
  for (const version of versions) {
    const stats = versionStats[version.name]!
    const line = `  ${version.name.padEnd(10)} 中位 ${formatDuration(stats.median)}  最小 ${formatDuration(stats.min)}  p95 ${formatDuration(stats.p95)}  均值 ${formatDuration(stats.mean)}`
    console.log(
      line +
        (scenario.kind === 'stream' && 'chunk' in stats
          ? `\n  ${''.padEnd(10)} 单片 p50 ${formatDuration(stats.chunk.p50)} / p95 ${formatDuration(stats.chunk.p95)} / max ${formatDuration(stats.chunk.max)} / 均值 ${formatDuration(stats.chunk.mean)}（采样 ${stats.chunk.samples}）`
          : ''),
    )
  }
  const base = versions[0]!.name
  for (let i = 1; i < versions.length; i++) {
    const name = versions[i]!.name
    const ratio = speedups[`${name}/vs/${base}`]!
    console.log(
      `  加速比 ${name} 相对 ${base}：中位口径 ${ratio.medianRatio.toFixed(2)}×，最小口径 ${ratio.minRatio.toFixed(2)}×`,
    )
  }
}

const loadAfter = os.loadavg()
const payload = {
  timestamp: new Date().toISOString(),
  bunVersion: Bun.version,
  platform: `${os.platform()} ${os.arch()} cpus=${os.cpus().length} model=${os.cpus()[0]?.model}`,
  loadavgBefore: loadBefore,
  loadavgAfter: loadAfter,
  args: {
    versions: args.versions,
    rounds: args.rounds,
    alternations: args.alternations,
  },
  reports,
}
const json = JSON.stringify(payload, null, 2)
if (args.out) {
  await Bun.write(args.out, json)
  console.error(`\n[done] JSON 已写入 ${args.out}`)
} else {
  console.log(`\n[json]\n${json}`)
}
