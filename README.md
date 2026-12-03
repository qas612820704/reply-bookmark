# reply-bookmark

Bookmark a block of a reply in Claude Code. Jump back to the block later.

reply-bookmark is a mod. It draws a star beside each block of a reply. A block is a paragraph, a table, a heading, or a code block. The mod lists your bookmarks under the prompt input or in a pane beside the transcript.

The mod needs Claude Code v2.1.287 or later, in the terminal. Set `"tui": "fullscreen"`, because the mod needs the mouse.

## Install

```bash
claude plugin marketplace add qas612820704/reply-bookmark
claude plugin install reply-bookmark@reply-bookmark
```

Start a new session.

## Use

1. Move the pointer to a block of a reply. A `☆` shows at the left of the block.
2. Click the `☆`. The star becomes `★` and the block is a bookmark.
3. To jump, click the bookmark in the list: its `★` in the `below` row, or its text in the `vertical` pane. The transcript scrolls to the block.
4. To remove a bookmark, click the `★` of the block again.

Each bookmark has a color. The star of the block and the star in the list have the same color.

## Commands

| Command | Result |
| --- | --- |
| `/bookmark below` | The list is a row of stars under the prompt input. Move the pointer to a star to read its text. Click the star to jump. |
| `/bookmark vertical` | The list is a pane beside the transcript. Click the text to jump. Click the `★` to remove the bookmark. This is the default. |
| `/bookmark off` | The mod draws no stars and no list. The mod keeps the bookmarks. |
| `/bookmark clear` | The mod removes all bookmarks of the session. |
| `/bookmark highlight on` | The mod tints the block under the pointer. |
| `/bookmark highlight off` | The mod does not tint the block under the pointer. |
| `/bookmark highlight` | The mod changes the tint from on to off, or from off to on. |
| `/bookmark` | The mod shows the current settings and this list of commands. |

The list position and the highlight are also rows in `/config`. Claude Code keeps them across sessions.

## How a jump works

Claude Code can scroll to the top of a reply. It cannot scroll to a position in a reply. Thus, when you jump, the mod folds the blocks above the bookmark into one line: `▸ 5 blocks above, click to show`. The bookmark is then at the top of the window. Click that line to show the blocks again.

## Limits

- The bookmarks belong to one session. A new session starts with no bookmarks.
- You can bookmark replies only. You cannot bookmark your prompts or tool output.
- The mod splits a reply at empty lines. A list with empty lines between its items becomes one block for each item.
- The `below` row shows the newest bookmarks that fit the width of the terminal.
- The tint color is for a dark theme.

## prismantis

If the prismantis mod is installed, reply-bookmark asks prismantis to draw each block. Tables and diagrams keep their prismantis look. If prismantis is not installed, Claude Code draws the blocks.

prismantis draws no copy buttons on the blocks it draws for another mod. Thus, reply-bookmark draws its own below those blocks:

- A code block gets `⧉ copy`.
- A table gets `⧉ md` (the markdown source), `⧉ art` (a grid of box lines) and `⧉ html`.

`⧉ html` uses CopyQ to copy the table as HTML and as text. If CopyQ does not run, `⧉ html` copies the cells as text with tabs between them.

In `~/.claude/settings.json`, put `reply-bookmark` above `prismantis` in `enabledPlugins`. The mod that is first draws the reply. If prismantis is first, the stars do not show.

## Privacy

The mod reads the text of the replies that Claude Code draws. The mod keeps the bookmarks in the state of the session. The mod writes two settings: `reply-bookmark.mode` and `reply-bookmark.highlight`. The mod sends no data to a network. The mod runs one program, `copyq`, and only when you press `⧉ html`.

## Develop

```bash
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```
