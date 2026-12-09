export type RuleId = 'commit' | 'agents' | 'push' | 'issues' | 'env' | 'ci' | 'paths' | 'skill-first'

/** An answer that holds until the person's next message. */
export type Grant = { rule: 'agents' | 'push'; mode: 'yes' | 'lean' | 'no' }

declare module 'claude-code' {
  interface PluginState {
    'house-rules': {
      /** Answers that hold until the person's next message. */
      grants: Grant[]
      /** Skills loaded in this session, for the skill-first rule. */
      skills: string[]
      /** The `--batch <dir>` a headless /task run was started with. */
      batch: string
      /** Whether the paths note was added since the session started or compacted. */
      pathsNoted: boolean
    }
  }
}
