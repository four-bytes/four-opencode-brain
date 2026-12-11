import type { PluginInput, Hooks } from "@opencode-ai/plugin";
import { define } from "@opencode/plugin/promise/plugin";
import { sessionCache } from "./cache";
import { log, setSilent, setLogClient, setLogSink } from "./logger";
import { initBrainDatabase, checkpointDatabase, resolveDatabasePath } from "./schema";
import { ingestPath } from "./ingest";
import { resolveFiles } from "./ingest/loader";
import { getVec0Error, isVec0Loaded } from "./embed/extensionLoader";
import { withTimeout, TimeoutError } from "./utils/timeout";
import { brainSystemPrompt } from "./hooks/system-prompt";
import { onChatMessage, onSessionIdle } from "./hooks/auto-capture";
import { installBrainCommands } from "./commands/brain-slash";
import { DEFAULT_LAYERS, type Layer } from "./layers.js";
import { createHookContext, runLayerPipelineWithSources } from "./hook.js";
import { RepoProfileLayer } from "./layers/repo-profile.js";
import { TaskSliceLayer } from "./layers/task-slice.js";
import { sanitizeLayerContent } from "./sanitize.js";
import { createBrainTools, calculateIngestTimeout } from "./tools";
import { toV2Registration, type V2ToolEditor } from "./v2-adapter";

import { statSync } from "fs";
import { basename, join, resolve } from "path";
import { homedir } from "os";
import { getConfig } from "./config";
import {
  createDeferredIngest,
  type DeferredIngest,
  type DeferredIngestStatus,
  type IngestRunContext,
  type IngestRunResult,
} from "./ingest/deferred";
import { VERSION } from "./shared";

import { updateStatus, reportStatus, initStatus, initVersion, setSessionId, setStatusDbPath, clearBrainStatus, toast } from "./status";

const PLUGIN_ID = "four-opencode-brain";

/**
 * One deferred auto-ingest scheduler per project directory (#258). Kept at
 * module level so a plugin reload reuses it instead of scheduling a second
 * parallel ingest for the same project.
 */
const deferredIngests = new Map<string, DeferredIngest>();

/**
 * Shared startup work for both entrypoints: status/log setup, schema init,
 * deferred auto-ingest scheduling, slash commands, vec0/first-run notices.
 *
 * API-independent on purpose: V1 passes its `client` (for `app.log` and
 * `tui.showToast`), V2 passes `null` because neither exists there.
 */
interface BootstrapOptions {
  directory: string;
  /** V1 `project.worktree` / V2 `location.project.directory` — used for naming only. */
  projectDirectory?: string;
  client: PluginInput["client"] | null;
  runtime: "v1" | "v2";
}

interface BootstrapResult {
  deferredIngest: DeferredIngest | null;
  normDir: string;
}

function bootstrapBrain({ directory, projectDirectory, client, runtime }: BootstrapOptions): BootstrapResult {
  sessionCache.reset();
  initStatus(client, directory);
  setStatusDbPath(resolveDatabasePath());
  if (runtime === "v1") {
    setLogClient(client);
    setLogSink(null);
  } else {
    // V2 has no `client.app.log`. Mirror the V1 client branch with a console
    // sink; the debug gate, throttle and `silent` suppression still apply.
    setLogClient(null);
    setLogSink((level, line) => {
      if (level === "error") console.error(line);
      else if (level === "warn") console.warn(line);
      else if (level === "debug") console.debug(line);
      else console.log(line);
    });
  }
  initVersion(VERSION);
  log("info", "init", `v${VERSION} loaded`, { pid: process.pid, runtime });
  setSilent(process.env.BRAIN_DEBUG !== "true"); // suppress all subsequent console output unless BRAIN_DEBUG is set

  // Ensure DB + schema on startup
  try {
    const db = initBrainDatabase();
    checkpointDatabase(db);  // Recover from previous crash + shrink WAL
    db.close();
  } catch (err) {
    log("error", "schema", `Schema init failed: ${String(err)}`);
  }

  // Only auto-ingest inside git repos, never in home root
  const normDir = directory ? resolve(directory) : "";
  const homeRoot = resolve(homedir());
  const isSystemDir = normDir === homeRoot || normDir === "/" || normDir === "/tmp"
    || normDir.startsWith("/home/") && normDir.split("/").length === 3;
  let hasGit = false;
  try { hasGit = statSync(join(normDir, ".git")).isDirectory(); } catch {}
  const shouldSkip = !hasGit || isSystemDir;

  // ---- Auto-ingest: deferred until startup is complete (#258) ----
  const config = getConfig();
  const autoIngest = config.autoIngest;
  /** Deferred-ingest states map 1:1 onto the shared plugin-lib status states. */
  const AUTO_INGEST_STATE = {
    scheduled: "ok",
    busy: "busy",
    ok: "ok",
    warn: "warn",
    error: "error",
  } as const satisfies Record<DeferredIngestStatus["state"], "ok" | "busy" | "warn" | "error">;

  const reportAutoIngestStatus = (status: DeferredIngestStatus): void => {
    reportStatus(AUTO_INGEST_STATE[status.state], {
      text: status.text,
      toast: status.toast,
      current: status.current,
      total: status.total,
    });
  };
  const runAutoIngest = async ({ progress }: IngestRunContext): Promise<IngestRunResult> => {
    log("info", "auto-ingest", "Auto-ingest starting (startup complete)", { directory });
    // Signal TUI we're scanning the directory tree
    updateStatus("busy", { text: "scanning files…", total: 0 });

    // Quick preliminary file count for toast + timeout calculation
    let fileCount = 0;
    try {
      const walked = await resolveFiles(directory!, true);
      fileCount = walked.files.length;
      updateStatus("busy", { text: `scanning files… ${fileCount}`, total: fileCount });
      const timeoutS = (calculateIngestTimeout(fileCount) / 1000).toFixed(0);
      toast(`Indexing ${fileCount} files… (timeout: ${timeoutS}s)`, "info", "Brain 🧠");
      progress(0, fileCount);
    } catch {
      toast(`Indexing ${projectDirectory ? basename(projectDirectory) : "project"}…`, "info", "Brain 🧠");
    }

    const ingestDb = initBrainDatabase();
    const timeoutMs = calculateIngestTimeout(fileCount);
    try {
      const result = await withTimeout(
        ingestPath(ingestDb, directory!, {
          recursive: true,
          reIndex: false,
          project: directory!,
          progressCallback: ({ current, total }) => progress(current, total),
        }),
        timeoutMs,
        `auto-ingest ${directory}`,
      );
      if (result.filesFound === 0) {
        const dirname = directory!.split("/").filter(Boolean).pop() ?? directory!;
        const msg = result.minifiedSkipped > 0
          ? `Found 0 indexable files in ${dirname} (${result.minifiedSkipped} generated/minified skipped)`
          : `Found 0 files in ${dirname} — check path`;
        log("warn", "auto-ingest", msg, { filesFound: result.filesFound, filesSkipped: result.filesSkipped, filesIndexed: result.filesIndexed, minifiedSkipped: result.minifiedSkipped, errors: result.errors.length, durationMs: result.durationMs, directory });
        return { summary: msg, level: "warn" };
      }
      const generated = result.minifiedSkipped > 0 ? `, ${result.minifiedSkipped} generated skipped` : "";
      const msg = `Indexed ${result.filesIndexed} new, ${result.filesSkipped} skipped${generated} in ${(result.durationMs / 1000).toFixed(1)}s`;
      log("info", "auto-ingest", msg, { filesFound: result.filesFound, filesIndexed: result.filesIndexed, filesSkipped: result.filesSkipped, minifiedSkipped: result.minifiedSkipped, errors: result.errors.length, durationMs: result.durationMs, directory });
      return { summary: msg };
    } catch (err) {
      if (err instanceof TimeoutError) {
        const msg = `Auto-ingest timed out after ${(timeoutMs / 1000).toFixed(0)}s — partial results`;
        log("warn", "auto-ingest", msg, { directory, timeoutMs });
        return { summary: msg, level: "warn" };
      }
      throw err;
    } finally {
      ingestDb.close();
    }
  };

  if (autoIngest && shouldSkip) {
    log("warn", "auto-ingest", "Skipped — not a git repo or system dir: " + normDir);
    updateStatus("warning", { text: "ingest excluded" });
  }

  // Deferred start: wait for the first startup-complete event plus the grace
  // delay. Nothing is ingested before that, and the scheduler is one-shot.
  let deferredIngest: DeferredIngest | null = null;
  if (autoIngest && !shouldSkip) {
    deferredIngest = deferredIngests.get(normDir) ?? createDeferredIngest({
      delayMs: config.ingestDelayMs,
      run: runAutoIngest,
      report: reportAutoIngestStatus,
      onLog: (message, extra) => log("info", "auto-ingest", message, extra),
    });
    deferredIngests.set(normDir, deferredIngest);
    log("info", "auto-ingest", "Auto-ingest deferred until startup completes", {
      delayMs: config.ingestDelayMs,
      directory: normDir,
    });
  }

  // Install slash commands on first run (silent unless error)
  try {
    installBrainCommands();
  } catch (err) {
    log("error", "commands", `Command install failed: ${String(err)}`);
  }

  // Check vec0 extension availability (one-time toast warning only)
  {
    const checkDb = initBrainDatabase();
    const errDetail = getVec0Error();
    if (errDetail && !isVec0Loaded()) {
      log("warn", "vec0", `vec0 extension not available — vector search disabled. Chunk search falls back to SQL. (${errDetail})`, { platform: process.platform, arch: process.arch });
      toast( `vec0 extension unavailable — vector search disabled: ${errDetail}`, "error", "Brain 🧠");
    }
    checkDb.close();
  }

  // ---- First-run toast: show only when no files have been indexed yet ----
  {
    const firstRunDb = initBrainDatabase();
    try {
      const fileCount = firstRunDb
        .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM files")
        .get()!;
      if (fileCount.c === 0 && !autoIngest) {
        toast( "Brain initialized — use /brain ingest to index", "info", "Brain 🧠");
      }
    } catch {
      // DB might not have tables yet on truly first run — ignore
    }
    firstRunDb.close();
  }

  // Init complete — the deferred ingest reports its own scheduled/busy/ok sequence later.
  updateStatus("ready");

  return { deferredIngest, normDir };
}

/**
 * Cancel a still-pending timer so a reload reschedules cleanly. A run already in
 * flight is left alone; the shared guard blocks a second.
 */
async function disposeBrain(
  deferredIngest: DeferredIngest | null,
  normDir: string,
  runtime: "v1" | "v2",
): Promise<void> {
  if (deferredIngest && !deferredIngest.isRunning()) {
    deferredIngest.dispose();
    deferredIngests.delete(normDir);
  }
  await clearBrainStatus();
  if (runtime === "v2") setLogSink(null);
}

/** Layer pipeline shared by both runtimes. */
function createLayerPipeline() {
  const layers: Layer[] = [new RepoProfileLayer(), new TaskSliceLayer()];
  return createHookContext(DEFAULT_LAYERS, layers);
}

// ==================================================================
// V1 entrypoint (object `server`, OpenCode >= 1.18.29)
// ==================================================================

const _serverPlugin = async (input: PluginInput): Promise<Hooks> => {
  const { client, project, directory } = input;

  const { deferredIngest, normDir } = bootstrapBrain({
    directory,
    projectDirectory: project?.worktree,
    client,
    runtime: "v1",
  });

  // Status published via event bus — TUI subscribes to push-based updates

  const layerCtx = createLayerPipeline();

  return {
    "experimental.chat.system.transform": async (_hookInput, output) => {
      output.system.push(brainSystemPrompt());
      if (_hookInput?.sessionID) setSessionId(_hookInput.sessionID);
      const layerContents = await runLayerPipelineWithSources(layerCtx);
      for (const lc of layerContents) {
        if (lc.content.trim()) output.system.push(sanitizeLayerContent(lc.content));
      }
    },
    "chat.message": async (_hookInput, output) => {
      if (_hookInput?.sessionID) setSessionId(_hookInput.sessionID);
      // UserMessage carries no text field — the prompt lives in the text parts.
      const content = output.parts
        .map((part) => (part.type === "text" ? part.text : ""))
        .filter((text) => text.length > 0)
        .join("\n");
      if (output.message?.role === "user" && content) {
        const stored = await onChatMessage(input, { role: "user", content });
        if (stored && output.parts) {
          output.parts.push({
            id: `brain-mem-stored-${Date.now()}`,
            sessionID: output.message?.id ?? "",
            messageID: output.message?.id ?? "",
            type: "text" as const,
            text: `[Memory stored] The user asked to remember something. Acknowledge this briefly.`,
            synthetic: true,
          } as any);
        }
      }
    },
    "event": async (eventInput) => {
      // Startup-complete signal for the deferred auto-ingest (#258).
      deferredIngest?.onEvent(eventInput.event.type);

      // Capture session ID as soon as a session exists.
      if (eventInput.event.type === "session.created") {
        const { sessionID } = eventInput.event.properties as { sessionID?: string };
        if (sessionID) {
          setSessionId(sessionID);
        }
        return;
      }
      if (eventInput.event.type === "session.idle") {
        const { sessionID } = eventInput.event.properties;
        let text = "";
        try {
          const result = await input.client.session.messages({
            path: { id: sessionID },
            query: { limit: 10, directory },
          });
          if (result.data) {
            const texts: string[] = [];
            for (const msg of result.data) {
              for (const part of msg.parts) {
                if (part.type === "text") {
                  texts.push(part.text);
                }
              }
            }
            text = texts.join("\n");
          }
        } catch (err) {
          log("debug", "autocapture", "Failed to fetch session messages — using event summary", { error: String(err) });
          // Fallback: use any available text from event properties
          text = JSON.stringify(eventInput.event.properties ?? {});
        }
        if (text) {
          await onSessionIdle(input, text, undefined, input.client, sessionID);
        } else {
          log("debug", "autocapture", "No session text to scan for decisions", { sessionID });
        }
      }
    },
    tool: createBrainTools(),
    dispose: async () => {
      await disposeBrain(deferredIngest, normDir, "v1");
    },
  };
};

// ==================================================================
// V2 entrypoint (Promise plugin API, OpenCode >= 2)
// ==================================================================

/**
 * Extracts plain text from a V2 `SessionMessageInfo`: user/system messages
 * carry `text`, assistant messages carry `content` parts.
 */
interface SessionTextMessage {
  readonly type: string;
  readonly text?: string;
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
}

function sessionMessageText(message: SessionTextMessage): string {
  if (typeof message.text === "string") return message.text;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter((text) => text.length > 0)
      .join("\n");
  }
  return "";
}

const _v2Plugin = define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const directory = ctx.location.directory;
    const { deferredIngest, normDir } = bootstrapBrain({
      directory,
      projectDirectory: ctx.location.project?.directory,
      client: null,
      runtime: "v2",
    });

    // ---- Tools: same names/descriptions/schemas as the V1 map ----
    const toolMap = createBrainTools();
    await ctx.tool.transform((editor) => {
      const target = editor as unknown as V2ToolEditor;
      for (const [name, definition] of Object.entries(toolMap)) {
        target.add(toV2Registration(name, definition, { directory, worktree: directory }));
      }
    });

    // ---- System prompt: V1 `experimental.chat.system.transform` ----
    const layerCtx = createLayerPipeline();
    try {
      await ctx.session.hook("context", async (event) => {
        setSessionId(event.sessionID);
        event.system.push({ type: "text", text: brainSystemPrompt() });
        const layerContents = await runLayerPipelineWithSources(layerCtx);
        for (const lc of layerContents) {
          if (lc.content.trim()) event.system.push({ type: "text", text: sanitizeLayerContent(lc.content) });
        }
      });
    } catch (err) {
      log("error", "hook", `context hook registration failed: ${String(err)}`);
    }

    // ---- Auto-capture: V1 `chat.message` reads the user prompt parts ----
    try {
      await ctx.session.hook("prompt", async (event) => {
        setSessionId(event.sessionID);
        const content = event.prompt.text;
        if (!content) return;
        // V2 has no "append a synthetic part to this request" surface, so the
        // V1 `[Memory stored]` acknowledgement part is not injected here.
        await onChatMessage(undefined, { role: "user", content });
      });
    } catch (err) {
      log("error", "hook", `prompt hook registration failed: ${String(err)}`);
    }

    // ---- Events: V1 `event` hook ----
    const abort = new AbortController();
    void (async () => {
      // Outer try: only stream/subscription failures end the loop. A handler
      // that throws must not kill the subscription for every later event.
      try {
        for await (const event of ctx.event.subscribe({ signal: abort.signal })) {
          try {
            // Startup-complete signal for the deferred auto-ingest (#258).
            deferredIngest?.onEvent(event.type);

            if (event.type === "session.created") {
              const sessionID = event.data.sessionID;
              if (sessionID) setSessionId(sessionID);
              continue;
            }

            if (event.type === "session.idle") {
              const sessionID = event.data.sessionID;
              let text = "";
              try {
                // V1 read `client.session.messages({ limit: 10 })`; V2 exposes the
                // session context (messages) through the session domain instead.
                const messages = await ctx.session.context({ sessionID });
                // V1 parity: only conversational turns are auto-captured — skip
                // system/synthetic/skill text before taking the last ten.
                text = messages
                  .filter((message) => message.type === "user" || message.type === "assistant")
                  .slice(-10)
                  .map(sessionMessageText)
                  .filter((part) => part.length > 0)
                  .join("\n");
              } catch (err) {
                log("debug", "autocapture", "Failed to fetch session messages — using event summary", { error: String(err) });
                text = JSON.stringify(event.data ?? {});
              }
              if (text) {
                await onSessionIdle(undefined, text, undefined, null, sessionID);
              } else {
                log("debug", "autocapture", "No session text to scan for decisions", { sessionID });
              }
            }
          } catch (err) {
            log("error", "event", `event handling failed for ${event.type}: ${String(err)}`);
          }
        }
      } catch (err) {
        if (!abort.signal.aborted) {
          log("error", "event", `event subscription failed: ${String(err)}`);
        }
      }
    })();

    // ---- Cleanup: V1 `dispose` ----
    return async () => {
      abort.abort();
      await disposeBrain(deferredIngest, normDir, "v2");
    };
  },
});

// ==================================================================
// Dual-support default export
//
// - V2 (OpenCode >= 2) picks up `setup`, registers the tools through
//   `ctx.tool.transform`, maps the hooks onto session/event domains, and uses
//   the returned cleanup as `dispose`.
// - V1 (OpenCode >= 1.18.29) picks up `server` and gets the unchanged V1 hooks
//   and tool map.
// ==================================================================

export default {
  ..._v2Plugin,
  server: _serverPlugin,
};

// Named exports for tests / advanced wiring.
export { _serverPlugin, _v2Plugin };
