/** 流式解析中的节点重算统计，供内部测试与基准断言冻结/复杂度行为。 */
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

/** 创建流式解析统计计数器，供内部白盒测试与基准传入 `createStream({ stats })`。 */
export function createStreamStats(): StreamStats {
  return {
    reparsedNodeCount: 0,
    createdNodeCount: 0,
    reparseCount: 0,
    parsedNodeCount: 0,
  }
}
