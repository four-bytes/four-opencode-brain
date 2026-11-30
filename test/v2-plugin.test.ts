// ---------------------------------------------------------------------------
// Dual entrypoint (V2 setup + V1 server) — plugin-level tests.
//
// The V2 fake context mirrors `@opencode/plugin` 2.4.3: `location`, `tool.transform`,
// `session.hook`, `session.context`, `event.subscribe`.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { V2ToolRegistration } from "../src/v2-adapter";
import { resetConfig } from "../src/config";

const previousEnv = {
  BRAIN_HOME: process.env.BRAIN_HOME,
  BRAIN_AUTO_INGEST: process.env.BRAIN_AUTO_INGEST,
  BRAIN_DEBUG: process.env.BRAIN_DEBUG,
};

const workDir = mkdtempSync(join(tmpdir(), "brain-v2-test-"));
const projectDir = join(workDir, "project");
mkdirSync(join(projectDir, ".git"), { recursive: true });

type Hook = (event: unknown) => Promise<void> | void;

interface FakeEvent {
  type: string;
  data: Record<string, unknown>;
}

function createFakeContext() {
  const registered: V2ToolRegistration[] = [];
  const hooks = new Map<string, Hook>();
  const queue: FakeEvent[] = [];
  const contextCalls: string[] = [];
  let wake: (() => void) | null = null;
  let closed = false;

  const asyncIterator = (signal?: AbortSignal) => ({
    async next(): Promise<IteratorResult<FakeEvent>> {
      for (;;) {
        if (queue.length > 0) return { value: queue.shift()!, done: false };
        if (closed || signal?.aborted) return { value: undefined, done: true };
        await new Promise<void>((resolve) => {
          wake = resolve;
          signal?.addEventListener("abort", () => {
            closed = true;
            resolve();
          }, { once: true });
        });
      }
    },
    [Symbol.asyncIterator](): AsyncIterator<FakeEvent> {
      return this;
    },
  });

  const ctx = {
    options: {},
    location: {
      directory: projectDir,
      project: { directory: projectDir },
    },
    tool: {
      transform: async (callback: (editor: { add: (tool: V2ToolRegistration) => void }) => void) => {
        callback({ add: (tool) => registered.push(tool) });
        return { dispose: async () => {} };
      },
    },
    session: {
      hook: async (name: string, callback: Hook) => {
        hooks.set(name, callback);
        return { dispose: async () => {} };
      },
      context: async ({ sessionID }: { sessionID: string }) => {
        contextCalls.push(sessionID);
        return [
          { type: "user", text: "we considered redis but chose sqlite" },
          { type: "assistant", content: [{ type: "text", text: "the fix is to checkpoint the WAL" }] },
        ];
      },
    },
    event: {
      subscribe: (options?: { signal?: AbortSignal }) => asyncIterator(options?.signal),
    },
  };

  const push = (event: FakeEvent) => {
    queue.push(event);
    wake?.();
    wake = null;
  };

  return { ctx, registered, hooks, push, contextCalls };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

let plugin: typeof import("../src/four-opencode-brain").default;

beforeAll(async () => {
  process.env.BRAIN_HOME = join(workDir, "db");
  process.env.BRAIN_AUTO_INGEST = "false";
  delete process.env.BRAIN_DEBUG;
  resetConfig();
  plugin = (await import("../src/four-opencode-brain")).default;
});

afterAll(() => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfig();
  rmSync(workDir, { recursive: true, force: true });
});

describe("default export", () => {
  test("exposes the V2 setup and the V1 server entrypoint under one id", () => {
    expect(plugin.id).toBe("four-opencode-brain");
    expect(typeof plugin.setup).toBe("function");
    expect(typeof plugin.server).toBe("function");
  });
});

describe("V2 setup", () => {
  test("registers the same ten tools as V1", async () => {
    const { ctx, registered } = createFakeContext();
    const cleanup = await plugin.setup(ctx as never);

    const expected = [
      "brain_ingest",
      "brain_search",
      "brain_reindex",
      "brain_memory",
      "brain_kb_get",
      "brain_kb_add",
      "brain_kb_record",
      "brain_kb_review",
      "brain_kb_search",
      "brain_kb_stats",
    ];
    expect(registered.map((tool) => tool.name).sort()).toEqual([...expected].sort());
    expect(cleanup).toBeFunction();
    await (cleanup as () => Promise<void>)();
  });

  test("publishes object JSON schemas that keep optional/defaulted fields optional", async () => {
    const { ctx, registered } = createFakeContext();
    await plugin.setup(ctx as never);

    const ingest = registered.find((tool) => tool.name === "brain_ingest");
    const schema = ingest?.input as {
      type: string;
      properties: Record<string, { default?: unknown }>;
      required?: string[];
    };
    expect(schema.type).toBe("object");
    expect(schema.properties.path.default).toBe(".");
    // A dialect marker is noise for the tool registry.
    expect((schema as { $schema?: unknown }).$schema).toBeUndefined();
    // A defaulted V1 field must not become required in V2.
    expect(schema.required ?? []).not.toContain("path");

    const memory = registered.find((tool) => tool.name === "brain_memory");
    const memorySchema = memory?.input as { required?: string[] };
    expect(memorySchema.required).toEqual(["mode"]);
  });

  test("re-parses input through zod and normalises results to { content }", async () => {
    const { ctx, registered } = createFakeContext();
    const cleanup = await plugin.setup(ctx as never);

    const stats = registered.find((tool) => tool.name === "brain_kb_stats");
    const result = await stats?.execute({}, {
      sessionID: "session",
      messageID: "message",
      agent: "build",
      signal: new AbortController().signal,
    });
    expect(typeof result?.content).toBe("string");
    const parsed = JSON.parse(result!.content) as { totalEntries?: number };
    expect(parsed.totalEntries).toBeGreaterThanOrEqual(0);

    await (cleanup as () => Promise<void>)();
  });

  test("maps the layer pipeline onto the V2 context hook", async () => {
    const { ctx, hooks } = createFakeContext();
    const cleanup = await plugin.setup(ctx as never);

    const event = { sessionID: "session", system: [] as Array<{ type: string; text: string }> };
    await hooks.get("context")?.(event);

    expect(event.system.length).toBeGreaterThan(0);
    expect(event.system[0]?.type).toBe("text");
    expect(event.system[0]?.text).toContain("brain_search");

    await (cleanup as () => Promise<void>)();
  });

  test("auto-captures an explicit memory trigger from the V2 prompt hook", async () => {
    const { ctx, hooks, registered } = createFakeContext();
    const cleanup = await plugin.setup(ctx as never);

    await hooks.get("prompt")?.({
      sessionID: "session",
      prompt: { text: "remember this: the WAL must be checkpointed" },
    });

    const memory = registered.find((tool) => tool.name === "brain_memory");
    const result = await memory?.execute(
      { mode: "search", query: "checkpointed" },
      { sessionID: "session", messageID: "message", agent: "build", signal: new AbortController().signal },
    );
    expect(result?.content).toContain("checkpointed");

    await (cleanup as () => Promise<void>)();
  });

  test("reads session context on session.idle and aborts the subscription on cleanup", async () => {
    const { ctx, hooks, push, contextCalls } = createFakeContext();
    const cleanup = await plugin.setup(ctx as never);

    // session.created is handled without touching the DB.
    push({ type: "session.created", data: { sessionID: "sid-1" } });
    push({ type: "session.idle", data: { sessionID: "sid-1" } });
    await flush();
    expect(contextCalls).toContain("sid-1");

    // The prompt/context hooks are registered under the V2 domain names.
    expect(hooks.has("context")).toBe(true);
    expect(hooks.has("prompt")).toBe(true);

    await (cleanup as () => Promise<void>)();
  });
});

describe("V1 server", () => {
  test("still returns the tool map and all four V1 hooks", async () => {
    const hooks = await plugin.server({
      client: {} as never,
      project: { worktree: projectDir } as never,
      directory: projectDir,
      worktree: projectDir,
    } as never);

    expect(Object.keys(hooks.tool ?? {}).sort()).toEqual([
      "brain_ingest",
      "brain_search",
      "brain_reindex",
      "brain_memory",
      "brain_kb_add",
      "brain_kb_get",
      "brain_kb_record",
      "brain_kb_review",
      "brain_kb_search",
      "brain_kb_stats",
    ].sort());
    expect(hooks["experimental.chat.system.transform"]).toBeFunction();
    expect(hooks["chat.message"]).toBeFunction();
    expect(hooks.event).toBeFunction();
    expect(hooks.dispose).toBeFunction();

    await hooks.dispose?.({} as never);
  });
});
