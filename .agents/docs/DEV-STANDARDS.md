# 开发规范

## 命名

- 文件与目录：使用 `kebab-case`；单元测试文件 `<name>.test.ts`，性能基准文件 `<name>.bench.ts`。
- 代码符号：变量与函数使用 `camelCase`，类型、接口与类使用 `PascalCase`，常量按语义使用 `camelCase` 或 `UPPER_SNAKE_CASE`。

## 目录与代码结构

- 基础公开 API 与公开类型经 `src/index.ts` 导出；可选语法实现位于 `src/gfm/`、`src/math/`、`src/html/`、`src/container/`，工厂统一从根入口导出，由消费者 bundler tree-shaking 移除未使用实现。
- 核心源码按 `src/stream/`、`src/parser/`、`src/model/` 分层组织；测试置于 `tests/`，性能基准置于 `benchmarks/`。

## 代码风格

- Lint、格式化与类型检查统一由 `vite-plus`（`vp check` / `vp lint` / `vp fmt`）执行，规则以 `vite.config.ts` 为准，不在本文复述工具规则。
- 注释仅在必要时编写（说明意图、权衡、不变量或非显而易见的算法边界），优先让代码自解释；内部注释使用中文，公开 API 的 JSDoc 可使用中文或英文。

## 测试

- 核心解析逻辑、流式状态机改动及 Bug 修复必须补充单元测试；测试统一从 `vite-plus/test` 引入用例与断言 API。

- 局部验证：`bunx vp test <file>`
- 全量：`bunx vp check && bunx vp test`（默认只在 CI / 收口阶段跑）

## 版本与发布

- 遵循 SemVer：`0.x` 阶段允许快速迭代与破坏性 API 调整；进入 `1.0` 后稳定公开 API。
- 仅发布纯 ESM 产物与 `.d.ts` 类型声明；目标兼容基线为 ES2022+、现代浏览器、Node 20+ 与 Bun。

## 明确禁止

- 禁止引入任何运行时外部依赖（`package.json` 的 `dependencies` 保持为空）。
- 禁止内置渲染实现，禁止耦合 DOM 或任何 UI 框架 API。
- 禁止在热路径引入无必要的正则回溯或高频临时对象分配。
