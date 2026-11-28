// ---------------------------------------------------------------------------
// Unified brain system prompt — appended to opencode system prompt
// Token budget: ≤80 tokens
// ---------------------------------------------------------------------------

export function brainSystemPrompt(): string {
  return `brain_search: semantic/recall search over indexed docs+memory+kb. Use it for concepts/intent; for exact strings, paths or symbols use grep/glob/LSP first. English only. Compact results show source+freshness; detail:'full' for metadata.
brain_memory: add|search|list|forget|diary|get. Auto-captures.
brain_kb_*: add|get|record|review|search|stats. Confidence-gated. Output results, no reasoning.`;
}
