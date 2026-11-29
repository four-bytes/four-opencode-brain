/** @jsxImportSource @opentui/solid */

import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui";
import { useSlotStatusBridge } from "@four-bytes/opencode-plugin-lib/tui";
import { StatusLine, StatusPanel } from "@four-bytes/opencode-plugin-lib/tui-components";

// Slot-safe status surface (#260, plugin-lib v0.12.2).
// useSlotStatusBridge must run inside a component the slot renderer mounts —
// never in the slot renderer function itself and never in a detached createRoot.
// It keeps the retained status signal in the renderer-owned root and asks the
// host for the next frame after every update.

function HomeStatus(props: { api: TuiPluginApi }) {
  const bridge = useSlotStatusBridge(props.api.renderer);
  return <StatusPanel statuses={bridge.statuses} />;
}

function SidebarStatus(props: { api: TuiPluginApi }) {
  const bridge = useSlotStatusBridge(props.api.renderer);
  return <StatusLine statuses={bridge.statuses} />;
}

const tui: TuiPlugin = (api) => {
  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: () => <SidebarStatus api={api} />,
      home_bottom: () => <HomeStatus api={api} />,
    },
  });
  return Promise.resolve();
};

export { HomeStatus, SidebarStatus };
export default {
  id: "four-opencode-brain",
  tui,
};
