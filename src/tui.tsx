/** @jsxImportSource @opentui/solid */

import { createSignal } from "solid-js";
import type { TuiPlugin } from "@opencode-ai/plugin/tui";
import { useServiceBus } from "@four-bytes/opencode-plugin-lib/tui";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";

const STATUS_SYMBOL: Record<PluginStatus["state"], string> = {
  ok: "✓",
  warn: "⚠",
  error: "✗",
  busy: "⟳",
};

const SEVERITY: Record<PluginStatus["state"], number> = { busy: 0, error: 1, warn: 2, ok: 3 };
const STATES = new Set<string>(["ok", "warn", "error", "busy"]);

/** One row per plugin status, severity-sorted; the sidebar hides `ok` rows. */
export function statusRows(statuses: PluginStatus[], lineOnly = false): PluginStatus[] {
  const rows = lineOnly ? statuses.filter((status) => status.state !== "ok") : statuses;
  return [...rows].sort(
    (a, b) => SEVERITY[a.state] - SEVERITY[b.state] || (a.plugin < b.plugin ? -1 : a.plugin > b.plugin ? 1 : 0),
  );
}

export function statusRowText(status: PluginStatus): string {
  const progress = status.progress ? ` ${status.progress.current}/${status.progress.total}` : "";
  return `${STATUS_SYMBOL[status.state]} ${status.plugin}: ${status.summary}${progress}`;
}

/** Apply one `status/plugin/+` bus payload to the retained list. */
export function mergeStatus(list: PluginStatus[], raw: unknown): PluginStatus[] {
  const envelope = raw && typeof raw === "object" && "payload" in raw ? (raw as { payload: unknown }).payload : raw;
  if (!envelope || typeof envelope !== "object") return list;
  const data = envelope as Record<string, unknown>;

  if (data.cleared === true) {
    if (typeof data.plugin !== "string") return list;
    return list.filter((status) => status.plugin !== data.plugin);
  }

  if (typeof data.plugin !== "string" || !STATES.has(String(data.state)) || typeof data.summary !== "string") {
    return list;
  }

  const status: PluginStatus = {
    plugin: data.plugin,
    state: data.state as PluginStatus["state"],
    summary: data.summary.replace(/\s+/g, " ").trim(),
    ts: typeof data.ts === "number" && Number.isFinite(data.ts) ? data.ts : Date.now(),
  };
  const progress = data.progress as { current?: unknown; total?: unknown } | undefined;
  if (
    progress &&
    typeof progress.current === "number" &&
    typeof progress.total === "number" &&
    Number.isFinite(progress.total) &&
    progress.total > 0
  ) {
    status.progress = {
      current: Math.min(Math.max(progress.current, 0), progress.total),
      total: progress.total,
    };
  }

  return [...list.filter((entry) => entry.plugin !== status.plugin), status];
}

/**
 * Brain's TUI status surface.
 *
 * The shared plugin-lib `StatusPanel`/`StatusLine` could not be mounted here:
 * their `onMount` guard claim re-triggered the slot render and mounted the
 * component >10,000 times in under a second on opencode 1.19.6 (reproduced),
 * freezing the TUI. Brain keeps the shared bus subscription but keeps the
 * statuses in its own Solid signal, so the host renderer tracks updates.
 *
 * Rendering only reads the signal and never publishes.
 */
function BrainStatus(props: { lineOnly?: boolean }) {
  const [statuses, setStatuses] = createSignal<PluginStatus[]>([]);
  try {
    useServiceBus("status", () => "plugin", "+", (payload) => {
      setStatuses((current) => mergeStatus(current, payload));
    });
  } catch {
    // A dead transport must not hide the status surface.
  }

  const rows = statusRows(statuses(), props.lineOnly === true);
  if (rows.length === 0) {
    return props.lineOnly === true ? null : <text fg="#888">No plugin status</text>;
  }
  return (
    <box flexDirection="column" width="100%">
      {rows.map((status) => (
        <text>{statusRowText(status)}</text>
      ))}
    </box>
  );
}

const tui: TuiPlugin = (api) => {
  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: () => <BrainStatus lineOnly />,
      home_bottom: () => <BrainStatus />,
    },
  });
  return Promise.resolve();
};

export default {
  id: "four-opencode-brain",
  tui,
};
