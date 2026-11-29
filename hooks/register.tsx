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
              {drawings[i] ?? <Markdown text={block} />}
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
