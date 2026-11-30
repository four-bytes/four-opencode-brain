// ---------------------------------------------------------------------------
// OpenCode V2 adapter — registers the V1 `tool()` definitions with V2.
//
// Kept structurally typed (no import from `@opencode/plugin`) so the adapter is
// testable without pulling in the effect-based V2 type graph. The shapes below
// mirror `ToolEditor` / `ToolContext` from `@opencode/plugin` 2.4.3.
// ---------------------------------------------------------------------------

import { tool } from "@opencode-ai/plugin";
import type { ToolContext, ToolDefinition, ToolResult } from "@opencode-ai/plugin";

export interface V2ToolRegistration {
  name: string;
  description: string;
  input: unknown;
  execute: (input: unknown, context: V2ToolContext) => Promise<V2ToolResult>;
}

export interface V2ToolEditor {
  add(tool: V2ToolRegistration): void;
}

/** Subset of the V2 tool context that maps onto the V1 tool context. */
export interface V2ToolContext {
  readonly sessionID: string;
  readonly messageID: string;
  readonly agent: string;
  readonly signal: AbortSignal;
}

export interface V2ToolResult {
  content: string;
  metadata?: Record<string, unknown>;
}

/** Session directory captured once per V2 plugin instance. */
export interface ToolLocation {
  directory: string;
  worktree: string;
}

/**
 * Converts a V1 zod-style argument shape to a JSON Schema for the V2 tool API.
 *
 * `io: 'input'` is required: it keeps optional and defaulted fields out of
 * `required`, so the model may omit them exactly like in V1.
 */
export function toJsonSchema(args: ToolDefinition["args"]): unknown {
  const json = tool.schema.toJSONSchema(tool.schema.object(args), { io: "input" }) as Record<string, unknown>;
  // A dialect marker is noise for the tool registry.
  delete json.$schema;
  return json;
}

/** Normalises a V1 tool result (string or `{ output, ... }`) into a V2 result. */
export function toV2Result(result: ToolResult): V2ToolResult {
  if (typeof result === "string") return { content: result };

  const metadata = result.metadata as Record<string, unknown> | undefined;
  return { content: result.output, ...(metadata ? { metadata } : {}) };
}

/**
 * Reconstructs the V1 tool context from the V2 one. The V2 context has no
 * `directory`/`worktree` and calls its abort signal `signal`; the tool
 * implementations only read `directory` (captured at setup time) and
 * `metadata`, which V2 exposes as `progress` (Effect-based). A no-op
 * `metadata` keeps the tool bodies API-independent.
 */
export function v1ToolContext(directory: string, context: V2ToolContext): ToolContext {
  return {
    sessionID: context.sessionID,
    messageID: context.messageID,
    agent: context.agent,
    directory,
    worktree: directory,
    // Lazy: V2 opts a tool into cooperative stop only when the tool body reads
    // `ToolContext.signal`. Reading `context.signal` eagerly here would opt every
    // tool in, so expose it through a getter instead.
    get abort() {
      return context.signal;
    },
    metadata: () => {},
    ask: async () => {},
  };
}

/**
 * Wraps one V1 tool definition as a V2 registration.
 *
 * The V2 `execute` re-parses the input through the original zod object so that
 * defaults and coercion behave exactly as they do in V1.
 */
export function toV2Registration(
  name: string,
  definition: ToolDefinition,
  location: ToolLocation,
): V2ToolRegistration {
  const schema = tool.schema.object(definition.args);

  return {
    name,
    description: definition.description,
    input: toJsonSchema(definition.args),
    execute: async (input, context) => {
      const args = schema.parse(input ?? {}) as Parameters<typeof definition.execute>[0];
      return toV2Result(await definition.execute(args, v1ToolContext(location.directory, context)));
    },
  };
}
