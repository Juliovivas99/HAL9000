import { describe, expect, it } from "vitest";
import { BrowserSessionPool } from "@hal/browser-runtime";

const skip = process.env.CI === "true" || process.env.SKIP_BROWSER_INTEGRATION === "1";

describe("BrowserSessionPool", () => {
  const run = skip ? it.skip : it;

  run("goto example.com", async () => {
    const pool = new BrowserSessionPool({ maxSessions: 2 });
    const key = "test-session::default";
    const res = await pool.runCommand(key, { op: "goto", url: "https://example.com" });
    expect(res.ok).toBe(true);
    const shot = await pool.runCommand(key, { op: "screenshot" });
    expect(shot.ok).toBe(true);
    if (shot.ok && shot.data?.screenshotBase64) {
      expect(String(shot.data.screenshotBase64).length).toBeGreaterThan(50);
    }
    await pool.runCommand(key, { op: "close" });
  }, 60_000);
});
