// ---------------------------------------------------------------------------
// Tests for brain_search tool definition — task-dependent retrieval contract
// ---------------------------------------------------------------------------

import { expect, test, describe } from "bun:test";
import plugin from "../src/four-opencode-brain";
import { resetConfig } from "../src/config";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

describe("brain_search — tool definition", () => {
  test("describes semantic/recall search and the detail escape hatch", async () => {
    const originalHome = process.env.HOME;
    const originalBrainHome = process.env.BRAIN_HOME;
    const tempDir = mkdtempSync(join(tmpdir(), "brain-retrieval-test-"));
    process.env.HOME = tempDir;
    process.env.BRAIN_HOME = tempDir;
    resetConfig();
    try {
      const result = await plugin.server({
        client: {} as any,
        project: "test",
        directory: "/tmp",
        $: {} as any,
      });

      const tool = result.tool.brain_search;
      expect(tool).toBeDefined();
      expect(tool.description).toMatch(/semantic\/recall/i);
      expect(tool.description).toMatch(/grep\/glob\/LSP/i);
      expect(tool.args.detail).toBeDefined();
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalBrainHome === undefined) delete process.env.BRAIN_HOME;
      else process.env.BRAIN_HOME = originalBrainHome;
      resetConfig();
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 20000);
});
