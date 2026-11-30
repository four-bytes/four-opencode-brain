// ---------------------------------------------------------------------------
// Throttled, rate-limited console logger — captured by opencode session log
// ---------------------------------------------------------------------------

import { createThrottle } from "@four-bytes/opencode-plugin-lib";

type LogLevel = "debug" | "info" | "warn" | "error";

const logThrottle = createThrottle();
let silent = false;
let _logClient: any = null;
let _logSink: ((level: LogLevel, line: string) => void) | null = null;
let _startupLogged = false;

export function setLogClient(client: any): void {
  _logClient = client;
  _startupLogged = false; // reset gate so startup message fires on the new client
}

/**
 * Extra destination for log lines when there is no V1 `client.app.log` — the V2
 * server part has none. The sink receives the already formatted line, after the
 * debug gate, throttle and `silent` suppression, so it never re-enables chatter
 * that V1 would have dropped. Pass `null` on dispose.
 */
export function setLogSink(sink: ((level: LogLevel, line: string) => void) | null): void {
  _logSink = sink;
}

function shouldLog(key: string, intervalMs: number = 60000): boolean {
  return logThrottle.allow(key, { intervalMs });
}

export function setSilent(val: boolean): void {
  silent = val;
}

export function log(
  level: LogLevel,
  key: string,
  msg: string,
  data?: Record<string, unknown>,
): void {
  if (level === "debug" && process.env.BRAIN_DEBUG !== "true") return;

  if (level === "warn" || level === "info") {
    if (!shouldLog(key, 60000)) return;
  }

  if (silent && level !== "error") return;

  const timestamp = new Date().toISOString();
  const prefix = `[brain] ${timestamp} ${level.toUpperCase()} ${key}`;
  const payload = data ? ` ${JSON.stringify(data)}` : "";
  const line = `${prefix} ${msg}${payload}`;

  // App.log output (plugin mode) — primary structured channel
  if (_logClient) {
    const appLevel = level === "warn" ? "warn" : level === "error" ? "error" : level === "debug" ? "debug" : "info";
    _logClient.app?.log({
      body: { service: key, level: appLevel, message: msg, extra: data },
    }).catch(() => {});
    // Debug messages go ONLY to app.log — skip console
    if (level === "debug") return;
    // In plugin mode, console output is ONLY valid for the initial startup "init" message.
    // All other logging goes through app.log() to avoid breaking the terminal UI.
    if (_startupLogged) return;
    if (key === "init") {
      _startupLogged = true;
      // Fall through to console output for the startup message only
    } else {
      return;
    }
  }

  // Console output — startup message (plugin mode), or all messages (CLI / standalone mode)
  // V2 has no `client.app.log`; its setup installs a console sink instead.
  if (!_logClient && _logSink) {
    _logSink(level, line);
    return;
  }
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else if (!silent) console.log(line);
}
