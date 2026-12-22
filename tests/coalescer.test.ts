import { describe, expect, it } from 'vite-plus/test'
import { createStreamCoalescer, type FlushReason } from '../src/index'

interface FakeTask {
  id: number
  fn: () => void
  due: number
  canceled: boolean
  done: boolean
}

function createFakeClock() {
  let current = 0
  let nextId = 1
  const tasks: FakeTask[] = []
  const delays: number[] = []
  const canceled: number[] = []

  const schedule = (fn: () => void, delayMs: number): number => {
    const id = nextId++
    delays.push(delayMs)
    tasks.push({ id, fn, due: current + delayMs, canceled: false, done: false })
    return id
  }

  const cancel = (handle: unknown): void => {
    const id = handle as number
    canceled.push(id)
    const task = tasks.find((item) => item.id === id)
    if (task) task.canceled = true
  }

  const advance = (ms: number): void => {
    const target = current + ms
    for (;;) {
      let next: FakeTask | undefined
      for (const task of tasks) {
        if (task.canceled || task.done || task.due > target) continue
        if (!next || task.due < next.due || (task.due === next.due && task.id < next.id)) {
          next = task
        }
      }
      if (!next) break
      current = next.due
      next.done = true
      next.fn()
    }
    current = target
  }

  const activeCount = (): number => tasks.filter((task) => !task.canceled && !task.done).length

  return {
    now: () => current,
    schedule,
    cancel,
    advance,
    delays,
    canceled,
    activeCount,
  }
}

interface FlushRecord {
  chunk: string
  reason: FlushReason
}

describe('createStreamCoalescer', () => {
  it('fixed 模式按 16ms 窗口合并多次 push 且无损', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 16,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    coalescer.push('a')
    clock.advance(5)
    coalescer.push('b')
    clock.advance(5)
    coalescer.push('c')

    expect(flushes).toEqual([])
    expect(coalescer.stats.pendingChars).toBe(3)
    expect(coalescer.stats.pushedChunks).toBe(3)
    expect(coalescer.stats.pushedChars).toBe(3)
    expect(coalescer.stats.currentIntervalMs).toBe(16)
    expect(clock.delays).toEqual([16])

    clock.advance(6)
    expect(flushes).toEqual([{ chunk: 'abc', reason: 'interval' }])
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(coalescer.stats.flushCount).toBe(1)

    coalescer.push('d')
    clock.advance(15)
    expect(flushes).toHaveLength(1)
    clock.advance(1)
    expect(flushes[1]).toEqual({ chunk: 'd', reason: 'interval' })
    expect(flushes.map((item) => item.chunk).join('')).toBe('abcd')
    expect(coalescer.stats.flushCount).toBe(2)
  })

  it('fixed 模式 1000ms 窗口只触发一次合并刷出', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 1000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    coalescer.push('one')
    clock.advance(400)
    coalescer.push('two')
    clock.advance(599)
    expect(flushes).toEqual([])
    clock.advance(1)
    expect(flushes).toEqual([{ chunk: 'onetwo', reason: 'interval' }])

    coalescer.push('three')
    clock.advance(999)
    expect(flushes).toHaveLength(1)
    clock.advance(1)
    expect(flushes[1]).toEqual({ chunk: 'three', reason: 'interval' })
    expect(coalescer.stats.flushCount).toBe(2)
  })

  it('adaptive 模式按 EWMA 速率在 min 与 max 窗口之间升降档', () => {
    const clock = createFakeClock()
    const coalescer = createStreamCoalescer({
      mode: 'adaptive',
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush() {},
    })

    expect(coalescer.stats.currentIntervalMs).toBe(16)
    expect(coalescer.stats.charsPerSecond).toBe(0)

    for (let i = 0; i < 20; i++) {
      coalescer.push('abcde')
      clock.advance(100)
    }
    expect(coalescer.stats.charsPerSecond).toBeLessThan(720)
    expect(coalescer.stats.currentIntervalMs).toBe(16)

    for (let i = 0; i < 500; i++) {
      coalescer.push('abcd')
      clock.advance(2)
    }
    expect(coalescer.stats.charsPerSecond).toBeGreaterThan(1500)
    expect(coalescer.stats.charsPerSecond).toBeLessThan(2500)
    expect(coalescer.stats.currentIntervalMs).toBe(50)

    coalescer.flush(true)
    for (let i = 0; i < 40; i++) {
      coalescer.push('x')
      clock.advance(50)
    }
    expect(coalescer.stats.charsPerSecond).toBeLessThan(200)
    expect(coalescer.stats.currentIntervalMs).toBe(16)
  })

  it('adaptive 模式在阈值之间线性插值', () => {
    const clock = createFakeClock()
    const coalescer = createStreamCoalescer({
      mode: 'adaptive',
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush() {},
    })

    for (let i = 0; i < 300; i++) {
      coalescer.push('123456789')
      clock.advance(10)
    }
    expect(coalescer.stats.charsPerSecond).toBeCloseTo(900, 0)
    const expected = 16 + ((900 - 720) / (1200 - 720)) * (50 - 16)
    expect(coalescer.stats.currentIntervalMs).toBeGreaterThan(16)
    expect(coalescer.stats.currentIntervalMs).toBeLessThan(50)
    expect(Math.abs(coalescer.stats.currentIntervalMs - expected)).toBeLessThan(1)
  })

  it('超出预算时优先在 [60%, limit] 的最后换行处切片', () => {
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      maxCharsPerFlush: 20,
      schedule: () => {
        throw new Error('manual mode must not schedule')
      },
      cancel: () => {},
      now: () => 0,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    const text = `${'x'.repeat(12)}\n${'y'.repeat(5)}\n${'z'.repeat(10)}`
    coalescer.push(text)
    expect(coalescer.flush()).toBe(true)
    expect(flushes).toEqual([{ chunk: `${'x'.repeat(12)}\n${'y'.repeat(5)}\n`, reason: 'manual' }])
    expect(coalescer.stats.pendingChars).toBe(10)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[1]).toEqual({ chunk: 'z'.repeat(10), reason: 'manual' })
    expect(flushes.map((item) => item.chunk).join('')).toBe(text)
    expect(coalescer.flush()).toBe(false)
  })

  it('换行早于 60% 下限时退回 limit 切片', () => {
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      maxCharsPerFlush: 10,
      schedule: () => {
        throw new Error('manual mode must not schedule')
      },
      cancel: () => {},
      now: () => 0,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    const text = 'ab\ncdefghijk'
    coalescer.push(text)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[0]).toEqual({ chunk: 'ab\ncdefghi', reason: 'manual' })
    expect(coalescer.stats.pendingChars).toBe(2)
    expect(coalescer.flush(true)).toBe(true)
    expect(flushes.map((item) => item.chunk).join('')).toBe(text)
  })

  it('无换行时在 UTF-16 高代理处 cut++，不拆开 emoji 代理对', () => {
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      maxCharsPerFlush: 10,
      schedule: () => {
        throw new Error('manual mode must not schedule')
      },
      cancel: () => {},
      now: () => 0,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    const prefix = 'abcdefghi'
    const emoji = '\u{1f600}'
    const suffix = 'jklmnopqrs'
    const text = `${prefix}${emoji}${suffix}`
    coalescer.push(text)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[0]).toEqual({ chunk: `${prefix}${emoji}`, reason: 'manual' })
    expect(flushes[0]!.chunk).toHaveLength(11)
    expect(coalescer.stats.pendingChars).toBe(suffix.length)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[1]).toEqual({ chunk: suffix, reason: 'manual' })
    expect(flushes.map((item) => item.chunk).join('')).toBe(text)
  })

  it('多轮预算帧自动续排并标记 budget，拼接无损', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 10,
      maxCharsPerFlush: 6,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    const text = 'abcdefghijklmno'
    coalescer.push(text.slice(0, 5))
    coalescer.push(text.slice(5))
    expect(coalescer.stats.pendingChars).toBe(15)

    clock.advance(10)
    expect(flushes).toEqual([{ chunk: 'abcdef', reason: 'interval' }])
    expect(coalescer.stats.pendingChars).toBe(9)

    clock.advance(10)
    expect(flushes[1]).toEqual({ chunk: 'ghijkl', reason: 'budget' })
    expect(coalescer.stats.pendingChars).toBe(3)

    clock.advance(10)
    expect(flushes[2]).toEqual({ chunk: 'mno', reason: 'budget' })
    expect(flushes.map((item) => item.chunk).join('')).toBe(text)
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(coalescer.stats.flushCount).toBe(3)
    expect(clock.activeCount()).toBe(0)

    clock.advance(50)
    expect(flushes).toHaveLength(3)
  })

  it('定时模式下 flush() 的剩余链标记 budget，排空后取消挂起定时器', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 10,
      maxCharsPerFlush: 4,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    coalescer.push('abcdefgh')
    expect(clock.activeCount()).toBe(1)
    expect(coalescer.flush()).toBe(true)
    expect(flushes).toEqual([{ chunk: 'abcd', reason: 'manual' }])
    expect(coalescer.stats.pendingChars).toBe(4)
    clock.advance(10)
    expect(flushes[1]).toEqual({ chunk: 'efgh', reason: 'budget' })
    expect(clock.activeCount()).toBe(0)

    coalescer.push('ijklm')
    expect(clock.activeCount()).toBe(1)
    expect(coalescer.flush(true)).toBe(true)
    expect(flushes[2]).toEqual({ chunk: 'ijklm', reason: 'manual' })
    expect(clock.activeCount()).toBe(0)
    clock.advance(100)
    expect(flushes).toHaveLength(3)
  })

  it('flush(forceAll=true) 一次清空剩余，maxCharsPerFlush 为 0 或 Infinity 不切片', () => {
    for (const maxCharsPerFlush of [0, Infinity]) {
      const flushes: FlushRecord[] = []
      const coalescer = createStreamCoalescer({
        mode: 'manual',
        maxCharsPerFlush,
        schedule: () => {
          throw new Error('manual mode must not schedule')
        },
        cancel: () => {},
        now: () => 0,
        onFlush(chunk, reason) {
          flushes.push({ chunk, reason })
        },
      })
      const text = 'a'.repeat(5000)
      coalescer.push(text)
      expect(coalescer.flush()).toBe(true)
      expect(flushes).toEqual([{ chunk: text, reason: 'manual' }])
      expect(coalescer.flush()).toBe(false)
    }

    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      maxCharsPerFlush: 4,
      schedule: () => {
        throw new Error('manual mode must not schedule')
      },
      cancel: () => {},
      now: () => 0,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })
    coalescer.push('abcdefghij')
    expect(coalescer.flush()).toBe(true)
    expect(flushes[0]).toEqual({ chunk: 'abcd', reason: 'manual' })
    expect(coalescer.flush(true)).toBe(true)
    expect(flushes[1]).toEqual({ chunk: 'efghij', reason: 'manual' })
    expect(flushes).toHaveLength(2)
    expect(coalescer.stats.pendingChars).toBe(0)
  })

  it('pause 期间攒批不调度，resume 立即按预算逐帧追平且无损', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 10,
      maxCharsPerFlush: 8,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    coalescer.push('ab')
    expect(clock.activeCount()).toBe(1)
    coalescer.pause()
    expect(clock.activeCount()).toBe(0)
    clock.advance(100)
    expect(flushes).toEqual([])

    const parts = ['cdefghij', 'klmnopqr', 'stuvwxyz', '01234567']
    for (const part of parts) coalescer.push(part)
    clock.advance(100)
    expect(flushes).toEqual([])
    expect(coalescer.stats.pendingChars).toBe(34)
    expect(coalescer.stats.pushedChars).toBe(34)
    expect(coalescer.stats.pushedChunks).toBe(5)
    expect(clock.activeCount()).toBe(0)

    const delayCountBefore = clock.delays.length
    coalescer.resume()
    expect(clock.activeCount()).toBe(1)
    expect(clock.delays[delayCountBefore]).toBe(0)
    clock.advance(0)
    expect(flushes).toHaveLength(1)
    expect(flushes[0]).toEqual({ chunk: 'abcdefgh', reason: 'budget' })
    expect(coalescer.stats.pendingChars).toBe(26)

    for (let i = 0; i < 10 && coalescer.stats.pendingChars > 0; i++) {
      clock.advance(10)
    }
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(flushes.map((item) => item.chunk).join('')).toBe(`ab${parts.join('')}`)
    expect(flushes.slice(1).every((item) => item.reason === 'budget')).toBe(true)
    expect(flushes.length).toBeGreaterThan(1)
    expect(clock.activeCount()).toBe(0)
  })

  it('end(true) 立即排空全部残余并仅触发一次 onEnd', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    let ends = 0
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 20,
      maxCharsPerFlush: 4,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
      onEnd() {
        ends++
      },
    })

    coalescer.push('hello ')
    coalescer.push('world')
    expect(clock.activeCount()).toBe(1)
    coalescer.end(true)
    expect(flushes).toEqual([{ chunk: 'hello world', reason: 'end' }])
    expect(ends).toBe(1)
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(coalescer.stats.flushCount).toBe(1)
    expect(clock.activeCount()).toBe(0)

    clock.advance(100)
    expect(flushes).toHaveLength(1)
    expect(ends).toBe(1)

    const beforePush = coalescer.stats
    coalescer.push('ignored')
    coalescer.end(true)
    coalescer.end(false)
    expect(flushes).toHaveLength(1)
    expect(ends).toBe(1)
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(coalescer.stats.pushedChars).toBe(beforePush.pushedChars)
    expect(coalescer.stats.pushedChunks).toBe(beforePush.pushedChunks)

    let emptyEnds = 0
    const empty = createStreamCoalescer({
      mode: 'manual',
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush() {},
      onEnd() {
        emptyEnds++
      },
    })
    empty.end()
    empty.end()
    expect(emptyEnds).toBe(1)
  })

  it('end(false) 按预算与节拍渐次吐完，全部刷完后仅触发一次 onEnd', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    let ends = 0
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 10,
      maxCharsPerFlush: 5,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
      onEnd() {
        ends++
      },
    })

    const text = 'abcdefghijkl'
    coalescer.push(text)
    expect(clock.activeCount()).toBe(1)
    coalescer.end(false)
    expect(flushes).toEqual([])
    expect(ends).toBe(0)
    coalescer.push('ignored')
    expect(coalescer.stats.pendingChars).toBe(12)

    clock.advance(10)
    expect(flushes).toEqual([{ chunk: 'abcde', reason: 'end' }])
    expect(ends).toBe(0)
    expect(coalescer.stats.pendingChars).toBe(7)
    expect(clock.activeCount()).toBe(1)

    clock.advance(10)
    expect(flushes[1]).toEqual({ chunk: 'fghij', reason: 'end' })
    expect(ends).toBe(0)
    expect(coalescer.stats.pendingChars).toBe(2)

    clock.advance(10)
    expect(flushes[2]).toEqual({ chunk: 'kl', reason: 'end' })
    expect(ends).toBe(1)
    expect(coalescer.stats.pendingChars).toBe(0)
    expect(clock.activeCount()).toBe(0)

    clock.advance(100)
    expect(flushes).toHaveLength(3)
    expect(ends).toBe(1)
    expect(flushes.map((item) => item.chunk).join('')).toBe(text)
    expect(flushes.every((item) => item.reason === 'end')).toBe(true)

    let emptyEnds = 0
    const empty = createStreamCoalescer({
      mode: 'manual',
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush() {},
      onEnd() {
        emptyEnds++
      },
    })
    empty.end(false)
    expect(emptyEnds).toBe(1)
    empty.end(false)
    expect(emptyEnds).toBe(1)
  })

  it('manual 模式仅在 flush/end 时触发，空分片被忽略', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    let ends = 0
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
      onEnd() {
        ends++
      },
    })

    coalescer.push('')
    expect(coalescer.stats.pushedChunks).toBe(0)
    expect(coalescer.stats.pushedChars).toBe(0)
    coalescer.push('hello')
    clock.advance(1000)
    expect(flushes).toEqual([])
    expect(clock.delays).toEqual([])
    expect(coalescer.stats.pendingChars).toBe(5)

    expect(coalescer.flush()).toBe(true)
    expect(flushes).toEqual([{ chunk: 'hello', reason: 'manual' }])
    expect(coalescer.flush()).toBe(false)
    expect(coalescer.stats.flushCount).toBe(1)

    coalescer.push('world')
    coalescer.end()
    expect(flushes[1]).toEqual({ chunk: 'world', reason: 'end' })
    expect(ends).toBe(1)
    expect(coalescer.stats.flushCount).toBe(2)
  })

  it('reset 清空队列与统计、取消定时器且不触发 onEnd，可重新使用', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    let ends = 0
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 20,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
      onEnd() {
        ends++
      },
    })

    coalescer.push('abc')
    clock.advance(20)
    coalescer.push('def')
    expect(coalescer.stats.pushedChars).toBe(6)
    expect(coalescer.stats.flushCount).toBe(1)
    expect(coalescer.stats.pendingChars).toBe(3)
    expect(clock.activeCount()).toBe(1)

    coalescer.reset()
    expect(ends).toBe(0)
    expect(clock.activeCount()).toBe(0)
    expect(coalescer.stats).toEqual({
      pushedChunks: 0,
      pushedChars: 0,
      flushCount: 0,
      pendingChars: 0,
      currentIntervalMs: 20,
      charsPerSecond: 0,
    })

    clock.advance(100)
    expect(flushes).toEqual([{ chunk: 'abc', reason: 'interval' }])
    expect(ends).toBe(0)

    coalescer.push('new')
    clock.advance(20)
    expect(flushes[1]).toEqual({ chunk: 'new', reason: 'interval' })

    coalescer.end(true)
    expect(ends).toBe(1)
    coalescer.reset()
    expect(ends).toBe(1)

    coalescer.push('again')
    clock.advance(20)
    expect(flushes[2]).toEqual({ chunk: 'again', reason: 'interval' })
  })

  it('configure 动态切换模式/间隔/预算并重新安排或取消定时器', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 16,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
      },
    })

    coalescer.push('a')
    expect(coalescer.stats.currentIntervalMs).toBe(16)
    expect(clock.delays).toEqual([16])
    coalescer.configure({ intervalMs: 100 })
    expect(coalescer.stats.currentIntervalMs).toBe(100)
    expect(clock.activeCount()).toBe(1)
    expect(clock.delays).toEqual([16, 100])
    clock.advance(99)
    expect(flushes).toEqual([])
    clock.advance(1)
    expect(flushes).toEqual([{ chunk: 'a', reason: 'interval' }])

    coalescer.push('b')
    expect(clock.activeCount()).toBe(1)
    coalescer.configure({ mode: 'manual' })
    expect(clock.activeCount()).toBe(0)
    expect(coalescer.stats.currentIntervalMs).toBe(100)
    const delayCount = clock.delays.length
    clock.advance(200)
    expect(flushes).toHaveLength(1)

    coalescer.push('c')
    expect(clock.activeCount()).toBe(0)
    expect(clock.delays.length).toBe(delayCount)
    expect(coalescer.stats.pendingChars).toBe(2)

    coalescer.configure({ maxCharsPerFlush: 1 })
    expect(clock.activeCount()).toBe(0)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[1]).toEqual({ chunk: 'b', reason: 'manual' })
    expect(coalescer.flush(true)).toBe(true)
    expect(flushes[2]).toEqual({ chunk: 'c', reason: 'manual' })

    coalescer.push('de')
    expect(coalescer.stats.pendingChars).toBe(2)
    coalescer.configure({ mode: 'fixed', intervalMs: 25 })
    expect(coalescer.stats.currentIntervalMs).toBe(25)
    expect(clock.activeCount()).toBe(1)
    expect(clock.delays.at(-1)).toBe(25)
    clock.advance(25)
    expect(flushes[3]).toEqual({ chunk: 'd', reason: 'interval' })
    expect(coalescer.stats.pendingChars).toBe(1)
    clock.advance(25)
    expect(flushes[4]).toEqual({ chunk: 'e', reason: 'budget' })
    expect(clock.activeCount()).toBe(0)

    coalescer.configure({ mode: 'adaptive', minIntervalMs: 10, maxIntervalMs: 30 })
    expect(coalescer.stats.currentIntervalMs).toBe(10)
    coalescer.push('f')
    expect(clock.delays.at(-1)).toBe(10)
    clock.advance(10)
    expect(flushes.at(-1)).toEqual({ chunk: 'f', reason: 'interval' })
  })

  it('重入保护：onFlush 内 push 不丢数据且不重复调度', () => {
    const clock = createFakeClock()
    const flushes: FlushRecord[] = []
    let first = true
    const coalescer = createStreamCoalescer({
      mode: 'fixed',
      intervalMs: 10,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
        if (first) {
          first = false
          coalescer.push('tail')
        }
      },
    })

    coalescer.push('head')
    expect(clock.activeCount()).toBe(1)
    clock.advance(10)
    expect(flushes).toEqual([{ chunk: 'head', reason: 'interval' }])
    expect(coalescer.stats.pendingChars).toBe(4)
    expect(clock.activeCount()).toBe(1)
    expect(clock.delays).toEqual([10, 10])

    clock.advance(10)
    expect(flushes).toEqual([
      { chunk: 'head', reason: 'interval' },
      { chunk: 'tail', reason: 'interval' },
    ])
    expect(coalescer.stats.flushCount).toBe(2)
    expect(clock.activeCount()).toBe(0)
  })

  it('重入保护：onFlush 内 flush 按序排空剩余预算且无重复', () => {
    const flushes: FlushRecord[] = []
    let nested = false
    const coalescer = createStreamCoalescer({
      mode: 'manual',
      maxCharsPerFlush: 4,
      schedule: () => {
        throw new Error('manual mode must not schedule')
      },
      cancel: () => {},
      now: () => 0,
      onFlush(chunk, reason) {
        flushes.push({ chunk, reason })
        if (!nested) {
          nested = true
          expect(coalescer.flush()).toBe(true)
        }
      },
    })

    coalescer.push('abcdefghij')
    expect(coalescer.flush()).toBe(true)
    expect(flushes).toEqual([
      { chunk: 'abcd', reason: 'manual' },
      { chunk: 'efgh', reason: 'manual' },
    ])
    expect(coalescer.stats.pendingChars).toBe(2)
    expect(coalescer.flush()).toBe(true)
    expect(flushes[2]).toEqual({ chunk: 'ij', reason: 'manual' })
    expect(flushes.map((item) => item.chunk).join('')).toBe('abcdefghij')
  })

  it('configure 支持热更新 highThroughputCps 并重新计算自适应间隔', () => {
    const clock = createFakeClock()
    const coalescer = createStreamCoalescer({
      mode: 'adaptive',
      minIntervalMs: 16,
      maxIntervalMs: 60,
      highThroughputCps: 2000,
      schedule: clock.schedule,
      cancel: clock.cancel,
      now: clock.now,
      onFlush() {},
    })

    coalescer.push('a'.repeat(100))
    clock.advance(100)
    coalescer.push('b'.repeat(100))
    // 吞吐约 1000 cps，低于 2000 * 0.6 = 1200，维持 minIntervalMs
    expect(coalescer.stats.currentIntervalMs).toBe(16)

    // 下调阈值至 500 cps：EWMA 约 393 cps 落在 [300, 500] 插值区间内
    coalescer.configure({ highThroughputCps: 500 })
    expect(coalescer.stats.currentIntervalMs).toBeGreaterThan(16)
    expect(coalescer.stats.currentIntervalMs).toBeLessThan(60)

    // 继续下调阈值至 300 cps，低于当前 EWMA 吞吐，直接升档至 maxIntervalMs
    coalescer.configure({ highThroughputCps: 300 })
    expect(coalescer.stats.currentIntervalMs).toBe(60)
  })
})
