/**
 * 模拟真实 AI 回复流的测试语料与确定性 SSE token 分片器。
 * 用于浏览器端实景解析与输出对比，不包含外链图片或 <script> 标签。
 */

const textEncoder = new TextEncoder()

function utf8Bytes(text) {
  return textEncoder.encode(text).length
}

const INTRO = `# 高并发 AI 流式对话网关架构诊断与优化方案

::: thinking
用户反馈在高峰期（并发 8,000+ SSE 长连接）下，前端渲染长篇技术回复时出现明显掉帧、表格闪烁与尾部延迟飙升。

我需要从以下 4 个维度逐层排查并给出可落地的工程方案：
- **协议与分片层**：SSE 分片大小抖动、跨 UTF-8/UTF-16 边界与 TCP Nagle 滞后。
- **前端解析层**：逐片全量重解析在长回复下会退化为 $O(n^2)$，必须切换为增量状态机或块级冻结。
- **背压与调度层**：结合 \`requestAnimationFrame\` 合批与有界队列，把主线程单帧开销压在 \`16.7ms\` 以内。
- **可观测与灰度层**：建立 TTFT、TPOT 与渲染 P99 指标闭环，支持按租户快速回滚。
:::

**执行摘要**：通过对现网链路进行压测与火焰图采样，确认瓶颈主要集中在 *前端每片全量重建 DOM* 与 ~~无上限缓冲队列~~ 引发的垃圾回收抖动。优化后目标是将 **P99 单帧解析耗时降低 80%+**，同时保证复杂 GFM 表格、代码块、公式与 \`::: thinking\` 容器在流式过程中零跳动。详情可参考 [流式渲染设计规范](https://example.com/specs/streaming-render) 或访问状态看板 https://status.example.com/gateway 。

---

`

const CHAPTER_TEMPLATES = [
  (idx, round) => `## ${idx}. SSE 网关分片与连接治理（轮次 #${round}）

在生产环境中，LLM 推理节点通常以 2–14 字符的粒度持续吐出 token。若网关直接对每个微小分片执行 \`flush()\`，会造成大量小包与无效的 \`syscall\`；若缓冲窗口过大，又会拖高首字延迟（TTFT）。建议按 **24ms 或 32 字节** 的双阈值策略做微批合并，并在检测到段落换行或代码块围栏时提前刷新。

> 网关微批延迟上界可近似表示为 $L_{\\text{max}} = \\min(T_{\\text{flush}}, \\frac{B_{\\text{thresh}}}{r_{\\text{tok}}})$，其中 $r_{\\text{tok}}$ 为当前模型的输出速率。

### 关键配置清单

1. 连接保活与心跳
   - 每 \`15s\` 发送一次注释帧 \`: keepalive\\n\\n\`，防止四层负载均衡误杀空闲连接。
   - 禁用反向代理缓冲（\`X-Accel-Buffering: no\`），确保分片零滞留。
2. 异常断线续传
   - 为每条回复分配单调递增的 \`event_id\` 与 \`Last-Event-ID\` 游标。
   - 服务端在 Redis Stream 中保留最近 \`120s\` 的增量切片。

- [x] 关闭 Nginx proxy_buffering 与 gzip 实时压缩冲突
- [x] 在网关出口统一校验 UTF-8 完整性
- [ ] 完成 QUIC / HTTP/3 多路复用压测对照

\`\`\`ts
export interface StreamBatcherOptions {
  flushIntervalMs: number
  maxChunkBytes: number
  onFlush: (payload: string, seq: number) => void
}

export function createStreamBatcher(options: StreamBatcherOptions) {
  let buffer = ''
  let seq = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (buffer.length === 0) return
    const payload = buffer
    buffer = ''
    options.onFlush(payload, ++seq)
  }

  return {
    push(token: string) {
      buffer += token
      if (buffer.length >= options.maxChunkBytes || token.includes('\\n')) {
        flush()
        return
      }
      if (timer === null) {
        timer = setTimeout(flush, options.flushIntervalMs)
      }
    },
    end: flush,
  }
}
\`\`\`

| 指标项 | 调优前基线 | 调优后目标 |
| :--- | :---: | ---: |
| P50 首字延迟 (TTFT) | 610 ms | 280 ms |
| P99 出口小包占比 | 74.2% | 18.5% |
| 单机并发长连接 | 3,200 | 8,500 |
| ~~旧版轮询 CPU 占比~~ | 62% | **19%** |

$$
\\text{Throughput}_{\\text{eff}} = \\frac{N_{\\text{conn}} \\cdot \\bar{r}}{1 + \\frac{H_{\\text{tcp}}}{\\bar{B}}}
$$

<details>
<summary>查看 Nginx 关键参数对照（点击展开）</summary>

在边缘接入层同时启用 <kbd>HTTP/2</kbd> 与 <mark>proxy_buffering off</mark>，可显著降低长连接内存碎片，避免单机 FD 提前耗尽。

</details>

---

`,

  (idx, round) => `## ${idx}. 前端流式 Markdown 增量解析策略（轮次 #${round}）

传统的全量解析器在没有增量接口时，每次收到新分片只能将 \`buffer += chunk\` 整体重解析，并触发 \`root.innerHTML = ...\` 整树重建。当 AI 回复突破 \`20 KB\` 后，不仅总解析量呈 **二次方增长**，还会反复销毁用户的文本选区、代码复制按钮状态以及展开的 \`<details>\` 折叠面板。

::: note 架构选型提示
若场景仅要求极速直出（如纯聊天流），优先采用 **零分配事件流** 直接驱动 \`Text.appendData\`；若需在 React / Vue 中实现局部 \`memo\`、节点稳定 \`id\` 与闭合冻结，则选用 **增量节点树引擎**。
:::

### 双层增量对比要点

- **事件流层**：使用定长 \`TypedArray\` 栈与数字 token 枚举，避免在热路径频繁创建 AST 对象。
- **节点树层**：保留稳定 \`id\` / \`version\` / \`closed\` 标记，已闭合块引用永不变更。
  - 长代码块每新增一行只更新当前尾节点。
  - 表格表头与对齐方式在分隔行确认后立即定型。
- **渲染防抖**：未闭合行内标记支持 \`optimistic\` 提前补全，消除 \`**粗体**\` 与 \`\`行内代码\`\` 的闪烁。

- [x] 按顶层块 \`id\` 复用 DOM 包装容器
- [x] 仅当 \`node.version\` 递增时重刷对应块
- [ ] 对超长代码块接入增量语法高亮 Worker

\`\`\`rust
pub struct FrameBudget {
    pub limit_ms: f64,
    pub used_ms: f64,
    pub flushed_chunks: usize,
}

impl FrameBudget {
    pub fn new(limit_ms: f64) -> Self {
        Self { limit_ms, used_ms: 0.0, flushed_chunks: 0 }
    }

    pub fn can_continue(&self) -> bool {
        self.used_ms < self.limit_ms
    }

    pub fn record(&mut self, elapsed_ms: f64, count: usize) {
        self.used_ms += elapsed_ms;
        self.flushed_chunks += count;
    }
}

pub fn adaptive_batch_size(queue_len: usize, p95_ms: f64) -> usize {
    if p95_ms > 12.0 {
        return queue_len.clamp(1, 2);
    }
    if queue_len > 64 {
        return 16;
    }
    queue_len.clamp(1, 6)
}
\`\`\`

| 解析策略 | 时间复杂度 | 选区保留 | DOM 突变粒度 |
| :--- | :---: | :---: | ---: |
| 逐片全量重解析 | $O(n^2)$ | 丢失 | 整棵文档树 |
| 帧级合批全量重解析 | $O(n \\cdot f)$ | 丢失 | 整棵文档树 |
| 块级冻结节点树 | $O(n)$ | 保留 | 单个活跃块 |
| 零分配事件流直写 | $O(n)$ | 保留 | 单个文本节点 |

> 即使每帧只重解析一次，当回复持续 300 帧且全文不断拉长时，累计扫描字符数仍为 $\\sum_{k=1}^{F} k \\cdot \\Delta = \\frac{F(F+1)}{2} \\Delta$。

<details>
<summary>为什么 <mark>innerHTML</mark> 重建会导致状态丢失？</summary>

浏览器在赋值 \`element.innerHTML\` 时会销毁所有现有子树，重建全新的 DOM 节点实例。任何挂在节点上的滚动位置、复选框聚焦态、CSS 过渡动画及用户拖选范围都会在下一帧被强制清空，按 <kbd>Ctrl</kbd>+<kbd>C</kbd> 复制长文本几乎不可能完成。

</details>

---

`,

  (idx, round) => `## ${idx}. 背压、有界队列与内存回收控制（轮次 #${round}）

当用户切到后台标签页或低端移动设备出现短时卡顿时，浏览器暂停 \`requestAnimationFrame\` 回调，而 SSE 网络流仍在源源不断抵达。若客户端无上限缓存所有未渲染分片，内存占用会在数十秒内暴涨并触发频繁 Major GC。

::: thinking
评估队列溢出策略时需要区分两类内容：
1. **代码与公式**：绝不能丢弃字符，否则会导致语法损坏或语义错误。
2. **UI 刷新帧**：可以安全合并中间帧，把多次文本追加压缩成一次原子更新。
因此正确做法是保留完整字节流，同时对 **渲染通知** 执行 coalescing 合并。
:::

- [x] 将积压文本切片合并为单个批次字符串
- [x] 为后台标签页降频到 \`250ms\` 批刷
- [ ] 增加大文档（> 200 KB）虚拟滚动卸载验证

\`\`\`sql
SELECT
  date_trunc('minute', ts) AS bucket,
  percentile_cont(0.50) WITHIN GROUP (ORDER BY frame_ms) AS p50_ms,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY frame_ms) AS p95_ms,
  percentile_cont(0.99) WITHIN GROUP (ORDER BY frame_ms) AS p99_ms,
  count(*) FILTER (WHERE frame_ms > 16.7) AS dropped_frames
FROM gateway_render_metrics
WHERE env = 'prod'
  AND doc_bytes >= 24576
  AND ts >= now() - interval '6 hours'
GROUP BY 1
ORDER BY 1 DESC
LIMIT 60;
\`\`\`

| 队列水位 | 处理动作 | 预期内存开销 |
| :--- | :---: | ---: |
| < 16 KB | 正常每帧 2–6 片推进 | < 1.5 MB |
| 16–64 KB | 合并相邻纯文本切片 | 2.0–4.0 MB |
| > 64 KB | 切入高压批刷模式 | ≤ 8.0 MB |

$$
\\text{QueueWait}(t) = \\max\\left(0, \\int_0^t (\\lambda(s) - \\mu(s))\\,ds\\right)
$$

更多内存采样细节详见 [V8 Heap Profiler 指南](https://example.com/docs/v8-heap) 以及 https://example.com/benchmarks/gc-pause 。

---

`,

  (idx, round) => `## ${idx}. 边缘缓存与语义前缀复用（轮次 #${round}）

对于多轮对话与常见代码模板提问，前序 prompt 与系统指令高度重合。通过在推理集群前方部署 **KV Cache 亲和路由** 与边缘静态规则缓存，可以把重复计算的 prefill 阶段压缩到毫秒级。

### 路由分层策略

1. **L1 进程内热缓存**
   - 命中常见系统指令与短问答，直接返回流式回放。
2. **L2 集群一致性哈希**
   - 按 \`tenant_id + conversation_id\` 路由到同一推理副本，最大化 KV Cache 命中率。
3. **L3 降级回源**
   - 当热点副本队列长度超过 \`max_pending = 32\` 时，优雅溢出至相邻节点。

- [x] 上线会话级一致性哈希调度器
- [x] 采集各副本 KV Cache 命中率与驱逐次数
- [ ] 验证跨机房冷启动迁移延迟

\`\`\`yaml
routing:
  strategy: consistent_hash_with_bounded_load
  hash_keys:
    - tenant_id
    - conversation_id
  overload_factor: 1.25
  max_pending_requests: 32
cache:
  prefix_ttl_seconds: 900
  eviction_policy: lru_weighted
  metrics:
    export_interval: 10s
    labels: [region, model_tier, cache_status]
timeouts:
  connect_ms: 800
  first_token_ms: 4500
  idle_stream_ms: 20000
\`\`\`

| 缓存层级 | 命中率 | 平均 Prefill 延迟 |
| :--- | :---: | ---: |
| 无缓存直算 | 0% | 420 ms |
| L1 静态模板 | 14.3% | 24 ms |
| L2 KV 亲和路由 | 68.7% | **78 ms** |

> 一致性哈希的负载上限系数设置为 \`1.25\` 时，既能保留绝大多数前缀缓存命中，又可避免热门租户打爆单一 GPU 实例。

<details>
<summary>展开查看缓存失效排查步骤</summary>

依次检查 <mark>system_prompt 哈希</mark> 是否夹带动态时间戳、多租户 \`salt\` 是否意外泄漏、以及副本重启后的预热流量比例。可用快捷键 <kbd>G</kbd> + <kbd>C</kbd> 跳转至缓存命中率看板。

</details>

---

`,

  (idx, round) => `## ${idx}. 全链路 P99 可观测性与告警设计（轮次 #${round}）

流式系统的体验不能只看平均延迟。即使平均值仅有 \`12ms\`，只要有 1% 的帧卡顿超过 \`80ms\`，用户在高速滚动代码或阅读表格时就能感知到明显的“顿挫感”。因此必须采集 **单帧峰值耗时**、**掉帧率** 与 **DOM 突变节点数** 三项核心前端指标。

- [x] 在 Web Worker 中隔离基准采样与主线程渲染
- [x] 区分纯解析耗时、HTML 序列化耗时与真实 DOM 写入耗时
- [ ] 对接 OpenTelemetry TraceID 串联前后端分片时间戳

\`\`\`bash
#!/usr/bin/env bash
set -euo pipefail

GATEWAY_URL="\${1:-https://status.example.com/api/stream}"
CONCURRENCY="\${2:-200}"
DURATION="\${3:-60s}"

echo "开始压测: url=\${GATEWAY_URL} concurrency=\${CONCURRENCY} duration=\${DURATION}"

curl -sS -N -H "Accept: text/event-stream" \\
  -w "\\nttft=%{time_starttransfer} total=%{time_total} bytes=%{size_download}\\n" \\
  "\${GATEWAY_URL}?bench=1&mode=markdown" | head -n 40

echo "采样完成，请使用 trace_id 检索后端火焰图与前端 LongTask 报表。"
\`\`\`

| 告警级别 | 触发条件 | 响应 SLA |
| :--- | :---: | ---: |
| P0 严重 | 连续 3 分钟 TTFT P99 > 2.5s | 5 分钟 |
| P1 警告 | 前端单帧 > 16.7ms 占比 > 15% | 30 分钟 |
| P2 提示 | KV Cache 命中率环比下降 > 10% | 工作日处理 |

$$
\\text{JankRate} = \\frac{\\left|\\{f \\in \\mathcal{F} : t(f) > 16.7\\text{ ms}\\}\\right|}{|\\mathcal{F}|} \\times 100\\%
$$

::: note 指标口径约定
浏览器主线程的 \`performance.now()\` 仅用于相对趋势与同机同帧交替对照，不用于跨设备绝对数值排名；正式回归门禁应同时覆盖 **中位数耗时** 与 **2N/N 线性度**。
:::

---

`,

  (idx, round) => `## ${idx}. 灰度发布、故障演练与回滚预案（轮次 #${round}）

任何涉及核心解析器或渲染管线的升级都必须遵循渐进式发布：先在内部金丝雀环境完成 \`24h\` 零异常浸泡，再依次扩大至 \`1% → 10% → 50% → 100%\` 流量。遇到异常时优先通过配置中心秒级切回旧引擎版本，而非紧急回滚整包镜像。

### 故障演练场景矩阵

1. **半截语法断流**
   - 模拟在 \`**加粗\`、\`[链接](https://\`、\`\` \`\`\`ts \`\` 围栏中间直接触发连接重置。
   - 验证解析器正确收口所有未闭合标签，不泄漏未转义 HTML。
2. **超大单块压测**
   - 连续流式输出 1,200 行无空行代码或 500 项平铺列表。
   - 确认 \`maxChunk\` 不随文档长度线性恶化。
3. **混排嵌套极限测试**
   - 在 \`::: thinking\` 容器内交替插入引用、GFM 表格、任务列表与块级数学公式。

- [x] 通过 4–16 字符随机分片与全量解析一致性单测
- [x] 完成无外链依赖的纯离线浏览器实景对比
- [ ] 在弱网（RTT 300ms + 2% 丢包）下补充 E2E 录制

\`\`\`ts
export type RolloutStage = 'canary' | 'p1' | 'p10' | 'p50' | 'full'

export function shouldEnableFastStream(tenantId: string, stage: RolloutStage): boolean {
  const thresholds: Record<RolloutStage, number> = {
    canary: 0,
    p1: 1,
    p10: 10,
    p50: 50,
    full: 100,
  }
  let hash = 2166136261
  for (let i = 0; i < tenantId.length; i++) {
    hash ^= tenantId.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  const bucket = (hash >>> 0) % 100
  return bucket < thresholds[stage]
}
\`\`\`

| 演练项目 | 故障注入方式 | 预期降级结果 |
| :--- | :---: | ---: |
| 语法半截断开 | TCP RST | 自动闭合活跃标签 |
| 主线程长阻塞 | 注入 50ms 任务 | 自动合批追帧 |
| ~~旧版正则回溯~~ | 恶意长星号串 | **线性时间完成** |

<details>
<summary>上线前最终检查说明</summary>

确认已在控制面板切换为 <mark>HTML 源码</mark> 视图抽检过 \`<table>\`、\`<th>\`、\`<input type="checkbox">\` 与公式标签，然后按 <kbd>Esc</kbd> 或点击「重置」即可快速重新运行下一档规模。

</details>

---

`,
]

const OUTRO = `## 总结与上线检查清单

综上所述，高并发 AI 流式对话的流畅度取决于 **解析算法复杂度** 与 **DOM 更新粒度** 两个核心因素。通过将底层状态机与上层节点树分层设计，并配合帧级背压合批，可以在不牺牲 GFM、数学公式、自定义容器与原始 HTML 透传能力的前提下，稳定维持 60 FPS 的丝滑阅读体验。

- [x] **零分配事件流**（\`createMarkdownStream\`）：直写原生 DOM，适合极致吞吐场景
- [x] **增量节点树引擎**（\`createMarkdownEngine\`）：稳定 \`id\` + 闭合冻结，适合框架组件化渲染
- [x] **实景输出可核验**：支持渲染视图、HTML 源码视图与语义结构体检对照
`

/**
 * 生成模拟真实 AI 回复流的确定性 Markdown 语料（UTF-8 字节数不低于 targetBytes）。
 * @param {number} targetBytes
 */
export function createAiStreamCorpus(targetBytes) {
  const parts = [INTRO]
  let bytes = utf8Bytes(INTRO)
  let chapters = 0
  const outroBytes = utf8Bytes(OUTRO)

  while (bytes + outroBytes < targetBytes) {
    const templateIndex = chapters % CHAPTER_TEMPLATES.length
    const round = Math.floor(chapters / CHAPTER_TEMPLATES.length) + 1
    const section = CHAPTER_TEMPLATES[templateIndex](chapters + 1, round)
    parts.push(section)
    bytes += utf8Bytes(section)
    chapters++
  }

  parts.push(OUTRO)
  bytes += outroBytes
  const text = parts.join('')
  const lines = text.split('\n').length
  return {
    text,
    bytes,
    chars: text.length,
    lines,
    chapters,
    label: `${Math.round(bytes / 1024)} KB`,
  }
}

/**
 * 使用确定性 xorshift32 将文本切分为模拟 LLM SSE token 流的变长分片（2–14 字符），
 * 同时避免在 UTF-16 代理对中间切断。
 * @param {string} text
 * @param {number} [seed]
 */
export function splitAiChunks(text, seed = 20260417) {
  let state = seed | 0 || 20260417
  const nextRand = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }

  const chunks = []
  let index = 0
  const length = text.length
  while (index < length) {
    const span = 2 + (nextRand() % 13)
    let end = Math.min(length, index + span)
    if (end < length) {
      const code = text.charCodeAt(end - 1)
      // 不截断高代理项（0xD800..0xDBFF），向后扩 1 个码元保护完整 Unicode 字符。
      if (code >= 0xd800 && code <= 0xdbff) end++
    }
    chunks.push(text.slice(index, end))
    index = end
  }
  return chunks
}
