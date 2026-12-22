# 项目

`smooth-mark` 是面向前端应用和渲染适配器的 TypeScript Markdown 引擎。它支持流式追加和一次性全量解析，输出节点树，由调用方提供渲染函数。

- 类别：前端库（代码）
- 单包仓库，唯一公开入口为 [src/index.ts](../../src/index.ts)。`createMarkdownEngine` 专注流式节点树与补丁产出，`createMarkdownStream` 提供底层零分配事件流，`parseMarkdown` 解析完整文档，`createMarkdownRenderer` 供流式与全量节点树共用。
- [demo/](../../demo/) 提供浏览器示例，[tests/](../../tests/) 存放单元测试，[benchmarks/](../../benchmarks/) 存放性能基准。参见[模块与依赖](CODE-MAP.md)和[测试命令](DEV-STANDARDS.md#测试)。
