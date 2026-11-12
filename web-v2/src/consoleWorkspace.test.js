/*
 * code is far away from bugs with Hatsune Miku protecting
 * With Miku's leek and song, bugs fade into silence.
 *
 * Miku Guardian in VSCode
 *               39       39
 *              ┏┓       ┏┓
 *             ┏┛┻━━━━━━━┛┻┓
 *         ♪━━━┫   ◕   ◕   ┣━━━♪
 *             ┃     ▽     ┃
 *             ┃  ネギ ミク ┃
 *             ┗━┓       ┏━┛
 *               ┃       ┗━━━━━┓
 *               ┃  Sing Code  ┣━┓
 *               ┃  Kill BUGs  ┏━┛
 *               ┃  Build OK   ┃
 *               ┗┓┓┏━━━━━━━┳┓┏┛
 *                ┃┫┫       ┃┫┫
 *                ┗┻┛       ┗┻┛
 *
 *         ♪ Miku Miku ni shite ageru ♪
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
function harness() {
    const source = readFileSync(new URL("./consoleWorkspace.ts", import.meta.url), "utf8");
    // Exercise the actual workspace timing and prompt code without an xterm DOM.
    const policyCode = source
        .slice(source.indexOf("const sessions ="), source.indexOf("async function refreshSshSessionPolicy"))
        .replaceAll("export function ", "function ");
    const confirm = vi.fn().mockResolvedValue(false);
    const sandbox = {
        Date, console, WebSocket: { OPEN: 1, CONNECTING: 0 },
        window: { setTimeout, clearTimeout }, showUiConfirm: confirm,
        updateSessionChrome: vi.fn(), renderTabs: vi.fn(),
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(ts.transpile(policyCode + `
    globalThis.api = { sessions, contentSessions, updateSessionFocus, promptForIdleConnections,
      hasActiveConsoleSessions, closeSocketFromClient, confirmConsoleWorkspaceClose,
      setup(popup, id) { consoleWindow = popup; activeSessionId = id;
        suppressConsoleClosePrompt = false;
        sshSessionPolicy = { idle_timeout_seconds: 120, prompt_timeout_seconds: 60 }; },
      select(id) { activeSessionId = id; updateSessionFocus(true); }
    };
  `, { target: ts.ScriptTarget.ES2022 }), context);
    const api = context.api;
    const makeSession = (id) => ({
        id, title: id, context: `site / ${id}`, unfocusedSince: null,
        socket: { readyState: 1, send: vi.fn(), close: vi.fn() },
        terminal: { writeln: vi.fn() },
    });
    const one = makeSession("vm1");
    const two = makeSession("vm2");
    api.sessions.set(one.id, one);
    api.sessions.set(two.id, two);
    api.setup({ closed: false, document: { hasFocus: () => true } }, "vm1");
    return { api, one, two, confirm };
}

function messageHarness() {
    const source = readFileSync(new URL("./consoleWorkspace.ts", import.meta.url), "utf8");
    const messageCode = source.slice(source.indexOf("function writeMessage"), source.indexOf("function connectSession"));
    const sandbox = {
        console,
        updateSessionChrome: vi.fn(),
        renderTabs: vi.fn(),
    };
    const context = vm.createContext(sandbox);
    vm.runInContext(ts.transpile(messageCode + `
    globalThis.api = { writeMessage };
  `, { target: ts.ScriptTarget.ES2022 }), context);
    return { api: context.api, ...sandbox };
}

afterEach(() => vi.useRealTimers());
it("prompts and disconnects vm1 while vm2 stays focused", async () => {
    vi.useFakeTimers();
    const { api, one, two, confirm } = harness();
    const socket = one.socket;
    api.select("vm2");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("vm1"), expect.objectContaining({ context: "site / vm1" }));
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "client_close" }));
    expect(socket.close).toHaveBeenCalledWith(1000, "idle_timeout");
    expect(two.socket.close).not.toHaveBeenCalled();
});
it("returning to vm1 resets only vm1 and starts vm2's timer", async () => {
    vi.useFakeTimers();
    const { api, confirm } = harness();
    api.select("vm2");
    await vi.advanceTimersByTimeAsync(119_000);
    api.select("vm1");
    await vi.advanceTimersByTimeAsync(119_000);
    expect(confirm).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("vm2"), expect.anything());
});
it("continuing vm1 grants it another interval without changing vm2", async () => {
    vi.useFakeTimers();
    const { api, one, two, confirm } = harness();
    confirm.mockResolvedValue(true);
    api.select("vm2");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(one.socket.close).not.toHaveBeenCalled();
    expect(two.unfocusedSince).toBeNull();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(confirm).toHaveBeenCalledTimes(2);
});

it("writes terminal output without rebuilding session chrome", () => {
    const { api, updateSessionChrome, renderTabs } = messageHarness();
    const session = {
        state: "connected",
        terminal: { write: vi.fn(), writeln: vi.fn() },
    };
    api.writeMessage(session, JSON.stringify({ type: "stdout", data: "a" }));
    expect(session.terminal.write).toHaveBeenCalledWith("a");
    expect(updateSessionChrome).not.toHaveBeenCalled();
    expect(renderTabs).not.toHaveBeenCalled();
});

it("updates session chrome when an error changes state", () => {
    const { api, updateSessionChrome, renderTabs } = messageHarness();
    const session = {
        state: "connected",
        terminal: { write: vi.fn(), writeln: vi.fn() },
    };
    api.writeMessage(session, JSON.stringify({ type: "error", message: "failed" }));
    expect(session.state).toBe("failed");
    expect(updateSessionChrome).toHaveBeenCalledOnce();
    expect(renderTabs).toHaveBeenCalledOnce();
});

it("closes a session with an explicit graceful client signal", () => {
    const { api, one } = harness();
    api.closeSocketFromClient(one.socket, "session_closed");
    expect(one.socket.send).toHaveBeenCalledWith(JSON.stringify({ type: "client_close" }));
    expect(one.socket.close).toHaveBeenCalledWith(1000, "session_closed");
});

it("requests browser confirmation while an SSH session is active", () => {
    const { api } = harness();
    const event = { preventDefault: vi.fn(), returnValue: undefined };
    api.confirmConsoleWorkspaceClose(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.returnValue).toBe(true);
});

it("keeps content tabs outside SSH idle handling and includes them in close confirmation", async () => {
    vi.useFakeTimers();
    const { api, confirm } = harness();
    api.sessions.clear();
    api.contentSessions.set("oss:lab", { id: "oss:lab", dispose: vi.fn() });
    expect(api.hasActiveConsoleSessions()).toBe(true);
    api.select("oss:lab");
    await vi.advanceTimersByTimeAsync(240_000);
    expect(confirm).not.toHaveBeenCalled();
    const event = { preventDefault: vi.fn(), returnValue: undefined };
    api.confirmConsoleWorkspaceClose(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
});
