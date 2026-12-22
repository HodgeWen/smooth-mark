import { describe, expect, it } from 'vite-plus/test'
import * as root from '../src/index'

describe('根入口导出', () => {
  it('根入口同时导出两种形态、共享渲染与全部可选语法工厂', () => {
    expect(Object.keys(root).sort()).toEqual([
      'StreamAttr',
      'StreamToken',
      'container',
      'createMarkdownEngine',
      'createMarkdownRenderer',
      'createMarkdownStream',
      'createStreamCoalescer',
      'gfm',
      'html',
      'math',
      'parseMarkdown',
    ])
  })

  it('可选语法工厂保持函数导出', () => {
    expect(typeof root.gfm).toBe('function')
    expect(typeof root.math).toBe('function')
    expect(typeof root.html).toBe('function')
    expect(typeof root.container).toBe('function')
  })

  it('导入根入口不会自动启用可选语法', () => {
    const engine = root.createMarkdownEngine()
    const renderer = root.createMarkdownRenderer<string>({
      renderer: { text: (node) => node.value },
    })
    engine.write(
      '| a | b |\n| - | - |\n| 1 | 2 |\n\n$$x$$\n\n::: note\nbody\n:::\n\n<div>x</div>\n',
    )
    engine.end()

    expect(renderer.render(engine.nodes)).toEqual([
      '| a | b |\n| - | - |\n| 1 | 2 |',
      '$$x$$',
      '::: note\nbody\n:::',
      '<div>x</div>',
    ])
  })
})
