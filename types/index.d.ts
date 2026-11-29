// `index`: which block of its reply, from 0. `requestId`: the reply's row in the transcript.
export type Mark = { key: string; requestId: string; index: number; label: string; color: string }

declare module 'claude-code' {
  interface PluginState {
    'reply-bookmark': { marks: Shaped<Mark[]> }
  }
}
