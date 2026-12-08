/** 流式解析中的节点重算统计，供测试断言冻结行为。 */
export interface StreamStats {
  /** 被重算（新建或版本递增）的节点数。 */
  reparsedNodeCount: number
  /** 新建节点数。 */
  createdNodeCount: number
  /** `parseTail` 完整重解析的次数，供测试断言快路径复杂度。 */
  reparseCount: number
  /** 流式过程中 `parseBlocks` 产出的节点总数（递归计数），供测试断言解析复杂度。 */
  parsedNodeCount: number
}

const statsRegistry = new WeakMap<object, StreamStats>()

/** 把统计对象绑定到公开引擎实例，仅用于内部测试读取。 */
export function bindStreamStats(owner: object, stats: StreamStats): void {
  statsRegistry.set(owner, stats)
}

/** 读取引擎对应的流式统计；未绑定时返回 undefined。 */
export function readStreamStats(owner: object): StreamStats | undefined {
  return statsRegistry.get(owner)
}
