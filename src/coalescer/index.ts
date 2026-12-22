import type {
  CoalesceMode,
  CoalescerStats,
  FlushReason,
  StreamCoalescer,
  StreamCoalescerOptions,
} from './types'

export type { CoalesceMode, CoalescerStats, FlushReason, StreamCoalescer, StreamCoalescerOptions }

const DEFAULT_MODE: CoalesceMode = 'adaptive'
const DEFAULT_INTERVAL_MS = 33
const DEFAULT_MIN_INTERVAL_MS = 16
const DEFAULT_MAX_INTERVAL_MS = 50
const DEFAULT_HIGH_THROUGHPUT_CPS = 1200
const DEFAULT_MAX_CHARS_PER_FLUSH = 4096

const RATE_TIME_CONSTANT_MS = 200
const LOW_THROUGHPUT_RATIO = 0.6
const SLICE_NEWLINE_MIN_RATIO = 0.6
const INTERVAL_HYSTERESIS_MS = 0.5

type CoalescerPatch = Partial<
  Pick<
    StreamCoalescerOptions,
    | 'mode'
    | 'intervalMs'
    | 'minIntervalMs'
    | 'maxIntervalMs'
    | 'highThroughputCps'
    | 'maxCharsPerFlush'
  >
>

interface TimerHost {
  setTimeout(fn: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
  performance: { now(): number }
}

const timerHost = globalThis as unknown as TimerHost

function defaultSchedule(fn: () => void, delayMs: number): unknown {
  return timerHost.setTimeout(fn, delayMs)
}

function defaultCancel(handle: unknown): void {
  timerHost.clearTimeout(handle)
}

function defaultNow(): number {
  return timerHost.performance.now()
}

/** 创建平台无关的流式合批调度器。 */
export function createStreamCoalescer(options: StreamCoalescerOptions): StreamCoalescer {
  const onFlush = options.onFlush
  const onEnd = options.onEnd
  const schedule = options.schedule ?? defaultSchedule
  const cancel = options.cancel ?? defaultCancel
  const now = options.now ?? defaultNow

  let mode: CoalesceMode = options.mode ?? DEFAULT_MODE
  let intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
  let minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS
  let maxIntervalMs = options.maxIntervalMs ?? DEFAULT_MAX_INTERVAL_MS
  let highThroughputCps = options.highThroughputCps ?? DEFAULT_HIGH_THROUGHPUT_CPS
  let maxCharsPerFlush = options.maxCharsPerFlush ?? DEFAULT_MAX_CHARS_PER_FLUSH

  let pending: string[] = []
  let pendingChars = 0
  let pushedChunks = 0
  let pushedChars = 0
  let flushCount = 0
  let paused = false
  let ending = false
  let ended = false

  let scheduled = false
  let timerHandle: unknown
  let scheduledReason: FlushReason = 'interval'
  let timerToken = 0

  let charsPerSecond = 0
  let rateChars = 0
  let rateTime: number | undefined
  let currentIntervalMs = mode === 'adaptive' ? minIntervalMs : intervalMs

  function targetAdaptiveInterval(cps: number): number {
    const lowThreshold = highThroughputCps * LOW_THROUGHPUT_RATIO
    if (cps < lowThreshold) return minIntervalMs
    if (cps >= highThroughputCps) return maxIntervalMs
    const ratio = (cps - lowThreshold) / (highThroughputCps - lowThreshold)
    return minIntervalMs + (maxIntervalMs - minIntervalMs) * ratio
  }

  function updateAdaptiveInterval(force: boolean): void {
    if (mode !== 'adaptive') return
    const target = targetAdaptiveInterval(charsPerSecond)
    if (target === minIntervalMs || target === maxIntervalMs) {
      currentIntervalMs = target
      return
    }
    if (force || Math.abs(target - currentIntervalMs) >= INTERVAL_HYSTERESIS_MS) {
      currentIntervalMs = target
    }
  }

  function observeRate(chunkLen: number): void {
    const t = now()
    if (rateTime === undefined) {
      rateTime = t
      rateChars = chunkLen
      return
    }
    const dt = t - rateTime
    if (dt <= 0) {
      rateChars += chunkLen
      return
    }
    const instantCps = (rateChars * 1000) / dt
    const alpha = 1 - Math.exp(-dt / RATE_TIME_CONSTANT_MS)
    charsPerSecond += alpha * (instantCps - charsPerSecond)
    rateTime = t
    rateChars = chunkLen
    updateAdaptiveInterval(false)
  }

  function clearTimer(): void {
    if (!scheduled) return
    scheduled = false
    timerToken++
    const handle = timerHandle
    timerHandle = undefined
    scheduledReason = 'interval'
    cancel(handle)
  }

  function ensureTimer(delayMs: number, reason: FlushReason): void {
    if (scheduled || paused || ended || pendingChars === 0) return
    scheduleTimer(delayMs, reason)
  }

  function scheduleTimer(delayMs: number, reason: FlushReason): void {
    if (scheduled) return
    scheduled = true
    scheduledReason = reason
    const token = ++timerToken
    const handle = schedule(
      () => {
        if (!scheduled || token !== timerToken) return
        scheduled = false
        timerHandle = undefined
        const dueReason = scheduledReason
        scheduledReason = 'interval'
        handleTimer(dueReason)
      },
      delayMs > 0 ? delayMs : 0,
    )
    if (scheduled && token === timerToken) timerHandle = handle
  }

  function takeSlice(forceAll: boolean): string | undefined {
    if (pendingChars === 0) return undefined
    const limit = maxCharsPerFlush
    const unlimited = limit <= 0 || !Number.isFinite(limit)
    if (forceAll || unlimited || pendingChars <= limit) {
      const chunk = pending.length === 1 ? pending[0]! : pending.join('')
      pending = []
      pendingChars = 0
      return chunk
    }
    const text = pending.length === 1 ? pending[0]! : pending.join('')
    const cutLimit = Math.max(1, Math.floor(limit))
    let cut = cutLimit
    const minCut = Math.floor(cutLimit * SLICE_NEWLINE_MIN_RATIO)
    const nl = text.lastIndexOf('\n', cutLimit - 1)
    if (nl >= minCut) {
      cut = nl + 1
    } else {
      const prev = text.charCodeAt(cut - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) cut++
    }
    const chunk = text.slice(0, cut)
    const rest = text.slice(cut)
    if (rest.length > 0) {
      pending = [rest]
      pendingChars = rest.length
    } else {
      pending = []
      pendingChars = 0
    }
    return chunk
  }

  function emit(forceAll: boolean, reason: FlushReason): boolean {
    const chunk = takeSlice(forceAll)
    if (chunk === undefined) return false
    flushCount++
    onFlush(chunk, reason)
    return true
  }

  function finishEnd(): void {
    if (ended) return
    clearTimer()
    ending = false
    ended = true
    onEnd?.()
  }

  function afterEmit(): void {
    if (ended) return
    if (ending) {
      if (pendingChars === 0) {
        finishEnd()
      } else {
        ensureTimer(currentIntervalMs, 'end')
      }
      return
    }
    if (pendingChars === 0) {
      clearTimer()
      return
    }
    if (paused || mode === 'manual') return
    ensureTimer(currentIntervalMs, 'budget')
  }

  function handleTimer(dueReason: FlushReason): void {
    if (paused || ended) return
    if (pendingChars === 0) {
      if (ending) finishEnd()
      return
    }
    if (ending) {
      emit(false, 'end')
      afterEmit()
      return
    }
    emit(false, dueReason)
    afterEmit()
  }

  function push(chunk: string): void {
    if (chunk.length === 0 || ending || ended) return
    pushedChunks++
    pushedChars += chunk.length
    pending.push(chunk)
    pendingChars += chunk.length
    observeRate(chunk.length)
    if (mode !== 'manual' && !paused) {
      ensureTimer(currentIntervalMs, 'interval')
    }
  }

  function flush(forceAll = false): boolean {
    if (pendingChars === 0 || ended) return false
    const reason: FlushReason = ending ? 'end' : 'manual'
    emit(forceAll, reason)
    if (!ending && pendingChars > 0 && scheduled && !paused && mode !== 'manual') {
      scheduledReason = 'budget'
    }
    afterEmit()
    return true
  }

  function pause(): void {
    if (paused) return
    paused = true
    clearTimer()
  }

  function resume(): void {
    if (!paused) return
    paused = false
    if (ended) return
    if (pendingChars === 0) {
      if (ending) finishEnd()
      return
    }
    if (ending) {
      ensureTimer(0, 'end')
      return
    }
    if (mode === 'manual') return
    ensureTimer(0, 'budget')
  }

  function end(drainImmediately = true): void {
    if (ended) return
    if (ending) {
      if (!drainImmediately) return
      clearTimer()
      if (pendingChars > 0) emit(true, 'end')
      finishEnd()
      return
    }
    if (drainImmediately) {
      ending = true
      clearTimer()
      if (pendingChars > 0) emit(true, 'end')
      finishEnd()
      return
    }
    ending = true
    if (pendingChars === 0) {
      finishEnd()
      return
    }
    if (!paused) ensureTimer(currentIntervalMs, 'end')
  }

  function reset(): void {
    clearTimer()
    pending = []
    pendingChars = 0
    pushedChunks = 0
    pushedChars = 0
    flushCount = 0
    paused = false
    ending = false
    ended = false
    charsPerSecond = 0
    rateChars = 0
    rateTime = undefined
    currentIntervalMs = mode === 'adaptive' ? minIntervalMs : intervalMs
  }

  function configure(patch: CoalescerPatch): void {
    const previousMode = mode
    const adaptiveRangeChanged =
      (patch.mode !== undefined && patch.mode !== previousMode) ||
      patch.minIntervalMs !== undefined ||
      patch.maxIntervalMs !== undefined ||
      patch.highThroughputCps !== undefined
    if (patch.mode !== undefined) mode = patch.mode
    if (patch.intervalMs !== undefined) intervalMs = patch.intervalMs
    if (patch.minIntervalMs !== undefined) minIntervalMs = patch.minIntervalMs
    if (patch.maxIntervalMs !== undefined) maxIntervalMs = patch.maxIntervalMs
    if (patch.highThroughputCps !== undefined) highThroughputCps = patch.highThroughputCps
    if (patch.maxCharsPerFlush !== undefined) maxCharsPerFlush = patch.maxCharsPerFlush

    if (mode === 'adaptive') {
      if (adaptiveRangeChanged) updateAdaptiveInterval(true)
    } else {
      currentIntervalMs = intervalMs
    }

    if (scheduled) {
      const keepReason = scheduledReason
      clearTimer()
      if (!paused && !ended && pendingChars > 0 && (ending || mode !== 'manual')) {
        scheduleTimer(currentIntervalMs, ending ? 'end' : keepReason)
      }
      return
    }
    if (pendingChars > 0 && !paused && !ended && (ending || mode !== 'manual')) {
      scheduleTimer(currentIntervalMs, ending ? 'end' : 'interval')
    }
  }

  return {
    push,
    flush,
    pause,
    resume,
    end,
    reset,
    configure,
    get stats(): Readonly<CoalescerStats> {
      return {
        pushedChunks,
        pushedChars,
        flushCount,
        pendingChars,
        currentIntervalMs,
        charsPerSecond,
      }
    },
  }
}
