/** @jsxImportSource @opentui/solid */

import type { RGBA } from "@opentui/core";
import type { TuiPlugin, TuiPluginApi, TuiThemeCurrent } from "@opencode-ai/plugin/tui";
import { Plugin } from "@opencode/plugin/tui";
import { useSlotStatusBridge, type SlotRendererLike } from "@four-bytes/opencode-plugin-lib/tui";
import {
  StatusLine,
  StatusPanel,
  statusThemeFromOpencode,
  type OpencodeThemeColors,
} from "@four-bytes/opencode-plugin-lib/tui-components";
import { VERSION } from "./shared";

/** Brain's own status channel: `status/plugin/brain` (never the wildcard). */
export const BRAIN_PLUGIN_ID = "brain";

/**
 * Either host's theme surface: V1 `api.theme.current` (flat tokens) or V2
 * `context.theme` (`@opencode/theme` `ResolvedTheme`, nested tokens).
 *
 * plugin-lib >= 0.15 `statusThemeFromOpencode` reads both shapes — flat token
 * first, nested `text.feedback.*.base` / `border.base` / `hue.accent[500]`
 * second — so no per-host colour mapping lives in this file.
 */
export type HostTheme = OpencodeThemeColors | TuiThemeCurrent;

/**
 * Normalised host surface — the only thing the components read, so one body
 * serves both host generations:
 *
 * - V1: `api.theme.current` + `api.renderer`
 * - V2: `context.theme` + `context.renderer`
 */
export interface BrainStatusHost {
  readonly theme: HostTheme;
  /**
   * Base text colour, so the identity header uses the theme's text token on
   * both hosts instead of the renderer default: V1 `api.theme.current.text`,
   * V2 `context.theme.text.base`.
   */
  readonly text: string | RGBA;
  /** Repaint handle; both hosts expose `requestRender`. */
  readonly renderer?: SlotRendererLike;
  /** V2 slot input. Reserved: brain's status is project-scoped, not per session. */
  readonly sessionID?: string;
}

/** Theme for the status components, whichever host supplied it. */
function statusTheme(host: BrainStatusHost) {
  // V2's ResolvedTheme is structurally the nested part of OpencodeThemeColors;
  // V1's flat tokens are the flat part. The library resolves flat → nested.
  return statusThemeFromOpencode(host.theme as OpencodeThemeColors);
}

/** V1 host surface → the normalised one. */
export function hostFromV1(api: TuiPluginApi): BrainStatusHost {
  return {
    theme: api.theme.current,
    text: api.theme.current.text,
    renderer: api.renderer,
  };
}

export interface BrainStatusProps {
  host: BrainStatusHost;
}

/**
 * Home panel. Shows only brain's own status: plugins are independent (#262).
 *
 * Both components ask the plugin-lib registry for `{ plugin: "brain" }`; the
 * registry returns one shared instance, so home and sidebar share one store,
 * one bus connection and one signal. plugin-lib coalesces repaints (at most one
 * per frame), throttles progress to <= 10/s, keeps one stable status object per
 * plugin and reuses a single in-process bus fallback (#82), so this file adds no
 * explicit render request, no array rebuild and no own subscription.
 */
export function HomeStatus(props: BrainStatusProps) {
  const bridge = useSlotStatusBridge(props.host.renderer, { plugin: BRAIN_PLUGIN_ID });
  return (
    <StatusPanel
      statuses={bridge.statuses}
      theme={statusTheme(props.host)}
      emptyText={`🧠 ${VERSION}`}
    />
  );
}

/**
 * Session sidebar line; same shared bridge and theme as the home panel.
 * Idle: one identity row `Brain 🧠 <version>` (#255), the label in the host's
 * base text token (#283). Busy / warn / error: the stacked StatusLine — row 1
 * symbol + `Brain` + progress bar, row 2 the detail at full width (#292).
 * plugin-lib >= 0.17 switches between both (`label` / `idleText`), so this file
 * keeps no own reactive state (#262 guards).
 */
export function SidebarStatus(props: BrainStatusProps) {
  const bridge = useSlotStatusBridge(props.host.renderer, { plugin: BRAIN_PLUGIN_ID });
  return (
    <StatusLine
      statuses={bridge.statuses}
      theme={statusTheme(props.host)}
      label="Brain"
      labelColor={props.host.text}
      idleText={`🧠 ${VERSION}`}
    />
  );
}

/** Sidebar slot: the identity row and the status share one StatusLine (#292). */
export function SidebarSlot(props: BrainStatusProps) {
  return (
    <box width="100%" flexDirection="column">
      <SidebarStatus host={props.host} />
    </box>
  );
}

// ---------------------------------------------------------------------------
// V1 entry: `api.slots.register` with the V1 slot names (`sidebar_content`,
// `home_bottom`). Unchanged behaviour for OpenCode 1.x TUI hosts.
// ---------------------------------------------------------------------------

const tui: TuiPlugin = (api) => {
  const host = hostFromV1(api);
  api.slots.register({
    order: 60,
    slots: {
      sidebar_content: () => <SidebarSlot host={host} />,
      home_bottom: () => <HomeStatus host={host} />,
    },
  });
  return Promise.resolve();
};

// ---------------------------------------------------------------------------
// V2 entry: `context.ui.slot` with the V2 slot paths. V2 has no `order` and no
// V1 slot names; `sidebar_content` → `sidebar.content` and `home_bottom` →
// `home.footer` (there is no home body slot in the V2 tree, so the additive
// claim lands in the footer, like go-meter's sidebar row).
// ---------------------------------------------------------------------------

const v2Plugin = Plugin.define({
  id: "four-opencode-brain",
  setup(context) {
    const host: BrainStatusHost = {
      theme: context.theme,
      text: context.theme.text.base,
      renderer: context.renderer,
    };

    const sidebar = context.ui.slot({
      append: "sidebar.content",
      render: (input) => <SidebarSlot host={{ ...host, sessionID: input.sessionID }} />,
    });
    const home = context.ui.slot({
      append: "home.footer",
      render: () => <HomeStatus host={host} />,
    });

    // Releasing a claim removes it; the host tears both down on unload. The
    // `released` guard makes a second (belt-and-braces) cleanup a no-op.
    let released = false;
    return () => {
      if (released) return;
      released = true;
      sidebar();
      home();
    };
  },
});

// Dual export, same shape as the server entry: V2 picks `setup`, V1 picks
// `tui`. `id` is shared so both hosts key the plugin identically.
export default {
  ...v2Plugin,
  tui,
};

// Named exports for tests / advanced wiring.
export { v2Plugin, tui };
