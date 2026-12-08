import type { BlockNode } from '../model'
import type { ScanState } from './state'

/**
 * 容器块各子块首行的起点，与 `children` 平行。流式引擎据此跳过已闭合的子块。
 *
 * 普通解析里是解析源码坐标；被流式引擎续解析的活跃块则是相对块真实起点的偏移，
 * 并在续解析往返中原地覆写（可变），避免每轮复制数组。
 */
export interface BlockBounds {
  readonly childStarts: number[]
}

/**
 * 续解析提示：`from` 之前的子块已闭合且不再变化，直接复用旧节点，只从 `from` 开始重新解析。
 *
 * `childStarts` 是旧节点 bounds 持有的那个数组（可变）：下标 `[0, from)` 是相对块真实
 * 起点的有效前缀坐标，保持不动；`from` 及以后由解析器用真实坐标原地覆写，最终截断到
 * 新的子块数并挂回新节点。续解析源码是 `opening + 窗口文本`，源码内扫描到的子块起点
 * 加 `shift` 即真实偏移：`真实 = 源码坐标 − opening.length + offset`。
 */
export interface BlockResume {
  /** 上一轮解析出的旧块；`from` 之前的子块被复用。 */
  readonly node: BlockNode
  /** 旧块各子块首行相对块真实起点的偏移，与 `node.children` 平行；解析器会原地改写。 */
  readonly childStarts: number[]
  /** 第一个需要重新解析的子块下标。 */
  readonly from: number
  /** 续解析源码坐标到真实偏移的平移量。 */
  readonly shift: number
}

const bounds = new WeakMap<BlockNode, number[]>()

export function setBlockBounds(node: BlockNode, childStarts: number[]): void {
  bounds.set(node, childStarts)
}

export function getBlockBounds(node: BlockNode): BlockBounds | undefined {
  const childStarts = bounds.get(node)
  return childStarts === undefined ? undefined : { childStarts }
}

/**
 * 取出并清空本层待消费的提示；仅当旧块类型与 `type` 一致时返回，否则返回 null。
 *
 * 泛型 `T` 由调用方以旧块的节点类型实例化，运行时已按 `type` 校验，据此收窄 `node`。
 */
export function takeBlockResume<T extends BlockNode>(
  state: ScanState,
  type: T['type'],
): (BlockResume & { node: T }) | null {
  const resume = state.resume
  state.resume = null
  if (resume === null || resume.node.type !== type) return null
  return resume as BlockResume & { node: T }
}

/**
 * 把内层扫描交出的子块起点（内层源码偏移）换算为外层行起点。
 *
 * 内层第 i 行起始于前各行长度加换行符的累加，子块起点落在哪一行就取该行的外层起点；
 * `outerStarts` 与 `innerLines` 平行，记录各行在外层源码中的起点。
 */
export function mapChildStarts(
  innerStarts: readonly number[],
  innerLines: readonly string[],
  outerStarts: readonly number[],
): number[] {
  const starts: number[] = []
  let offset = 0
  let index = 0
  for (const innerStart of innerStarts) {
    while (index + 1 < innerLines.length && innerStart >= offset + innerLines[index].length + 1) {
      offset += innerLines[index].length + 1
      index++
    }
    starts.push(outerStarts[index])
  }
  return starts
}
