/** 合批调度模式：`adaptive` 按吞吐自适应调窗、`fixed` 固定间隔、`manual` 仅手动刷出。 */
export type CoalesceMode = 'adaptive' | 'fixed' | 'manual'

/** 触发 `onFlush` 的原因。 */
export type FlushReason = 'interval' | 'budget' | 'manual' | 'end'

/** 合批器实时统计快照。 */
export interface CoalescerStats {
  /** 累计入队的非空分片次数。 */
  pushedChunks: number
  /** 累计入队的字符总数。 */
  pushedChars: number
  /** 累计触发 `onFlush` 的次数。 */
  flushCount: number
  /** 当前缓冲中尚未刷出的字符数。 */
  pendingChars: number
  /** 当前生效的合批窗口间隔（毫秒）。 */
  currentIntervalMs: number
  /** 指数加权滑动平均吞吐速率（字符/秒）。 */
  charsPerSecond: number
}

/** 流式合批器配置。 */
export interface StreamCoalescerOptions {
  /** 调度模式；默认 `'adaptive'`。 */
  mode?: CoalesceMode
  /** `fixed` 模式下的合批间隔（毫秒）；默认 33。 */
  intervalMs?: number
  /** `adaptive` 模式低吞吐下的最小合批间隔（毫秒）；默认 16。 */
  minIntervalMs?: number
  /** `adaptive` 模式高吞吐下的最大合批间隔（毫秒）；默认 50。 */
  maxIntervalMs?: number
  /** `adaptive` 模式达到最大间隔的吞吐阈值（字符/秒）；默认 1200。 */
  highThroughputCps?: number
  /** 单次 `onFlush` 允许刷出的最大字符数（<= 0 或 Infinity 表示不限）；默认 4096。 */
  maxCharsPerFlush?: number
  /** 合批窗口到期、预算切片、手动刷出或结束排空时的回调。 */
  onFlush: (chunk: string, reason: FlushReason) => void
  /** 所有缓冲排空且流结束时的回调。 */
  onEnd?: () => void
  /** 自定义定时调度函数；默认使用 `globalThis.setTimeout`。 */
  schedule?: (fn: () => void, delayMs: number) => unknown
  /** 自定义取消调度函数；默认使用 `globalThis.clearTimeout`。 */
  cancel?: (handle: unknown) => void
  /** 自定义高精度时钟（毫秒）；默认使用 `globalThis.performance.now`。 */
  now?: () => number
}

/** 平台无关的流式合批调度器。 */
export interface StreamCoalescer {
  /** 追加文本分片进入缓冲队列；`end()` 后或空串被忽略。 */
  push(chunk: string): void
  /** 立即刷出缓冲内容；`forceAll=true` 忽略单次字符预算上限。有刷出时返回 true。 */
  flush(forceAll?: boolean): boolean
  /** 暂停定时刷出并取消已挂起定时器；期间仍可 `push` 与手动 `flush`。 */
  pause(): void
  /** 恢复定时刷出；若存在积压内容则立即安排下一次刷出。 */
  resume(): void
  /** 标记流结束；`drainImmediately=true`（默认）立即全量排空，为 false 时按预算分帧排空。 */
  end(drainImmediately?: boolean): void
  /** 清空缓冲、统计与结束/暂停状态，使合批器可复用。 */
  reset(): void
  /** 运行时动态调整合批模式、窗口与预算参数。 */
  configure(
    patch: Partial<
      Pick<
        StreamCoalescerOptions,
        | 'mode'
        | 'intervalMs'
        | 'minIntervalMs'
        | 'maxIntervalMs'
        | 'highThroughputCps'
        | 'maxCharsPerFlush'
      >
    >,
  ): void
  /** 当前实时统计快照。 */
  readonly stats: Readonly<CoalescerStats>
}
