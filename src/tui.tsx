/** @jsxImportSource @opentui/solid */

import type { TuiPlugin } from "@opencode-ai/plugin/tui";
import { usePluginStatuses } from "@four-bytes/opencode-plugin-lib/tui";
import { StatusLine, StatusPanel } from "@four-bytes/opencode-plugin-lib/tui-components";

/**
 * Brain's TUI surface.
 *
 * Plugin-lib owns the status UI and the single-render guard: only one
 * StatusPanel (home) and one StatusLine (sidebar) render, even when other
 * plugins mount the same components. Brain keeps no local status row of its
 * own — it reports through `reportStatus` (see src/status.ts).
 *
 * There is deliberately no local connection placeholder: statuses are retained on
 * the bus and replayed by the server when a session attaches, so a restart
 * cannot leave the row stuck waiting for an event that never arrives.
 */
const tui: TuiPlugin = (api) => {
  const statuses = usePluginStatuses();

  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: () => <StatusLine statuses={statuses()} />,
      home_bottom: () => <StatusPanel statuses={statuses()} />,
    },
  });
  return Promise.resolve();
};

export default {
  id: "four-opencode-brain",
  tui,
};
