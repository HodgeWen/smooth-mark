/** 合批调度模式。 */
export type CoalesceMode = 'adaptive' | 'fixed' | 'manual'

/** 触发 onFlush 的原因。 */
export type FlushReason = 'interval' | 'bytes' | 'budget' | 'manual' | 'end'

/** 合批器实时统计快照。 */
export interface CoalescerStats {
  pushedChunks: number
  pushedChars: number
  flushCount: number
  pendingChars: number
  currentIntervalMs: number
  charsPerSecond: number
}

/** 流式合批器配置。 */
export interface StreamCoalescerOptions {
  mode?: CoalesceMode
  intervalMs?: number
  minIntervalMs?: number
  maxIntervalMs?: number
  highThroughputCps?: number
  maxCharsPerFlush?: number
  onFlush: (chunk: string, reason: FlushReason) => void
  onEnd?: () => void
  schedule?: (fn: () => void, delayMs: number) => unknown
  cancel?: (handle: unknown) => void
  now?: () => number
}

/** 平台无关的流式合批调度器。 */
export interface StreamCoalescer {
  push(chunk: string): void
  flush(forceAll?: boolean): boolean
  pause(): void
  resume(): void
  end(drainImmediately?: boolean): void
  reset(): void
  configure(
    patch: Partial<
      Pick<
        StreamCoalescerOptions,
        'mode' | 'intervalMs' | 'minIntervalMs' | 'maxIntervalMs' | 'maxCharsPerFlush'
      >
    >,
  ): void
  readonly stats: Readonly<CoalescerStats>
}
