import { describe, expect, it } from "vitest";
import { AgentEventSchema } from "./schema.js";

describe("AgentEventSchema", () => {
  it("parses token_delta", () => {
    const e = AgentEventSchema.parse({
      v: 1,
      sessionId: "550e8400-e29b-41d4-a716-446655440000",
      seq: 0,
      ts: new Date().toISOString(),
      type: "token_delta",
      payload: { text: "hi" },
    });
    expect(e.type).toBe("token_delta");
  });
});
