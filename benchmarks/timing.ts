/** 基准计时工具：高精度时钟、分位数与格式化。 */
declare const performance: { now(): number }

export interface Distribution {
  readonly samples: number
  readonly mean: number
  readonly p50: number
  readonly p95: number
  readonly max: number
}

/** 毫秒级高精度当前时间。 */
export function now(): number {
  return performance.now()
}

/** 计算样本的均值与 p50/p95/max。 */
export function distribution(samples: readonly number[]): Distribution {
  const sorted = [...samples].sort((left, right) => left - right)
  return {
    samples: sorted.length,
    mean: sorted.reduce((total, value) => total + value, 0) / sorted.length,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted[sorted.length - 1] ?? 0,
  }
}

export function median(samples: readonly number[]): number {
  return percentile(
    [...samples].sort((left, right) => left - right),
    0.5,
  )
}

/** 输入须已升序排序；nearest-rank 分位数。 */
export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))
  return sorted[index] ?? 0
}

/** 小于 1 ms 的耗时以微秒展示，便于观察单片延迟。 */
export function formatDuration(milliseconds: number): string {
  return milliseconds >= 1
    ? `${milliseconds.toFixed(3)} ms`
    : `${(milliseconds * 1000).toFixed(2)} µs`
}

/** 输出 `advance` 相对 `baseline` 的领先倍数。 */
export function formatSpeedup(baseline: number, advance: number): string {
  if (advance === 0) return '∞'
  return `${(baseline / advance).toFixed(1)}×`
}
