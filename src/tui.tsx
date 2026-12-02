/** @jsxImportSource @opentui/solid */

import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui";
import { useSlotStatusBridge } from "@four-bytes/opencode-plugin-lib/tui";
import {
  StatusLine,
  StatusPanel,
  statusThemeFromOpencode,
} from "@four-bytes/opencode-plugin-lib/tui-components";
import { VERSION } from "./shared";

/** Brain's own status channel: `status/plugin/brain` (never the wildcard). */
export const BRAIN_PLUGIN_ID = "brain";

export interface BrainStatusProps {
  api: TuiPluginApi;
}

/**
 * Home panel. Shows only brain's own status: plugins are independent (#262).
 *
 * Both components ask the plugin-lib registry for `{ plugin: "brain" }`; the
 * registry returns one shared instance, so home and sidebar share one store,
 * one bus connection and one signal. plugin-lib v0.13.0 coalesces repaints (at
 * most one per frame), throttles progress to <= 10/s, keeps one stable status
 * object per plugin and reuses a single in-process bus fallback (#82), so this
 * file adds no explicit render request, no array rebuild and no own
 * subscription.
 */
export function HomeStatus(props: BrainStatusProps) {
  const bridge = useSlotStatusBridge(props.api.renderer, { plugin: BRAIN_PLUGIN_ID });
  return (
    <StatusPanel
      statuses={bridge.statuses}
      theme={statusThemeFromOpencode(props.api.theme.current)}
      emptyText={`🧠 ${VERSION}`}
    />
  );
}

/** Session sidebar line; same shared bridge and theme as the home panel. */
export function SidebarStatus(props: BrainStatusProps) {
  const bridge = useSlotStatusBridge(props.api.renderer, { plugin: BRAIN_PLUGIN_ID });
  return (
    <StatusLine
      statuses={bridge.statuses}
      theme={statusThemeFromOpencode(props.api.theme.current)}
    />
  );
}

/** Sidebar slot: keeps the #255 identity header, then the shared StatusLine. */
export function SidebarSlot(props: { api: TuiPluginApi }) {
  return (
    <box width="100%" flexDirection="column">
      <box flexDirection="row">
        <text fg={props.api.theme.current.text}><b>Brain</b></text>
        <text fg={props.api.theme.current.textMuted}> 🧠 {VERSION}</text>
      </box>
      <SidebarStatus api={props.api} />
    </box>
  );
}

const tui: TuiPlugin = (api) => {
  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: () => <SidebarSlot api={api} />,
      home_bottom: () => <HomeStatus api={api} />,
    },
  });
  return Promise.resolve();
};

export default {
  id: "four-opencode-brain",
  tui,
};
