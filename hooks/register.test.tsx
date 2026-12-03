import { expect, test } from 'claude-code/testing'

import { artOf, codeOf, htmlOf, labelOf, nextColor, splitBlocks, tableOf, tsvOf } from './register'

const REPLY = {
  plugin: 'reply-bookmark',
  surface: 'terminal',
  component: 'AssistantMessage',
  requestId: 'r1',
  props: { text: 'intro\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\noutro', isFirstOfReply: true },
} as const

const PANE = {
  plugin: 'reply-bookmark',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'bookmarks',
  props: { title: 'Bookmarks', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('a reply splits on blank lines, a fence kept whole', async () => {
  expect(splitBlocks('one\n\ntwo\nmore\n\n```js\na\n\nb\n```\n')).toEqual(['one', 'two\nmore', '```js\na\n\nb\n```'])
  expect(splitBlocks('\n\n')).toEqual([])
  // A fence of another kind, or a shorter one, inside a fence does not close it.
  expect(splitBlocks('````md\n```\n\n~~~\n````\n\nafter')).toEqual(['````md\n```\n\n~~~\n````', 'after'])
  // A label is cut by cells: a CJK character takes two.
  expect(labelOf('表'.repeat(40))).toBe('表'.repeat(15))
  expect(labelOf('| a | b |\n| - | - |')).toBe('| a | b | | - | - |')
})

test('a fenced block gives its source to copy, any other block gives none', async () => {
  expect(codeOf('```js\na\n\nb\n```')).toBe('a\n\nb')
  expect(codeOf('````md\n```\nx\n```\n````')).toBe('```\nx\n```')
  expect(codeOf('```\nopen')).toBe('open')
  expect(codeOf('plain `code` text')).toBeUndefined()
})

test('a table block gives its cells, and from them the art, the html and the tab text', async () => {
  const table = tableOf('| name | n |\n| :- | -: |\n| **表** | 1 |\n| [b](http://x) |')!
  expect(table).toEqual({ rows: [['name', 'n'], ['表', '1'], ['b', '']], align: ['left', 'right'] })
  expect(artOf(table)).toBe(['```', '┌──────┬───┐', '│ name │ n │', '├──────┼───┤', '│ 表   │ 1 │', '├──────┼───┤', '│ b    │   │', '└──────┴───┘', '```'].join('\n'))
  expect(tsvOf(table)).toBe('name\tn\n表\t1\nb\t')
  expect(htmlOf(tableOf('| a<b |\n| - |\n| 1 |')!)).toBe('<table><thead><tr><th style="text-align: left">a&lt;b</th></tr></thead><tbody><tr><td style="text-align: left">1</td></tr></tbody></table>')
  expect(tableOf('a title\n---')).toBeUndefined()
  expect(tableOf('plain | text')).toBeUndefined()
})

test('a new bookmark takes a color no bookmark wears', async () => {
  const mark = (color: string) => ({ key: color, requestId: 'r', index: 0, label: '', color })
  expect(nextColor([])).toBe('yellow')
  // The first of three was removed: the free color is taken, not the one a count would give.
  expect(nextColor([mark('cyan'), mark('magenta')])).toBe('yellow')
})

// No prismantis is loaded here, so this is also the path of a machine without it.
test('a click on a block star bookmarks the block, a click on its list star removes it', async $ => {
  const reply = await $.ui.mount(REPLY)
  // The copy buttons stand in for prismantis's own, so without prismantis the table has none.
  expect(await reply.find({ type: 'Button', key: 'md:b:r1:1' })).toBeUndefined()
  await reply.press({ key: 'press:b:r1:1' })

  const pane = await $.ui.mount(PANE)
  expect((await pane.find({ type: 'Button', key: 'jump:b:r1:1' }))?.text).toBe('| a | b | | - | - | | 1 | 2 |')

  await pane.press({ key: 'drop:b:r1:1' })
  expect(await pane.find({ type: 'Button', key: 'jump:b:r1:1' })).toBeUndefined()
  await pane.unmount()
  await reply.unmount()
})
