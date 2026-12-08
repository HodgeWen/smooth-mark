import { container, createMarkdownEngine, gfm, html, math } from '../src/index'
import { readStreamStats } from '../src/stream'
import { freezeScenarios } from './documents'
import { formatDuration, median, now } from './timing'

const SMALL_UNITS = 20
const LARGE_UNITS = 1200
const WARMUP_WRITES = 8
const APPEND_WRITES = 200
const APPEND_CHUNK = 'step\n\n'

interface FreezeResult {
  readonly reparsedPerWrite: number
  readonly writeP50: number
}

/**
 * 构造已闭合的长块，再连续追加独立短段落并统计每次 write 的重算节点数与耗时。
 * 已闭合前缀不应参与重解析，因此不同已闭合长度下的指标应当一致。
 */
function measureFreeze(units: number, build: (units: number) => string): FreezeResult {
  const engine = createMarkdownEngine({ extensions: [gfm(), math(), html(), container()] })
  engine.write(build(units))
  for (let index = 0; index < WARMUP_WRITES; index++) engine.write(APPEND_CHUNK)
  const stats = readStreamStats(engine)
  if (stats === undefined) throw new Error('流式统计未绑定到引擎')

  const before = stats.reparsedNodeCount
  const samples: number[] = []
  for (let index = 0; index < APPEND_WRITES; index++) {
    const start = now()
    engine.write(APPEND_CHUNK)
    samples.push(now() - start)
  }
  return {
    reparsedPerWrite: (stats.reparsedNodeCount - before) / APPEND_WRITES,
    writeP50: median(samples),
  }
}

/** 运行长思考块、长列表、长引用冻结场景，返回重算节点数恒定且 p50 耗时比达标的场景是否全部通过。 */
export function runFreezeBenchmark(): boolean {
  console.log('\n## 闭合后单次 write 开销')
  console.log('')
  let passed = true
  for (const scenario of freezeScenarios) {
    const small = measureFreeze(SMALL_UNITS, scenario.build)
    const large = measureFreeze(LARGE_UNITS, scenario.build)
    const stable = small.reparsedPerWrite === large.reparsedPerWrite
    const ratio = large.writeP50 / small.writeP50
    const inBudget = stable && ratio <= 3
    passed = passed && inBudget
    const ratioText = small.writeP50 === 0 ? '∞' : ratio.toFixed(2)
    console.log(
      `- ${scenario.name}：${SMALL_UNITS} → ${LARGE_UNITS} 个已闭合单元；` +
        `每次重算 ${formatCount(small.reparsedPerWrite)} → ${formatCount(large.reparsedPerWrite)} 个节点；` +
        `p50 ${formatDuration(small.writeP50)} → ${formatDuration(large.writeP50)}（耗时比 ${ratioText}×）；` +
        `${inBudget ? 'PASS' : 'FAIL'}`,
    )
  }
  console.log('')
  console.log(`冻结复杂度（重算节点数恒定且 p50 耗时比 ≤ 3）：${passed ? 'PASS' : 'FAIL'}`)
  return passed
}

function formatCount(value: number): string {
  return Number.isInteger(value) ? `${value}` : value.toFixed(2)
}
