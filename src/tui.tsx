/** @jsxImportSource @opentui/solid */

import { createSignal, Show } from "solid-js";
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui";
import type { RGBA } from "@opentui/core";
import { useServiceBus } from "@four-bytes/opencode-plugin-lib/tui";
import { ProgressBar, Spinner, statusThemeFromOpencode } from "@four-bytes/opencode-plugin-lib/tui-components";
import type { PluginStatus } from "@four-bytes/opencode-plugin-lib/tui";
import { VERSION } from "./shared";

/** Pure mapping from the shared plugin status payload to the row's view state. */
export interface StatusView {
  statusText: string;
  current: number;
  total: number;
  tone: "success" | "warning" | "error";
  busy: boolean;
  hasError: boolean;
}

/** True for the plugin-lib clear payload (`{ plugin, cleared: true, ts }`). */
export function isStatusCleared(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && (raw as { cleared?: unknown }).cleared === true;
}

export function statusView(data: PluginStatus): StatusView {
  const progress = data.progress;
  const current =
    typeof progress?.current === "number" && Number.isFinite(progress.current) ? progress.current : 0;
  const total =
    typeof progress?.total === "number" && Number.isFinite(progress.total) && progress.total > 0
      ? progress.total
      : 0;
  if (data.state === "error") {
    return { statusText: data.summary || "error occurred", current: 0, total: 0, tone: "error", busy: false, hasError: true };
  }
  if (data.state === "busy") {
    return { statusText: data.summary || "working…", current, total, tone: "warning", busy: true, hasError: false };
  }
  if (data.state === "warn") {
    return { statusText: data.summary || "warning", current: 0, total: 0, tone: "warning", busy: false, hasError: false };
  }
  return { statusText: data.summary || "ready", current: 0, total: 0, tone: "success", busy: false, hasError: false };
}

function BrainStatusBar(props: { variant: "sidebar" | "home"; api: TuiPluginApi }) {
  const [statusText, setStatusText] = createSignal("connecting…");
  const [current, setCurrent] = createSignal(0);
  const [total, setTotal] = createSignal(0);
  const [fg, setFg] = createSignal<string | RGBA>("");
  const [busy, setBusy] = createSignal(false);
  const [hasError, setHasError] = createSignal(false);
  const [hasStatus, setHasStatus] = createSignal(false);

  const theme = () => props.api.theme.current;
  // Push-only bus: "connecting" means no status has arrived yet. The old HTTP
  // poll fallback is gone, so wall-clock staleness would wrongly mask a final
  // ok/warn/error summary. The version is a build-time constant, so the row
  // shows it before the first publish and when no publish ever arrives.
  const connecting = () => !hasStatus();
  const showProgress = () => busy() && current() > 0 && total() > 0;

  const handleStatus = (data: unknown) => {
    if (isStatusCleared(data)) {
      setHasStatus(false);
      setStatusText("connecting…");
      setCurrent(0);
      setTotal(0);
      setBusy(false);
      setHasError(false);
      setFg("");
      return;
    }
    try {
      const view = statusView(data as PluginStatus);
      setHasStatus(true);
      setHasError(view.hasError);
      setBusy(view.busy);
      setStatusText(view.statusText);
      setCurrent(view.current);
      setTotal(view.total);
      setFg(view.tone === "error" ? theme().error : view.tone === "warning" ? theme().warning : theme().success);
    } catch {
      setBusy(false);
      setStatusText("error occurred");
      setFg(theme().error);
      setHasError(true);
    }
  };

  // Brain publishes on the shared plugin-lib status channel `status/plugin/brain`.
  // The callback writes Solid signals owned by this mounted component, so the host
  // renderer repaints the row on every update — the pre-PR behaviour.
  useServiceBus("status", () => "plugin", "brain", (payload) => {
    handleStatus(payload);
  });

  const indicatorColor = () => (connecting() ? theme().error : hasError() ? theme().error : fg());
  const textColor = () => (connecting() ? theme().error : theme().textMuted);

  // Theme colours as hex (plugin-lib #83): busy → info, track → backgroundElement.
  // The bar only shows while busy; its label colour is picked for contrast.
  // Plain accessor on purpose (no memo): the #255 guard keeps extra reactive nodes out of the row.
  const colors = () => statusThemeFromOpencode(theme());

  // Single ProgressBar render site shared by both variants. Keeping the bar in
  // one declaration makes a second (orphan) mount in either variant impossible.
  const StatusProgress = (p: { barWidth: number }) => (
    <ProgressBar
      current={current()}
      total={total()}
      showLabel={false}
      width="auto"
      barWidth={p.barWidth}
      fillBg={colors().busy}
      unfillBg={colors().track}
    />
  );

  return (
    <box width="100%">
      <Show when={props.variant === "sidebar"}>
        <box width="100%" flexDirection="column">
          <box flexDirection="row">
            <text fg={theme().text}><b>Brain</b></text>
            <text fg={theme().textMuted}> 🧠 {VERSION}</text>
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
        <box width="100%" flexDirection="row" justifyContent="center">
          <text fg={theme().textMuted}>🧠 {VERSION} </text>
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
      sidebar_content: () => <BrainStatusBar api={api} variant="sidebar" />,
      home_bottom: () => <BrainStatusBar api={api} variant="home" />,
    },
  });
  return Promise.resolve();
};

export default {
  id: "four-opencode-brain",
  tui,
};
