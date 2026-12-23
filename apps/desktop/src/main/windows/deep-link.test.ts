import { flush } from "@g-bot/core/test-async";
import { getLogger } from "@g-bot/logging";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractDeepLinkFromArgv,
  extractMcpOAuthLinkFromArgv,
  extractSsoLinkFromArgv,
  navigateWindowToDeepLink,
  parseDeepLink,
  parseMcpOAuthLink,
  parseSsoLink,
  resolveDeepLinkTarget,
} from "./deep-link.js";

describe("parseDeepLink", () => {
  it("parses valid gbot://app/<botId> links with optional query and hash", () => {
    expect(parseDeepLink("gbot://app/c000000000000000000000001")).toEqual({
      botId: "c000000000000000000000001",
      search: "",
      hash: "",
    });
    expect(parseDeepLink("gbot://app/bot_1-Alpha?m=msg_42&routine=r1#bottom")).toEqual({
      botId: "bot_1-Alpha",
      search: "?m=msg_42&routine=r1",
      hash: "#bottom",
    });
    expect(parseDeepLink("GBOT://APP/BotCase123")).toEqual({
      botId: "BotCase123",
      search: "",
      hash: "",
    });
  });

  it.each([
    ["empty string", ""],
    ["non-gbot scheme", "https://example.com/app/bot-1"],
    ["javascript scheme", "javascript:alert(1)"],
    ["opaque gbot without slashes", "gbot:app/bot-1"],
    ["unknown host billing", "gbot://billing"],
    ["unknown host sign-in", "gbot://sign-in"],
    ["unknown host mcp-oauth", "gbot://mcp-oauth?code=123"],
    ["arbitrary origin host", "gbot://evil.example/app/bot-1"],
    ["missing bot id", "gbot://app"],
    ["empty bot id", "gbot://app/"],
    ["trailing slash", "gbot://app/bot-1/"],
    ["extra path segments", "gbot://app/bot-1/settings"],
    ["protocol-relative path", "gbot://app//evil.example"],
    ["dot traversal", "gbot://app/.."],
    ["nested dot traversal", "gbot://app/bot-1/../billing"],
    ["encoded traversal", "gbot://app/..%2Fbilling"],
    ["encoded slash", "gbot://app/bot%2Fother"],
    ["backslash in path", "gbot://app/bot\\other"],
    ["embedded credentials", "gbot://user:pass@app/bot-1"],
    ["embedded user only", "gbot://user@app/bot-1"],
    ["explicit port", "gbot://app:8443/bot-1"],
    ["reserved route board", "gbot://app/board"],
    ["reserved route artifacts", "gbot://app/artifacts"],
    ["reserved route group prefix", "gbot://app/g"],
    ["reserved route nav link prefix", "gbot://app/x"],
    ["reserved route case-insensitive", "gbot://app/BOARD"],
    ["control char newline", "gbot://app/bot-1\n"],
    ["control char null", "gbot://app/bot-1\u0000"],
    ["leading whitespace", " gbot://app/bot-1"],
    ["embedded space", "gbot://app/bot 1"],
    ["overlong bot id", `gbot://app/${"a".repeat(201)}`],
  ])("rejects %s", (_label, input) => {
    expect(parseDeepLink(input)).toBeNull();
  });
});

describe("extractDeepLinkFromArgv", () => {
  it("picks the last valid deep link and ignores invalid gbot links or flags", () => {
    expect(
      extractDeepLinkFromArgv([
        "/usr/bin/gbot",
        "gbot://app/bot-first",
        "gbot://billing",
        "--flag=gbot://app/ignored",
        "gbot://app/bot-second",
      ]),
    ).toEqual({
      botId: "bot-second",
      search: "",
      hash: "",
    });
  });

  it("returns null when no valid deep link is present", () => {
    expect(
      extractDeepLinkFromArgv(["GBot.exe", "--headless", "gbot://billing", "https://x.test"]),
    ).toBeNull();
  });
});

describe("parseSsoLink", () => {
  it("reads the attempt, the page to open, the provider's refusal and the one-time code", () => {
    expect(
      parseSsoLink(
        "gbot://sso?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example%2Fapp&code=code_1",
      ),
    ).toEqual({
      nonce: "6f1c",
      returnTo: "https://gbot.example/app",
      error: null,
      code: "code_1",
    });
    expect(
      parseSsoLink(
        "GBOT://SSO?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example%2Fsign-in&error=access_denied",
      ),
    ).toEqual({
      nonce: "6f1c",
      returnTo: "https://gbot.example/sign-in",
      error: "access_denied",
      code: null,
    });
    // A code the server would not have issued is dropped, so the page lands without a session.
    expect(
      parseSsoLink(
        "gbot://sso?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example&code=has%20spaces",
      ),
    ).toMatchObject({ code: null });
  });

  it.each([
    ["empty string", ""],
    ["a bot deep link", "gbot://app/bot-1"],
    ["no nonce", "gbot://sso?returnTo=https%3A%2F%2Fgbot.example"],
    ["no page to open", "gbot://sso?nonce=6f1c"],
    [
      "a nonce with other characters",
      "gbot://sso?nonce=6f%2Fc&returnTo=https%3A%2F%2Fgbot.example",
    ],
    ["two slashes", "gbot://sso//?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"],
    ["a path under sso", "gbot://sso/done?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"],
    ["a port", "gbot://sso:8443?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"],
    ["credentials", "gbot://u:p@sso?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"],
    ["leading whitespace", " gbot://sso?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"],
  ])("rejects %s", (_label, input) => {
    expect(parseSsoLink(input)).toBeNull();
  });

  it("is not a bot deep link", () => {
    expect(
      parseDeepLink("gbot://sso?nonce=6f1c&returnTo=https%3A%2F%2Fgbot.example"),
    ).toBeNull();
  });
});

describe("extractSsoLinkFromArgv", () => {
  it("picks the last valid sign-in return and ignores flags and bot links", () => {
    expect(
      extractSsoLinkFromArgv([
        "GBot.exe",
        "--flag=gbot://sso?nonce=ignored&returnTo=https%3A%2F%2Fgbot.example",
        "gbot://app/bot-1",
        "gbot://sso?nonce=first&returnTo=https%3A%2F%2Fgbot.example",
        "gbot://sso?nonce=&returnTo=https%3A%2F%2Fgbot.example",
      ]),
    ).toEqual({
      nonce: "first",
      returnTo: "https://gbot.example",
      error: null,
      code: null,
    });
    expect(extractSsoLinkFromArgv(["GBot.exe", "gbot://app/bot-1"])).toBeNull();
  });
});

describe("resolveDeepLinkTarget", () => {
  it("resolves against the configured server origin and never lets the link pick an origin", () => {
    const link = parseDeepLink("gbot://app/bot-123?m=msg-9#top");
    expect(link).not.toBeNull();
    expect(resolveDeepLinkTarget(link!, "https://gbot.example:8443/some/old/path")).toBe(
      "https://gbot.example:8443/app/bot-123?m=msg-9#top",
    );
    expect(resolveDeepLinkTarget(link!, "http://127.0.0.1:45173")).toBe(
      "http://127.0.0.1:45173/app/bot-123?m=msg-9#top",
    );
  });

  it("returns null when no valid http(s) target server is configured", () => {
    const link = parseDeepLink("gbot://app/bot-123")!;
    expect(resolveDeepLinkTarget(link, null)).toBeNull();
    expect(resolveDeepLinkTarget(link, "")).toBeNull();
    expect(resolveDeepLinkTarget(link, "not-a-url")).toBeNull();
    expect(resolveDeepLinkTarget(link, "file:///tmp/index.html")).toBeNull();
    expect(resolveDeepLinkTarget(link, "data:text/html,hi")).toBeNull();
  });
});

describe("navigateWindowToDeepLink", () => {
  function fakeWindow(currentUrl = "https://gbot.example/app/other") {
    const loadURL = vi.fn(() => Promise.resolve());
    return {
      isDestroyed: vi.fn(() => false),
      webContents: {
        getURL: vi.fn(() => currentUrl),
        isLoadingMainFrame: vi.fn(() => false),
        loadURL,
      },
    } as unknown as BrowserWindow & {
      webContents: {
        isLoadingMainFrame: ReturnType<typeof vi.fn>;
        loadURL: ReturnType<typeof vi.fn>;
      };
    };
  }

  it("loads the resolved in-app URL on the existing window", () => {
    const win = fakeWindow("https://gbot.example/app/other");
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://gbot.example")).toBe(true);
    expect(win.webContents.loadURL).toHaveBeenCalledWith("https://gbot.example/app/bot-42");
  });

  it("skips reloading when the window is already on the exact target URL", () => {
    const win = fakeWindow("https://gbot.example/app/bot-42");
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://gbot.example")).toBe(true);
    expect(win.webContents.loadURL).not.toHaveBeenCalled();
  });

  it("loads the latest target when a navigation is already in progress", () => {
    const win = fakeWindow("https://gbot.example/app/bot-42");
    win.webContents.isLoadingMainFrame.mockReturnValue(true);
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://gbot.example")).toBe(true);
    expect(win.webContents.loadURL).toHaveBeenCalledWith("https://gbot.example/app/bot-42");
  });

  it("returns false when the window is destroyed or no target server is set", () => {
    const destroyed = fakeWindow();
    (destroyed.isDestroyed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(destroyed, link, "https://gbot.example")).toBe(false);
    expect(destroyed.webContents.loadURL).not.toHaveBeenCalled();

    const alive = fakeWindow();
    expect(navigateWindowToDeepLink(alive, link, null)).toBe(false);
    expect(alive.webContents.loadURL).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ignores ERR_ABORTED navigation aborts without logging a warning", async () => {
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const win = fakeWindow();
    const aborted = Object.assign(new Error("ERR_ABORTED"), { code: "ERR_ABORTED", errno: -3 });
    win.webContents.loadURL.mockRejectedValueOnce(aborted);
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://gbot.example")).toBe(true);
    await flush();
    expect(warn).not.toHaveBeenCalled();
  });

  it("logs unexpected load failures through bestEffort", async () => {
    const warn = vi.spyOn(getLogger(), "warn").mockImplementation(() => undefined);
    const win = fakeWindow();
    const failure = new Error("ERR_CONNECTION_REFUSED");
    win.webContents.loadURL.mockRejectedValueOnce(failure);
    const link = parseDeepLink("gbot://app/bot-42")!;
    expect(navigateWindowToDeepLink(win, link, "https://gbot.example")).toBe(true);
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith("best effort failed: navigate to desktop deep link", {
        error: failure,
      });
    });
  });
});

describe("parseMcpOAuthLink", () => {
  it("parses desktop MCP OAuth codes and refusals", () => {
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=desktop-1&code=abc")).toEqual({
      state: "desktop-1",
      code: "abc",
    });
    expect(parseMcpOAuthLink("gbot://mcp-oauth/?state=desktop-1&code=abc")).toEqual({
      state: "desktop-1",
      code: "abc",
    });
    expect(parseMcpOAuthLink("GBOT://MCP-OAUTH?state=desktop-1&error=access_denied")).toEqual({
      state: "desktop-1",
      code: null,
    });
    expect(
      extractMcpOAuthLinkFromArgv(["GBot", "gbot://mcp-oauth?state=desktop-2&code=xyz"]),
    ).toEqual({
      state: "desktop-2",
      code: "xyz",
    });
  });

  it("rejects non-desktop states, duplicate parameters, and malformed links", () => {
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=mobile-1&code=abc")).toBeNull();
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=desktop-1&code=a&code=b")).toBeNull();
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=desktop-1&code=a&error=denied")).toBeNull();
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=desktop-1")).toBeNull();
    expect(parseMcpOAuthLink("gbot://mcp-oauth?state=desktop-1&code=abc\n")).toBeNull();
  });
});
