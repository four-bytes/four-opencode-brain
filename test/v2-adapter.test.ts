// ---------------------------------------------------------------------------
// OpenCode V2 adapter — direct unit tests for the schema/result/context helpers.
// ---------------------------------------------------------------------------

import { describe, expect, test } from "bun:test";
import { tool } from "@opencode-ai/plugin";
import {
  toJsonSchema,
  toV2Registration,
  toV2Result,
  v1ToolContext,
  type V2ToolContext,
} from "../src/v2-adapter";

function makeV2ToolContext(): V2ToolContext {
  return {
    sessionID: "session",
    messageID: "message",
    agent: "build",
    signal: new AbortController().signal,
  };
}

describe("toJsonSchema", () => {
  test("emits an object schema without a dialect marker and keeps defaults optional", () => {
    const schema = toJsonSchema({
      name: tool.schema.string(),
      path: tool.schema.string().default("."),
    }) as {
      type: string;
      $schema?: unknown;
      properties: Record<string, { default?: unknown }>;
      required?: string[];
    };

    expect(schema.type).toBe("object");
    expect(schema.$schema).toBeUndefined();
    expect(schema.properties.path.default).toBe(".");
    // A defaulted field is filled by zod, so it must not be required for the model.
    expect(schema.required ?? []).not.toContain("path");
    expect(schema.required ?? []).toContain("name");
  });
});

describe("toV2Result", () => {
  test("passes a bare string through as content with no metadata", () => {
    const result = toV2Result("x");
    expect(result).toEqual({ content: "x" });
    expect("metadata" in result).toBe(false);
  });

  test("keeps wrapped output and metadata", () => {
    const result = toV2Result({ output: "wrapped", metadata: { answer: 42 } });
    expect(result).toEqual({ content: "wrapped", metadata: { answer: 42 } });
  });

  test("omits the metadata key when the V1 result has none", () => {
    const result = toV2Result({ output: "plain" });
    expect(result).toEqual({ content: "plain" });
    expect("metadata" in result).toBe(false);
  });
});

describe("toV2Registration", () => {
  test("re-parses input through zod so defaults apply", async () => {
    const definition = tool({
      description: "echo the resolved path",
      args: { path: tool.schema.string().default(".") },
      execute: async (args) => args.path,
    });

    const registration = toV2Registration("echo", definition, {
      directory: "/repo",
      worktree: "/repo",
    });

    const result = await registration.execute({}, makeV2ToolContext());
    expect(result.content).toBe(".");
  });
});

describe("v1ToolContext", () => {
  test("reads the V2 signal lazily, only when abort is accessed", () => {
    let reads = 0;
    const signal = new AbortController().signal;
    const context: V2ToolContext = {
      sessionID: "session",
      messageID: "message",
      agent: "build",
      get signal() {
        reads++;
        return signal;
      },
    };

    const toolContext = v1ToolContext("/repo", context);
    // Building the context must not opt the tool into cooperative stop.
    expect(reads).toBe(0);

    expect(toolContext.abort).toBe(signal);
    expect(reads).toBe(1);
  });
});
