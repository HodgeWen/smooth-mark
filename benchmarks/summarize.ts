/**
 * 汇总 benchmarks/compare.ts 的 3 遍结果 JSON：
 *   bun benchmarks/summarize.ts <run1.json> <run2.json> <run3.json>
 * 输出中位/最小口径加速比、3 次独立进程波动、基线稳态表与每片预算。
 */
export {}

const files = Bun.argv.slice(2)
interface Rep {
  reports: Record<
    string,
    {
      kind: 'oneshot' | 'stream'
      documentBytes: number
      chunks?: number
      chunkSize?: number
      iterationsPerBatch?: number
      versions: Record<
        string,
        {
          min: number
          median: number
          p95: number
          mean: number
          samples: number
          chunk?: { p50: number; p95: number; max: number; mean: number; samples: number }
        }
      >
    }
  >
}
const reps: Rep[] = await Promise.all(
  files.map(async (file) => JSON.parse(await Bun.file(file).text())),
)

function stat(values: number[]): { median: number; min: number; max: number } {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    median: sorted[Math.floor(sorted.length / 2)]!,
    min: sorted[0]!,
    max: sorted[sorted.length - 1]!,
  }
}

const scenarioNames = [...new Set(reps.flatMap((rep) => Object.keys(rep.reports)))]
const fmt = (ms: number): string =>
  ms >= 1
    ? `${ms.toFixed(2)}ms`
    : ms >= 0.001
      ? `${(ms * 1000).toFixed(2)}µs`
      : `${(ms * 1e6).toFixed(0)}ns`

for (const scenario of scenarioNames) {
  console.log(`\n### ${scenario}`)
  const withScenario = reps.filter((rep) => rep.reports[scenario] !== undefined)
  const versionNames = [
    ...new Set(withScenario.flatMap((rep) => Object.keys(rep.reports[scenario]!.versions))),
  ]
  const metric = (name: string, key: 'median' | 'min' | 'p95'): number[] =>
    withScenario.map((rep) => rep.reports[scenario]!.versions[name]![key]!)
  console.log('  稳态（3 次独立进程；每格为 3 次的中位 [最小~最大]）:')
  for (const name of versionNames) {
    const cells = (['median', 'min', 'p95'] as const).map((key) => {
      const s = stat(metric(name, key))
      return `${key}=中位${fmt(s.median)}[${fmt(s.min)}~${fmt(s.max)}]`
    })
    console.log(`    ${name.padEnd(10)} ${cells.join('  ')}`)
  }
  if (withScenario[0]!.reports[scenario]!.kind === 'stream') {
    const base = versionNames[0]!
    const chunks = withScenario[0]!.reports[scenario]!.chunks!
    console.log(`  每片预算（基线累计中位 / ${chunks} 片）与 10× 预算:`)
    const perChunk = withScenario.map(
      (rep) => rep.reports[scenario]!.versions[base]!.median / chunks,
    )
    const s = stat(perChunk)
    const chunkP50 = stat(
      withScenario.map((rep) => rep.reports[scenario]!.versions[base]!.chunk!.p50),
    )
    const chunkP95 = stat(
      withScenario.map((rep) => rep.reports[scenario]!.versions[base]!.chunk!.p95),
    )
    console.log(
      `    基线每片平均 ${fmt(s.median)}[${fmt(s.min)}~${fmt(s.max)}] → 10× 预算 ${fmt(s.median / 10)}` +
        `；基线单片采样 p50 ${fmt(chunkP50.median)} / p95 ${fmt(chunkP95.median)}`,
    )
  }
  // 加速比：scenario 内除第一个 version 外各 vs 第一个
  for (const name of versionNames.slice(1)) {
    const med = withScenario.map(
      (rep) =>
        rep.reports[scenario]!.versions[versionNames[0]!]!.median /
        rep.reports[scenario]!.versions[name]!.median,
    )
    const minB = withScenario.map(
      (rep) =>
        rep.reports[scenario]!.versions[versionNames[0]!]!.min /
        rep.reports[scenario]!.versions[name]!.min,
    )
    const sm = stat(med)
    const sb = stat(minB)
    console.log(
      `  加速比 ${name} / ${versionNames[0]}：中位口径 ${sm.median.toFixed(2)}×[${sm.min.toFixed(2)}~${sm.max.toFixed(2)}]  最小口径 ${sb.median.toFixed(2)}×[${sb.min.toFixed(2)}~${sb.max.toFixed(2)}]`,
    )
  }
}
