// ---------------------------------------------------------------------------
// Config tests — BRAIN_INGEST_DELAY_MS / BRAIN_AUTO_INGEST (#258)
// ---------------------------------------------------------------------------

import { describe, expect, test } from "bun:test";

import { getConfig, resetConfig } from "../src/config";

const ENV_KEYS = [
  "BRAIN_HOME",
  "BRAIN_AUTO_INGEST",
  "BRAIN_INGEST_DELAY_MS",
  "BRAIN_DEBUG",
  "BRAIN_MAX_FILE_SIZE_MB",
  "BRAIN_CHUNK_MAX_TOKENS",
] as const;

/** Run `fn` with a clean, fully controlled env and a fresh config singleton. */
function withEnv(overrides: Partial<Record<(typeof ENV_KEYS)[number], string>>, fn: () => void): void {
  const saved = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) process.env[key] = value;
  }
  resetConfig();

  try {
    fn();
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetConfig();
  }
}

describe("ingest delay config", () => {
  test("defaults to 5000 ms", () => {
    withEnv({}, () => expect(getConfig().ingestDelayMs).toBe(5_000));
  });

  test("reads BRAIN_INGEST_DELAY_MS", () => {
    withEnv({ BRAIN_INGEST_DELAY_MS: "750" }, () => {
      expect(getConfig().ingestDelayMs).toBe(750);
    });
  });

  test("allows 0 (start immediately after the startup event)", () => {
    withEnv({ BRAIN_INGEST_DELAY_MS: "0" }, () => {
      expect(getConfig().ingestDelayMs).toBe(0);
    });
  });

  test("falls back to the default on negative or non-numeric values", () => {
    withEnv({ BRAIN_INGEST_DELAY_MS: "-5" }, () => {
      expect(getConfig().ingestDelayMs).toBe(5_000);
    });
    withEnv({ BRAIN_INGEST_DELAY_MS: "soon" }, () => {
      expect(getConfig().ingestDelayMs).toBe(5_000);
    });
  });

  test("empty value falls back to the default", () => {
    withEnv({ BRAIN_INGEST_DELAY_MS: "" }, () => {
      expect(getConfig().ingestDelayMs).toBe(5_000);
    });
  });
});

describe("auto-ingest switch", () => {
  test("BRAIN_AUTO_INGEST=false still disables auto-ingest completely", () => {
    withEnv({ BRAIN_AUTO_INGEST: "false" }, () => {
      expect(getConfig().autoIngest).toBe(false);
    });
  });

  test("BRAIN_AUTO_INGEST=false keeps the delay configurable", () => {
    withEnv({ BRAIN_AUTO_INGEST: "false", BRAIN_INGEST_DELAY_MS: "0" }, () => {
      const config = getConfig();
      expect(config.autoIngest).toBe(false);
      expect(config.ingestDelayMs).toBe(0);
    });
  });

  test("auto-ingest defaults to enabled", () => {
    withEnv({}, () => expect(getConfig().autoIngest).toBe(true));
  });
});
