/** 基准脚本运行于 Bun；ES2022 lib 不含 console 等运行时全局类型，按需在此声明最小表面。 */
declare const console: {
  log(...data: unknown[]): void
  error(...data: unknown[]): void
}

/** 基准脚本用到的 Bun API 最小表面。 */
declare const Bun: {
  readonly version: string
  readonly argv: string[]
  readonly cwd: string
  /** 休眠指定毫秒数，用于任务间 CPU 冷却。 */
  sleep(ms: number): Promise<void>
  /** 写入文本或字节流，返回写入字节数。 */
  write(path: string, data: string | Uint8Array): Promise<number>
  file(path: string): { text(): Promise<string> }
  /** 同步执行外部命令；stdout / stderr 为字节流（运行时是 Buffer），`input` 写入子进程 stdin。 */
  spawnSync(
    command: readonly string[],
    options?: { readonly cwd?: string; readonly input?: Uint8Array },
  ): {
    readonly success: boolean
    readonly exitCode: number
    readonly stdout: Uint8Array & { toString(): string }
    readonly stderr: Uint8Array & { toString(): string }
  }
}

declare module 'node:os' {
  export function loadavg(): number[]
  export function platform(): string
  export function arch(): string
  export function cpus(): readonly { readonly model: string }[]
}
