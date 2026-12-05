/** 基准脚本运行于 Bun / Node；ES2022 lib 不含全局 console 类型。 */
declare const console: {
  log(...data: unknown[]): void
}
