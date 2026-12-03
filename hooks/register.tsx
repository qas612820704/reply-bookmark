// A reply is redrawn one markdown block at a time, each with a star that
// bookmarks it. The bookmarks sit under the prompt (below) or in a pane beside
// the transcript (vertical); a click on one jumps back to its block.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderSurface } from 'claude-code'

import type { Mark } from '../types'

type Mode = 'below' | 'vertical' | 'off'

const PANE = 'bookmarks'
const PANE_OPTIONS = { id: PANE, title: 'Bookmarks' }
const ICON_OFF = '☆'
const ICON_ON = '★'
// Cells the star takes, left of each block: the glyph and the cell it spills into.
const GUTTER = 2
// shortcut: one dark-theme tint, read it from the theme if a light theme needs it.
const HIGHLIGHT = '#333333'
// Each new bookmark takes the next color, so a star in the list and its block's star match.
const COLORS = ['yellow', 'cyan', 'magenta', 'green', 'red', 'blue']
const LABEL_MAX = 30
const USAGE = '[below|vertical|off|clear|highlight [on|off]]'
const HELP = [
  '/bookmark below      stars in a row under the prompt (hover one for its text, click to jump)',
  '/bookmark vertical   bookmarks in a pane beside the transcript (click ★ to remove, the text to jump)',
  '/bookmark off        no stars, no list; the bookmarks are kept',
  '/bookmark clear      remove every bookmark of this session',
  '/bookmark highlight [on|off]  the tint under the pointer; with no on or off, toggle it',
].join('\n')

// Session state: gone with the session, kept across a reload of the mod.
const marks = atom({ plugin: 'reply-bookmark', key: 'marks' } as const, [], { shape: 'marks-1' })

// The engine scrolls to a whole reply, never into one. So a jump folds the
// blocks above its target: the target is then the reply's top, and the reply's
// top is what the engine can bring to the window's top. By reply: the first block shown.
const folded = new Map<string, number>()
// The block the last jump went to, tinted for a moment so the eye finds it.
let landed: string | undefined
const LANDED_MS = 2500
// The fold has to be drawn before the reply's top is where the target is.
const FOLD_MS = 150

// The first color no bookmark wears, so two bookmarks share one only past six.
export const nextColor = (list: readonly Mark[]) => COLORS.find(color => !list.some(one => one.color === color)) ?? COLORS[list.length % COLORS.length]!

// One hover group per bookmark and place: the tail of the key, which holds what tells two apart.
const scopeOf = (place: 'reply' | 'list', key: string) => `${place}:${key.slice(-56)}`

const isMode = (value: unknown): value is Mode => value === 'below' || value === 'vertical' || value === 'off'

// Top-level markdown blocks: split on blank lines, fences kept whole.
export const splitBlocks = (text: string): string[] => {
  const blocks: string[] = []
  let current: string[] = []
  // The fence that is open, as it was opened: only its own kind, as long or longer, closes it.
  let fence: string | undefined
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark && !fence) fence = mark
    else if (mark && fence && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined
    if (line.trim() === '' && !fence) {
      if (current.length) blocks.push(current.join('\n'))
      current = []
    } else {
      current.push(line)
    }
  }
  if (current.length) blocks.push(current.join('\n'))
  return blocks
}

// CJK and fullwidth characters take two cells of the terminal.
const cellsOf = (char: string) => (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(char) ? 2 : 1)

// The source of a block that is one fenced code block; undefined for any other block.
export const codeOf = (block: string): string | undefined => {
  const lines = block.split('\n')
  const open = /^\s*(`{3,}|~{3,})/.exec(lines[0] ?? '')?.[1]
  if (!open) return undefined
  const last = lines[lines.length - 1]!.trim()
  const isClosed = lines.length > 1 && last.startsWith(open) && last.replace(new RegExp(`\\${open[0]}`, 'g'), '') === ''
  return lines.slice(1, isClosed ? -1 : undefined).join('\n')
}

type Align = 'left' | 'right' | 'center'
export type Table = { rows: string[][]; align: Align[] }

// A cell as it reads: links to their text, the marks of bold, strike and code gone.
// shortcut: a single * or _ of emphasis stays; parse the inline markdown if a table needs it.
const plain = (cell: string) => cell.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '').replace(/\\\|/g, '|').trim()

// The cells of a block that is one table, the header first; undefined for any other block.
export const tableOf = (block: string): Table | undefined => {
  const lines = block.split('\n')
  const cut = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/)
  if (lines.length < 2 || !lines[0]!.includes('|') || !/^[\s|:-]*-[\s|:-]*$/.test(lines[1]!)) return undefined
  const align = cut(lines[1]!).map((mark): Align => (/^\s*:-+:\s*$/.test(mark) ? 'center' : /-:\s*$/.test(mark) ? 'right' : 'left'))
  const rows = [lines[0]!, ...lines.slice(2)].map(line => cut(line).map(plain))
  return { rows: rows.map(row => align.map((_, c) => row[c] ?? '')), align }
}

const widthOf = (text: string) => [...text].reduce((cells, char) => cells + cellsOf(char), 0)

// The table as a grid of box lines in a fence, as prismantis's "art": the header centered.
// shortcut: a cell is never wrapped, so a wide table gives wide art; prismantis wraps its own.
export const artOf = ({ rows, align }: Table) => {
  const widths = align.map((_, c) => Math.max(...rows.map(row => widthOf(row[c]!))))
  const rule = (left: string, mid: string, right: string) => left + widths.map(w => '─'.repeat(w + 2)).join(mid) + right
  const line = (row: string[], r: number) =>
    `│${row.map((cell, c) => {
      const room = widths[c]! - widthOf(cell)
      const side = r === 0 ? 'center' : align[c]!
      const left = side === 'right' ? room : side === 'center' ? Math.floor(room / 2) : 0
      return ` ${' '.repeat(left)}${cell}${' '.repeat(room - left)} │`
    }).join('')}`
  return ['```', rule('┌', '┬', '┐'), rows.map(line).join(`\n${rule('├', '┼', '┤')}\n`), rule('└', '┴', '┘'), '```'].join('\n')
}

// The table for a paste into a spreadsheet or a plain field: a tab between cells.
export const tsvOf = ({ rows }: Table) => rows.map(row => row.map(cell => (/[\t\n"]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join('\t')).join('\n')

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

export const htmlOf = ({ rows, align }: Table) => {
  const row = (cells: string[], tag: 'th' | 'td') =>
    `<tr>${cells.map((cell, c) => `<${tag} style="text-align: ${align[c]}">${cell.replace(/[&<>"]/g, char => ENTITIES[char]!)}</${tag}>`).join('')}</tr>`
  return `<table><thead>${row(rows[0]!, 'th')}</thead><tbody>${rows.slice(1).map(cells => row(cells, 'td')).join('')}</tbody></table>`
}

// A block's text on one line, cut to the cells the list keeps for it.
export const labelOf = (block: string) => {
  let label = ''
  let cells = 0
  for (const char of block.replace(/\s+/g, ' ').trim()) {
    cells += cellsOf(char)
    if (cells > LABEL_MAX) break
    label += char
  }
  return label || '(blank)'
}

async function toggle($: EngineInterface, mark: Omit<Mark, 'color'>) {
  await update($, marks, list =>
    list.some(one => one.key === mark.key)
      ? list.filter(one => one.key !== mark.key)
      : [...list, { ...mark, color: nextColor(list) }],
  )
}

async function jump($: EngineInterface, mark: Mark) {
  if (mark.index > 0) folded.set(mark.requestId, mark.index)
  else folded.delete(mark.requestId)
  landed = mark.key
  await $.ui.invalidate('ui.render')
  await $.clock.sleep(FOLD_MS)
  const result = await $.ui.scroll({ to: { requestId: mark.requestId }, block: 'start' })
  if ('deny' in result && result.deny) $.ui.toast(`Cannot jump to "${mark.label}": ${result.deny}`)
  // Not awaited: the press ends with the scroll, the tint goes by itself.
  $.clock.after(LANDED_MS, async () => {
    if (landed === mark.key) landed = undefined
    await $.ui.invalidate('ui.render')
  })
}

// prismantis draws no copy button on what it lends to another mod, so the mod draws its own.
async function copy($: EngineInterface, text: string, surface: RenderSurface, said = 'Copied') {
  const result = await $.ui.copy({ text, surface })
  $.ui.toast(result.isCopied ? said : `Copy failed: ${result.reason}`)
}

// CopyQ's script, as prismantis runs it on Linux: the table as html and as text, both on the clipboard.
const COPYQ = "var table = JSON.parse(str(arguments[1])); copy('text/html', table.html, 'text/plain', table.text)"

// shortcut: CopyQ only. Without it, and on macOS and Windows, the cells go as plain text; add their helpers if someone pastes tables there.
async function copyHtml($: EngineInterface, table: Table, surface: RenderSurface) {
  const text = tsvOf(table)
  const done = await $.process.run(['copyq', 'eval', COPYQ, '-'], { stdin: JSON.stringify({ html: htmlOf(table), text }), timeoutMs: 5000 }).catch(() => null)
  if (done?.exitCode === 0) $.ui.toast('Copied formatted table')
  else await copy($, text, surface, 'Copied as plain text (CopyQ did not run)')
}

async function unfold($: EngineInterface, requestId: string) {
  folded.delete(requestId)
  await $.ui.invalidate('ui.render')
}

// prismantis lends its drawing to other mods. Without it installed the call
// fails, and the engine's own Markdown draws the block. Asked every time: a
// failure once latched here, and one early failure turned prismantis off for the session.
async function drawWithPrismantis($: EngineInterface, surface: RenderSurface, text: string, columns: number): Promise<RenderElement | undefined> {
  try {
    // @ts-ignore: the noun is prismantis's, declared only where prismantis is installed.
    return await $.prismantis.markdown({ surface, text, columns })
  } catch {
    return undefined
  }
}

export const register: Register = (on, options) => {
  let mode: Mode = isMode(options.mode) ? options.mode : 'vertical'
  let isHighlighting = options.highlight !== false
  const status = () => `reply-bookmark: ${mode}, highlight ${isHighlighting ? 'on' : 'off'}`

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'bookmark', description: 'Bookmarks of this session: where the list sits, clear, highlight', argumentHint: USAGE })
    // Also run after a change in /config, which reloads the mod: the pane follows the mode.
    if (mode === 'vertical') void $.ui.open(PANE_OPTIONS)
    else void $.ui.close({ id: PANE })
    return next(e)
  })

  on('command.run', { command: 'bookmark' }, async ($, e) => {
    const asked = e.args.trim()
    if (isMode(asked)) {
      mode = asked
      await $.config.set({ key: 'reply-bookmark.mode', value: mode })
    } else if (/^highlight( +(on|off))?$/.test(asked)) {
      isHighlighting = asked === 'highlight' ? !isHighlighting : asked.endsWith('on')
      await $.config.set({ key: 'reply-bookmark.highlight', value: isHighlighting })
    } else if (asked === 'clear') {
      folded.clear()
      await update($, marks, () => [])
    } else {
      return { text: `${status()}\n${HELP}` }
    }
    if (mode === 'vertical') await $.ui.open(PANE_OPTIONS)
    else await $.ui.close({ id: PANE })
    await $.ui.invalidate('ui.render')
    return { text: status() }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (mode === 'off') return next(e)
    const { Box, Button, Markdown, Text } = $.ui.resolve(e)
    const requestId = e.requestId
    const blocks = splitBlocks(e.props.text)
    if (blocks.length === 0) return next(e)
    const list = await read($, marks)
    const firstShown = Math.min(folded.get(requestId) ?? 0, blocks.length - 1)
    const columns = Math.max(20, (e.viewport?.columns ?? 80) - GUTTER)
    const drawings = await Promise.all(blocks.map((text, i) => (i < firstShown ? undefined : drawWithPrismantis($, e.surface, text, columns))))
    return (
      <Box flexDirection="column" rowGap={1}>
        {firstShown > 0 && (
          <Button key={`unfold:${requestId}`} plain dimColor label={`  ▸ ${firstShown} blocks above, click to show`} onPress={() => unfold($, requestId)} />
        )}
        {blocks.map((block, i) => {
          if (i < firstShown) return null
          const key = `b:${requestId}:${i}`
          const scope = scopeOf('reply', key)
          const mine = list.find(one => one.key === key)
          const isMarked = mine !== undefined
          // Copy buttons only on what prismantis drew: they stand in for the ones it leaves off.
          const code = drawings[i] ? codeOf(block) : undefined
          const table = drawings[i] ? tableOf(block) : undefined
          const copies: [string, () => Promise<void>][] =
            code !== undefined ? [['copy', () => copy($, code, e.surface)]]
            : table ? [['md', () => copy($, block, e.surface)], ['art', () => copy($, artOf(table), e.surface)], ['html', () => copyHtml($, table, e.surface)]]
            : []
          // A marked star wears its bookmark's color; the star a click would make wears the next one.
          const color = mine?.color ?? nextColor(list)
          const press = () => toggle($, { key, requestId, index: i, label: labelOf(block) })
          // The star as it stands, and over it, while the pointer is on it,
          // the star a click turns it into: no inverted cell.
          const star = (
            <Box>
              <Button key={`press:${key}`} plain hover={{ scope, inverse: false }} onPress={press}>
                <Text color={isMarked ? color : 'inactive'}>{isMarked ? ICON_ON : ICON_OFF} </Text>
              </Button>
              <Box position="absolute" top={0} left={0} display="none" hover={{ scope, display: 'flex' }}>
                <Button key={`swap:${key}`} plain hover={{ scope, inverse: false }} onPress={press}>
                  <Text color={color}>{isMarked ? ICON_OFF : ICON_ON} </Text>
                </Button>
              </Box>
            </Box>
          )
          return (
            <Box key={key} flexDirection="row" {...(landed === key ? { backgroundColor: HIGHLIGHT } : {})} hover={isHighlighting ? { backgroundColor: HIGHLIGHT } : {}}>
              <Box width={GUTTER} flexShrink={0}>
                {isMarked ? star : <Box display="none" hover={{ display: 'flex' }}>{star}</Box>}
              </Box>
              <Box flexDirection="column">
                {drawings[i] ?? <Markdown text={block} />}
                {copies.length > 0 && (
                  <Box flexDirection="row" columnGap={1}>
                    {copies.map(([name, onPress]) => <Button key={`${name}:${key}`} plain dimColor label={`⧉ ${name}`} onPress={onPress} />)}
                  </Box>
                )}
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })

  // Below: the engine's hint line, then a row of stars under it; a click jumps,
  // and the hovered star's text shows beside them, as prompt-rail's bars do.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const engine = await next(e)
    const list = await read($, marks)
    if (mode !== 'below' || e.surface !== 'terminal' || list.length === 0) return engine
    const { Box, Button, Text } = $.ui.resolve(e)
    // The newest that fit: two cells a star, the hovered one's text after them.
    const room = Math.max(1, Math.floor(((e.viewport?.columns ?? 80) - LABEL_MAX - 4) / 2))
    const shown = list.slice(-room)
    return (
      <Box flexDirection="column">
        {engine}
        <Box flexDirection="row" height={1}>
          {shown.map(mark => (
            <Button key={`jump:${mark.key}`} plain hover={{ scope: scopeOf('list', mark.key), inverse: false }} onPress={() => jump($, mark)}>
              <Text color={mark.color}>{ICON_ON} </Text>
            </Button>
          ))}
          {shown.map(mark => (
            <Box key={`card:${mark.key}`} display="none" hover={{ scope: scopeOf('list', mark.key), display: 'flex' }}>
              <Text dimColor> {mark.label}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })

  // Vertical: one bookmark to a row, in a pane beside the transcript.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const list = await read($, marks)
    return (
      <Box flexDirection="column">
        {list.length === 0 && <Text dimColor>No bookmarks yet. Hover a reply and click its ☆.</Text>}
        {list.map(mark => (
          <Box key={`entry:${mark.key}`} flexDirection="row">
            <Button key={`drop:${mark.key}`} plain onPress={() => toggle($, mark)}>
              <Text color={mark.color}>{ICON_ON} </Text>
            </Button>
            <Button key={`jump:${mark.key}`} plain label={mark.label} onPress={() => jump($, mark)} />
          </Box>
        ))}
      </Box>
    )
  })
}
