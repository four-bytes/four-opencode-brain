/** @jsxImportSource @opentui/solid */

import { createSignal, Show } from "solid-js";
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui";
import type { RGBA } from "@opentui/core";
import { useServiceBus } from "@four-bytes/opencode-plugin-lib/tui";
import { ProgressBar, Spinner } from "@four-bytes/opencode-plugin-lib/tui-components";
import type { BrainStatusEvent } from "./event-bus";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { createHash } from "crypto";

/**
 * Derives a stable project ID from a directory path.
 * Uses FNV-1a 32-bit hash — works in both Bun (server) and TUI (browser).
 * Inlined from @four-bytes/opencode-plugin-lib to avoid npm publish dependency.
 */
function deriveProjectId(directory: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < directory.length; i++) {
    h ^= directory.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function BrainStatusBar(props: { variant: "sidebar" | "home"; api: TuiPluginApi; sessionId?: string }) {
  const [statusText, setStatusText] = createSignal("connecting…");
  const [version, setVersion] = createSignal("");
  const [current, setCurrent] = createSignal(0);
  const [total, setTotal] = createSignal(0);
  const [fg, setFg] = createSignal<string | RGBA>("");
  const [busy, setBusy] = createSignal(false);
  const [hasError, setHasError] = createSignal(false);
  let lastPoll = Date.now();

  const theme = () => props.api.theme.current;
  const connecting = () => (!version() || Date.now() - lastPoll > 2000) && !busy();
  const showProgress = () => busy() && current() > 0 && total() > 0;

  const handleStatus = (data: BrainStatusEvent) => {
    try {
      lastPoll = Date.now();
      setVersion(data.version ?? "");
      setHasError(false);

      if (data.status === "error") {
        setBusy(false);
        setStatusText(data.error || data.statusText || "error occurred");
        setFg(theme().error);
        setHasError(true);
      } else if (data.status === "init") {
        setBusy(true);
        setStatusText(data.statusText ?? "initializing…");
        setCurrent(0);
        setTotal(0);
        setFg(theme().warning);
      } else if (data.status === "busy") {
        setBusy(true);
        setCurrent(data.current ?? 0);
        setTotal(data.total ?? 0);
        setStatusText(data.statusText ?? "working…");
        setFg(theme().warning);
      } else {
        setCurrent(0);
        setTotal(0);
        setBusy(false);
        setStatusText("ready");
        setFg(theme().success);
      }
    } catch {
      setBusy(false);
      setStatusText("error occurred");
      setFg(theme().error);
      setHasError(true);
    }

  };

  // Discover the server's HTTP status port from the cache file
  const discoverPollEndpoint = (): string | undefined => {
    try {
      const scopes = [props.sessionId, props.api.state.path.directory].filter(Boolean) as string[];
      for (const scope of scopes) {
        const hash = createHash("sha256").update(scope).digest("hex").slice(0, 12);
        const portFile = join(homedir(), ".cache", "opencode", "brain", `status-port-${hash}.json`);
        if (existsSync(portFile)) {
          const data = JSON.parse(readFileSync(portFile, "utf-8"));
          if (data.port) return `http://127.0.0.1:${data.port}`;
        }
      }
    } catch { /* port file not found or not ready yet */ }
    return undefined;
  };

  const pollEndpoint = discoverPollEndpoint();

  // Reactive bus subscription — project-scoped (brain status is project-wide, not session-scoped).
  useServiceBus(
    "brain",
    () => deriveProjectId(props.api.state.path.directory),
    "status",
    (payload) => { handleStatus(payload as BrainStatusEvent); },
    pollEndpoint ? { pollEndpoint } : undefined,
  );

  const indicatorColor = () => connecting() ? theme().error : (hasError() ? theme().error : fg());
  const textColor = () => connecting() ? theme().error : theme().textMuted;

  // Single ProgressBar render site shared by both variants. Keeping the bar in
  // one declaration makes a second (orphan) mount in either variant impossible.
  const StatusProgress = (p: { barWidth: number }) => (
    <ProgressBar
      current={current()}
      total={total()}
      showLabel={false}
      width="auto"
      barWidth={p.barWidth}
      fillBg="#aaa"
      fillFg="#000"
    />
  );

  return (
    <box width="100%">
      <Show when={props.variant === "sidebar"}>
        {/* Sidebar: header row + status row (two-column: text left, bar right) */}
        <box width="100%" flexDirection="column">
          <box flexDirection="row">
            <text fg={theme().text}><b>Brain</b></text>
            <text fg={theme().textMuted}> 🧠 {version()}</text>
          </box>
          <box width="100%" flexDirection="row" justifyContent="space-between">
            <box flexDirection="row" flexShrink={1}>
              {busy() ? <Spinner fg={fg()} /> : <text fg={indicatorColor()}>•</text>}
              <text fg={textColor()}> {connecting() ? "connecting…" : statusText()}</text>
              <Show when={showProgress()}>
                <text fg={theme().textMuted}> {current()}/{total()}</text>
              </Show>
            </box>
            <Show when={showProgress()}>
              <box flexShrink={0}>
                <StatusProgress barWidth={12} />
              </box>
            </Show>
          </box>
        </box>
      </Show>
      <Show when={props.variant === "home"}>
        {/* Home: single compact row, centered */}
        <box width="100%" flexDirection="row" justifyContent="center">
          <text fg={theme().textMuted}>🧠 {version()} </text>
          {busy() ? <Spinner fg={fg()} /> : <text fg={indicatorColor()}>•</text>}
          <text fg={textColor()}> {connecting() ? "connecting…" : statusText()}</text>
          <Show when={showProgress()}>
            <text fg={theme().textMuted}> </text>
            <StatusProgress barWidth={10} />
          </Show>
        </box>
      </Show>
    </box>
  );
}

export { BrainStatusBar };

const tui: TuiPlugin = (api) => {
  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: (_ctx: any, props: any) => <BrainStatusBar api={api} variant="sidebar" sessionId={props.session_id} />,
      home_bottom: (_ctx: any, _props: any) => {
        const route = api.route.current;
        const sid = route.name === "session" && route.params ? (route.params as { sessionID?: string }).sessionID : undefined;
        return <BrainStatusBar api={api} variant="home" sessionId={sid} />;
      },
    },
  });
  return Promise.resolve();
};

export default {
  id: "four-opencode-brain",
  tui,
};
