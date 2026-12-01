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
  id: string;
  created: number;
  type: string;
  data: Record<string, unknown>;
}

const DEFAULT_CONTEXT_MESSAGES: unknown[] = [
  { type: "user", text: "we considered redis but chose sqlite" },
  { type: "assistant", content: [{ type: "text", text: "the fix is to checkpoint the WAL" }] },
];

function createFakeContext() {
  const registered: V2ToolRegistration[] = [];
  const hooks = new Map<string, Hook>();
  const queue: FakeEvent[] = [];
  const contextCalls: string[] = [];
  let contextMessages: unknown[] = [...DEFAULT_CONTEXT_MESSAGES];
  let wake: (() => void) | null = null;
  let closed = false;
  let iteratorDone = false;
  let capturedSignal: AbortSignal | undefined;
  let eventSeq = 0;

  const asyncIterator = (signal?: AbortSignal) => ({
    async next(): Promise<IteratorResult<FakeEvent>> {
      for (;;) {
        if (queue.length > 0) return { value: queue.shift()!, done: false };
        if (closed || signal?.aborted) {
          iteratorDone = true;
          return { value: undefined, done: true };
        }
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
      project: { id: "project-id", directory: projectDir, canonical: projectDir },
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
        return contextMessages;
      },
    },
    event: {
      subscribe: (options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal;
        return asyncIterator(options?.signal);
      },
    },
  };

  const push = (event: { type: string; data: Record<string, unknown> }) => {
    queue.push({ id: `evt-${++eventSeq}`, created: Date.now(), ...event });
    wake?.();
    wake = null;
  };

  // Enqueue an already-built event as-is (no spread), so accessor properties
  // such as a throwing `data` getter survive into the subscription.
  const pushRaw = (event: FakeEvent) => {
    queue.push(event);
    wake?.();
    wake = null;
  };

  const setContextMessages = (messages: unknown[]) => {
    contextMessages = messages;
  };

  return {
    ctx,
    registered,
    hooks,
    push,
    pushRaw,
    contextCalls,
    setContextMessages,
    get signal() {
      return capturedSignal;
    },
    get iteratorDone() {
      return iteratorDone;
    },
  };
}

type V2SetupContext = Parameters<typeof plugin.setup>[0];

/**
 * The fake mirrors only the slice of the V2 plugin context the plugin touches.
 * Cast once here, at the setup boundary, instead of sprinkling `as never`
 * through every test.
 */
function setupPlugin(ctx: ReturnType<typeof createFakeContext>["ctx"]) {
  return plugin.setup(ctx as unknown as V2SetupContext);
}

/**
 * Minimal V2 tool context. The adapter reads only `sessionID`/`messageID`/`agent`/
 * `signal`; `id`, `progress` and `tool` are the other required V2 fields, kept as
 * cheap no-ops so the fake stays close to the real shape.
 */
function makeToolContext(overrides: { signal?: AbortSignal } = {}) {
  return {
    id: "call-1",
    sessionID: "session",
    messageID: "message",
    agent: "build",
    signal: overrides.signal ?? new AbortController().signal,
    progress: async () => {},
    tool: { call: async () => ({}) },
  };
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
    const cleanup = await setupPlugin(ctx);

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
    await setupPlugin(ctx);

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
    const cleanup = await setupPlugin(ctx);

    const stats = registered.find((tool) => tool.name === "brain_kb_stats");
    const result = await stats?.execute({}, makeToolContext());
    expect(typeof result?.content).toBe("string");
    const parsed = JSON.parse(result!.content) as { totalEntries?: number };
    expect(parsed.totalEntries).toBeGreaterThanOrEqual(0);

    await (cleanup as () => Promise<void>)();
  });

  test("maps the layer pipeline onto the V2 context hook", async () => {
    const { ctx, hooks } = createFakeContext();
    const cleanup = await setupPlugin(ctx);

    const event = {
      sessionID: "session",
      agent: "build",
      system: [] as Array<{ type: string; text: string }>,
      messages: [],
      options: {},
      tools: {},
    };
    await hooks.get("context")?.(event);

    expect(event.system.length).toBeGreaterThan(0);
    expect(event.system[0]?.type).toBe("text");
    expect(event.system[0]?.text).toContain("brain_search");

    await (cleanup as () => Promise<void>)();
  });

  test("auto-captures an explicit memory trigger from the V2 prompt hook", async () => {
    const { ctx, hooks, registered } = createFakeContext();
    const cleanup = await setupPlugin(ctx);

    await hooks.get("prompt")?.({
      sessionID: "session",
      messageID: "message",
      prompt: { text: "remember this: the WAL must be checkpointed" },
      delivery: "steer",
    });

    const memory = registered.find((tool) => tool.name === "brain_memory");
    const result = await memory?.execute(
      { mode: "search", query: "checkpointed" },
      makeToolContext(),
    );
    expect(result?.content).toContain("checkpointed");

    await (cleanup as () => Promise<void>)();
  });

  test("reads session context on session.idle", async () => {
    const { ctx, hooks, push, contextCalls } = createFakeContext();
    const cleanup = await setupPlugin(ctx);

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

  test("a throwing event handler does not kill the subscription", async () => {
    const { ctx, pushRaw, contextCalls } = createFakeContext();
    const cleanup = await setupPlugin(ctx);

    // First event: reading `data` throws inside the handler. The subscription
    // must survive and keep delivering later events.
    const poisoned: FakeEvent = {
      id: "evt-boom",
      created: Date.now(),
      type: "session.created",
      data: {},
    };
    Object.defineProperty(poisoned, "data", {
      get() {
        throw new Error("boom");
      },
    });
    pushRaw(poisoned);

    pushRaw({
      id: "evt-keep",
      created: Date.now(),
      type: "session.idle",
      data: { sessionID: "sid-keep" },
    });

    await flush();
    expect(contextCalls).toContain("sid-keep");

    await (cleanup as () => Promise<void>)();
  });

  test("session.idle auto-captures user turns but ignores system/synthetic text", async () => {
    const { ctx, registered, push, setContextMessages } = createFakeContext();
    const cleanup = await setupPlugin(ctx);

    const memory = registered.find((tool) => tool.name === "brain_memory");

    // A system message with decision text must not be auto-captured.
    setContextMessages([
      { type: "system", text: "we considered zorblax but chose frobnicator" },
    ]);
    push({ type: "session.idle", data: { sessionID: "sid-system" } });
    await flush();
    const miss = await memory?.execute({ mode: "search", query: "zorblax" }, makeToolContext());
    expect(miss?.content).not.toContain("zorblax");

    // A user turn with decision text is captured (V1 parity: conversational only).
    setContextMessages([
      { type: "user", text: "we considered quokka but chose defenestrator" },
    ]);
    push({ type: "session.idle", data: { sessionID: "sid-user" } });
    await flush();
    const hit = await memory?.execute({ mode: "search", query: "quokka" }, makeToolContext());
    expect(hit?.content).toContain("quokka");

    await (cleanup as () => Promise<void>)();
  });

  test("aborts the event subscription on cleanup and finishes the iterator", async () => {
    const fake = createFakeContext();
    const cleanup = await setupPlugin(fake.ctx);

    const signal = fake.signal;
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);

    await cleanup();
    await flush();

    expect(signal!.aborted).toBe(true);
    expect(fake.iteratorDone).toBe(true);
  });
});

type V1ServerInput = Parameters<typeof plugin.server>[0];
type V1DisposeInput = Parameters<NonNullable<Awaited<ReturnType<typeof plugin.server>>["dispose"]>>[0];

describe("V1 server", () => {
  test("still returns the tool map and all four V1 hooks", async () => {
    // Cast once at the boundary: the stub only carries the fields server() reads.
    const input = {
      client: {},
      project: { worktree: projectDir },
      directory: projectDir,
      worktree: projectDir,
    } as unknown as V1ServerInput;
    const hooks = await plugin.server(input);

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

    await hooks.dispose?.({} as unknown as V1DisposeInput);
  });
});
