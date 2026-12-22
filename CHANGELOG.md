# Changelog

## 0.1.1 (2026-12-22)

### 修复

- 修正 npm 包名与 GitHub 仓库名误拼写为 `smoth-mark` 的问题，统一更正为 `smooth-mark`：安装由 `npm install smoth-mark` 改为 `npm install smooth-mark`，导入由 `from 'smoth-mark'` 改为 `from 'smooth-mark'`，旧包 `smoth-mark` 已弃用。

## 0.1.0 (2026-12-22)

### 新增

- 新增流式 Markdown 引擎 `createMarkdownEngine`：逐片增量解析，闭合块冻结，节点暴露稳定 `id`、`version` 与 `closed`，并输出结构化 `StreamPatch` 与单调递增的 `revision`。
- 新增一次性全量解析 `parseMarkdown`，不承担流式调度与节点对账开销，全部节点直接闭合。
- 新增共享渲染器 `createMarkdownRenderer`，支持按节点类型分发、`fallback`、`combine`、按节点版本缓存，以及 `render` / `renderNode` / `renderToString` 出口。
- 新增零分配单遍事件流 `createMarkdownStream`，导出 `StreamToken` 与 `StreamAttr`，可选 `block` 钩子通知顶层块开闭的原始输入偏移。
- 新增平台无关合批调度器 `createStreamCoalescer`，支持 `adaptive` / `fixed` / `manual` 模式、UTF-16 安全切片、暂停恢复与运行时 `configure`（含 `highThroughputCps` 热更新）。
- 新增可选语法扩展：`gfm(options)`（可分别开关表格、任务列表、删除线与自动链接）、`math(options)`、`html()` 与自定义块级容器 `container(rule)`。
- 支持 `inlineUnclosed: 'optimistic'` 未闭合行内语法补全与 `decodeEntity` 实体解码钩子。
- 零运行时依赖，产出纯 ESM 与类型声明，配合 `sideEffects: false` 支持按需 tree-shaking。
