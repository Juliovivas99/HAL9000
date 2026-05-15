import type { Browser, BrowserContext, Page, BrowserContextOptions } from "playwright";
import { chromium } from "playwright";

export type BrowserCommand =
  | { op: "goto"; url: string; waitUntil?: "load" | "domcontentloaded" | "networkidle" }
  | { op: "click"; selector: string; timeoutMs?: number }
  | { op: "fill"; selector: string; value: string; timeoutMs?: number }
  | { op: "select"; selector: string; value: string; timeoutMs?: number }
  | { op: "scroll"; selector?: string; deltaY?: number }
  | { op: "waitFor"; selector: string; timeoutMs?: number }
  | { op: "screenshot"; fullPage?: boolean }
  | { op: "extract"; selector?: string; maxChars?: number }
  | { op: "close" };

export type BrowserCommandResult =
  | { ok: true; data?: Record<string, unknown> }
  | { ok: false; error: string };

type SessionEntry = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  lastUrl?: string;
};

const MAX_SESSIONS_DEFAULT = 8;

export class BrowserSessionPool {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly maxSessions: number;

  constructor(options?: { maxSessions?: number }) {
    this.maxSessions = options?.maxSessions ?? MAX_SESSIONS_DEFAULT;
  }

  async ensureSession(sessionId: string, storageState?: BrowserContextOptions["storageState"]) {
    if (this.sessions.has(sessionId)) return;
    if (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value as string | undefined;
      if (oldest) await this.closeSession(oldest);
    }
    const browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    const context = await browser.newContext({
      storageState,
    });
    const page = await context.newPage();
    this.sessions.set(sessionId, { browser, context, page });
  }

  async closeSession(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    await s.context.close().catch(() => undefined);
    await s.browser.close().catch(() => undefined);
    this.sessions.delete(sessionId);
  }

  async runCommand(sessionId: string, cmd: BrowserCommand): Promise<BrowserCommandResult> {
    try {
      await this.ensureSession(sessionId);
      const entry = this.sessions.get(sessionId);
      if (!entry) return { ok: false, error: "no_session" };
      const { page } = entry;

      switch (cmd.op) {
        case "goto": {
          await page.goto(cmd.url, { waitUntil: cmd.waitUntil ?? "domcontentloaded", timeout: 60_000 });
          entry.lastUrl = page.url();
          return { ok: true, data: { url: page.url(), title: await page.title() } };
        }
        case "click": {
          await page.click(cmd.selector, { timeout: cmd.timeoutMs ?? 30_000 });
          return { ok: true, data: { url: page.url() } };
        }
        case "fill": {
          await page.fill(cmd.selector, cmd.value, { timeout: cmd.timeoutMs ?? 30_000 });
          return { ok: true };
        }
        case "select": {
          await page.selectOption(cmd.selector, cmd.value, { timeout: cmd.timeoutMs ?? 30_000 });
          return { ok: true };
        }
        case "scroll": {
          if (cmd.selector) {
            await page.locator(cmd.selector).evaluate(
              (el: Element, delta: number) => (el as unknown as { scrollBy: (x: number, y: number) => void }).scrollBy(0, delta),
              cmd.deltaY ?? 400
            );
          } else {
            await page.mouse.wheel(0, cmd.deltaY ?? 400);
          }
          return { ok: true };
        }
        case "waitFor": {
          await page.waitForSelector(cmd.selector, { timeout: cmd.timeoutMs ?? 30_000 });
          return { ok: true };
        }
        case "screenshot": {
          const buf = await page.screenshot({ type: "png", fullPage: cmd.fullPage ?? false });
          return { ok: true, data: { screenshotBase64: buf.toString("base64"), url: page.url(), title: await page.title() } };
        }
        case "extract": {
          const maxChars = cmd.maxChars ?? 20_000;
          const text = cmd.selector
            ? await page.locator(cmd.selector).innerText({ timeout: 15_000 }).catch(() => "")
            : await page.innerText("body").catch(() => "");
          const clipped = text.length > maxChars ? text.slice(0, maxChars) + "\n...[truncated]" : text;
          return { ok: true, data: { text: clipped, url: page.url(), title: await page.title() } };
        }
        case "close": {
          await this.closeSession(sessionId);
          return { ok: true };
        }
        default:
          return { ok: false, error: "unknown_op" };
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, error: message };
    }
  }

  async exportStorageState(sessionId: string): Promise<object | undefined> {
    const entry = this.sessions.get(sessionId);
    if (!entry) return undefined;
    return entry.context.storageState();
  }

  listSessions(): string[] {
    return [...this.sessions.keys()];
  }
}
