import { describe, expect, it } from 'vite-plus/test'
import * as base from '../src/index'
import * as full from '../src/full'
import { container } from '../src/container'
import { gfm } from '../src/gfm'
import { html } from '../src/html'
import { math } from '../src/math'

describe('语法模块入口', () => {
  it('基础入口只包含引擎，不导出可选语法工厂', () => {
    expect(Object.keys(base).sort()).toEqual(['createMarkdownEngine'])
  })

  it('可选语法从各自独立入口导出', () => {
    expect(typeof gfm).toBe('function')
    expect(typeof math).toBe('function')
    expect(typeof html).toBe('function')
    expect(typeof container).toBe('function')
  })

  it('全功能入口聚合基础引擎与全部可选语法', () => {
    expect(Object.keys(full).sort()).toEqual([
      'container',
      'createMarkdownEngine',
      'gfm',
      'html',
      'math',
    ])
  })

  it('基础入口启用的引擎不解析可选语法', () => {
    const engine = base.createMarkdownEngine<string>({
      renderer: { text: (node) => [node.value] },
    })
    engine.update(
      '| a | b |\n| - | - |\n| 1 | 2 |\n\n$$x$$\n\n::: note\nbody\n:::\n\n<div>x</div>\n',
    )

    expect(engine.render()).toEqual([
      '| a | b |\n| - | - |\n| 1 | 2 |',
      '$$x$$',
      '::: note\nbody\n:::',
      '<div>x</div>',
    ])
  })
})
