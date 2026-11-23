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
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import xtermStyles from "@xterm/xterm/css/xterm.css?inline";

import {
  closeCurrentUserSshConnections,
  getSshSessionPolicy,
  type SshSessionPolicy,
} from "./shared/api";
import { showUiConfirm } from "./dialogs";

type SessionState = "preparing" | "connecting" | "connected" | "disconnected" | "failed";

export interface ConsoleSessionOptions {
  key: string;
  title: string;
  context: string;
  unique?: boolean;
  reconnectable?: boolean;
}

interface ConsoleSession {
  id: string;
  title: string;
  context: string;
  state: SessionState;
  panel: HTMLElement;
  terminal: Terminal;
  fitTerminal: () => void;
  scheduleFit: () => void;
  socket: WebSocket | null;
  socketFactory?: () => WebSocket;
  stopFitting: () => void;
  reconnectable: boolean;
  unfocusedSince: number | null;
}

interface ContentSession {
  id: string;
  title: string;
  state: "ready";
  panel: HTMLElement;
  dispose: () => void;
}

export interface ConsoleSessionController {
  connect: (socketFactory: () => WebSocket) => void;
  fail: (message: string) => void;
}

const sessions = new Map<string, ConsoleSession>();
const contentSessions = new Map<string, ContentSession>();
let consoleWindow: Window | null = null;
let activeSessionId = "";
let idleTimer: number | null = null;
let idlePromptOpen = false;
let suppressConsoleClosePrompt = false;
let sshSessionPolicy: SshSessionPolicy = {
  idle_timeout_seconds: 600,
  prompt_timeout_seconds: 60,
};

const stateText: Record<SessionState | "ready", string> = {
  ready: "Ready",
  preparing: "Preparing",
  connecting: "Connecting",
  connected: "Connected",
  disconnected: "Disconnected",
  failed: "Failed",
};

function sessionId(key: string, unique: boolean) {
  return unique ? `${key}::${Date.now()}::${Math.random().toString(36).slice(2, 7)}` : key;
}

function isConnectionActive(session: ConsoleSession) {
  return session.socket?.readyState === WebSocket.OPEN
    || session.socket?.readyState === WebSocket.CONNECTING;
}

export function hasActiveConsoleSessions() {
  return contentSessions.size > 0 || [...sessions.values()].some(isConnectionActive);
}

function closeSocketFromClient(socket: WebSocket | null, reason: string) {
  if (!socket) return;
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "client_close" }));
  }
  if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
    socket.close(1000, reason);
  }
}

function confirmConsoleWorkspaceClose(event: BeforeUnloadEvent) {
  if (suppressConsoleClosePrompt || !hasActiveConsoleSessions()) return;
  event.preventDefault();
  event.returnValue = true;
}

function clearIdleTimer() {
  if (idleTimer === null) return;
  window.clearTimeout(idleTimer);
  idleTimer = null;
}

function scheduleIdleCheck() {
  clearIdleTimer();
  const popup = consoleWindow;
  if (idlePromptOpen || !popup || popup.closed) return;
  const deadlines = [...sessions.values()]
    .filter((session) => isConnectionActive(session) && session.unfocusedSince !== null)
    .map((session) => session.unfocusedSince! + sshSessionPolicy.idle_timeout_seconds * 1000);
  if (!deadlines.length) return;
  idleTimer = window.setTimeout(() => void promptForIdleConnections(),
    Math.max(0, Math.min(...deadlines) - Date.now()));
}

function updateSessionFocus(focused: boolean) {
  // A dialog gaining window focus must not reset any session's idle clock.
  if (idlePromptOpen) return;
  for (const session of sessions.values()) {
    if (focused && session.id === activeSessionId) session.unfocusedSince = null;
    else session.unfocusedSince ??= Date.now();
  }
  scheduleIdleCheck();
}

function handleConsoleFocus() {
  updateSessionFocus(true);
}

function handleConsoleBlur() {
  updateSessionFocus(false);
}

function disconnectSessionForIdle(session: ConsoleSession) {
  const socket = session.socket;
  if (!isConnectionActive(session)) return;
  closeSocketFromClient(socket, "idle_timeout");
  session.socket = null;
  session.terminal.writeln("\r\n\x1b[33m[system] disconnected because this SSH session was idle\x1b[0m");
  session.state = "disconnected";
  updateSessionChrome(session);
  renderTabs();
}

function requestAllUserSshConnectionsClose() {
  const activeSocket = [...sessions.values()]
    .map((session) => session.socket)
    .find((socket) => socket?.readyState === WebSocket.OPEN);
  try {
    activeSocket?.send(JSON.stringify({ type: "terminate_user_connections" }));
  } catch (error) {
    console.warn("Failed to request SSH cleanup through the active WebSocket.", error);
  }
  return closeCurrentUserSshConnections();
}

async function promptForIdleConnections() {
  const popup = consoleWindow;
  if (idlePromptOpen || !popup || popup.closed) return;
  const session = [...sessions.values()]
    .filter((candidate) => isConnectionActive(candidate) && candidate.unfocusedSince !== null
      && Date.now() - candidate.unfocusedSince >= sshSessionPolicy.idle_timeout_seconds * 1000)
    .sort((a, b) => a.unfocusedSince! - b.unfocusedSince!)[0];
  if (!session) { scheduleIdleCheck(); return; }
  const socket = session.socket;
  clearIdleTimer();
  idlePromptOpen = true;
  let shouldContinue = false;
  try {
    shouldContinue = await showUiConfirm(
      `SSH 会话「${session.title}」已连续 ${sshSessionPolicy.idle_timeout_seconds} 秒未获得焦点。是否继续使用此连接？`,
      {
        title: `SSH 会话空闲：${session.title}`,
        context: session.context,
        confirmLabel: "继续使用此 SSH",
        responseTimeoutSeconds: sshSessionPolicy.prompt_timeout_seconds,
        responseTimeoutLabel: "未确认将仅断开此 SSH 连接，剩余",
        requireExplicitConfirmation: true,
        targetWindow: popup,
      },
    );
  } catch (error) {
    console.warn("Failed to show the SSH idle confirmation.", error);
  } finally {
    if (consoleWindow === popup) idlePromptOpen = false;
  }
  if (popup.closed || consoleWindow !== popup) return;
  // An old prompt must never disconnect a replacement connection.
  if (sessions.get(session.id) === session && session.socket === socket) {
    if (shouldContinue) {
      session.unfocusedSince = session.id === activeSessionId && popup.document.hasFocus()
        ? null : Date.now();
    } else {
      disconnectSessionForIdle(session);
    }
  }
  scheduleIdleCheck();
}

async function refreshSshSessionPolicy() {
  try {
    sshSessionPolicy = await getSshSessionPolicy();
  } catch (error) {
    console.warn("Failed to load the SSH inactivity policy; using defaults.", error);
  }
  scheduleIdleCheck();
}

function installFocusTracking(popup: Window) {
  popup.addEventListener("focus", handleConsoleFocus);
  popup.addEventListener("blur", handleConsoleBlur);
}

export function isConsoleSessionActive(key: string) {
  const session = sessions.get(sessionId(key, false));
  return Boolean(
    session &&
    (session.state === "preparing" ||
      session.state === "connecting" ||
      session.state === "connected"),
  );
}

function popupStyles() {
  return `
    ${xtermStyles}
    :root {
      color-scheme: dark;
      font-family: Inter, "PingFang SC", "Microsoft YaHei", Arial, sans-serif;
      background: #0d1017;
      color: #e5e7eb;
      --primary: #7c4dff;
      --border: #303543;
      --muted: #9aa3b2;
      --panel: #151923;
      --healthy: #4ade80;
      --danger: #f87171;
      --warning: #fbbf24;
    }
    * { box-sizing: border-box; }
    html, body, #console-root { height: 100%; margin: 0; }
    body { background: #0d1017; overflow: hidden; }
    button { color: inherit; font: inherit; }
    button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
    .console-app { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto 42px minmax(0, 1fr); height: 100dvh; min-width: 0; overflow: hidden; }
    .console-header {
      align-items: center; background: #171b25; border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; padding: 8px 16px; min-height: 54px; gap: 8px; flex-wrap: wrap;
    }
    .console-brand { align-items: center; display: flex; gap: 10px; }
    .console-mark {
      align-items: center; background: var(--primary); border-radius: 6px; display: flex;
      font-size: 11px; font-weight: 800; height: 30px; justify-content: center; width: 30px;
    }
    .console-brand div { display: grid; gap: 2px; }
    .console-brand strong { font-size: 13px; }
    .console-brand small, .console-hint { color: var(--muted); font-size: 10px; }
    .console-tabs {
      align-items: end; background: #11151e; border-bottom: 1px solid var(--border);
      display: flex; gap: 3px; overflow-x: auto; padding: 5px 8px 0;
    }
    .console-tab {
      align-items: center; background: #191e29; border: 1px solid #303543; border-bottom: 0;
      border-radius: 6px 6px 0 0; color: #aeb6c4; display: flex; min-width: 150px; max-width: 270px;
    }
    .console-tab.active { background: #222735; color: #fff; box-shadow: inset 0 2px var(--primary); }
    .console-tab-main {
      background: transparent; border: 0; cursor: pointer; display: grid; flex: 1; gap: 1px;
      min-width: 0; padding: 6px 8px; text-align: left;
    }
    .console-tab-main strong, .console-tab-main small {
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .console-tab-main strong { font-size: 12px; }
    .console-tab-main small { color: var(--muted); font-size: 10px; }
    .console-tab-close {
      background: transparent; border: 0; color: #7f8796; cursor: pointer; font-size: 16px; padding: 6px 8px;
    }
    .console-tab-close:hover { color: var(--danger); }
    .console-stack { min-height: 0; min-width: 0; overflow: hidden; position: relative; }
    .session-panel { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: 100%; min-width: 0; min-height: 0; overflow: hidden; }
    .session-panel[hidden] { display: none; }
    .content-session-panel { height: 100%; min-width: 0; overflow: auto; padding: 16px; }
    .content-session-panel[hidden] { display: none; }
    .session-toolbar {
      align-items: center; background: var(--panel); border-bottom: 1px solid var(--border);
      display: flex; justify-content: space-between; padding: 7px 12px; min-height: 48px; gap: 8px; flex-wrap: wrap;
    }
    .session-context { display: grid; gap: 2px; min-width: 0; }
    .session-context strong { font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .session-context small { color: var(--muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .session-actions { align-items: center; display: flex; flex-wrap: wrap; gap: 6px; }
    .state {
      border: 1px solid #4a5160; border-radius: 999px; color: #aeb6c4; font-size: 11px;
      font-weight: 700; padding: 3px 7px;
    }
    .state.connected { border-color: #287a48; color: var(--healthy); }
    .state.connecting { border-color: #315a9b; color: #8abaff; }
    .state.failed { border-color: #8d3030; color: var(--danger); }
    .tool-button {
      background: #242a36; border: 1px solid #3c4352; border-radius: 5px; cursor: pointer;
      font-size: 11px; font-weight: 650; padding: 5px 8px;
    }
    .tool-button:hover:not(:disabled) { background: #303746; }
    .tool-button.primary { background: var(--primary); border-color: var(--primary); color: #fff; }
    .tool-button.danger { color: var(--danger); }
    .tool-button:disabled { cursor: not-allowed; opacity: .45; }
    /* FitAddon uses the host's computed size, so keep its spacing outside that box. */
    .workspace-terminal-host { min-height: 0; min-width: 0; overflow: hidden; margin: 9px; }
    .workspace-terminal-host .xterm { height: 100%; }
    .empty-console {
      align-items: center; color: var(--muted); display: flex; font-size: 12px;
      height: 100%; justify-content: center;
    }
    .empty-console[hidden] { display: none; }
  `;
}

function disposeContentSessions() {
  for (const session of contentSessions.values()) {
    session.dispose();
    session.panel.remove();
  }
  contentSessions.clear();
}

function resetClosedWindow() {
  if (!consoleWindow?.closed) return;
  clearIdleTimer();
  idlePromptOpen = false;
  for (const session of sessions.values()) {
    session.stopFitting();
    if (session.socket) {
      session.socket.onopen = null;
      session.socket.onmessage = null;
      session.socket.onerror = null;
      session.socket.onclose = null;
    }
    session.socket?.close();
    session.terminal.dispose();
  }
  sessions.clear();
  disposeContentSessions();
  consoleWindow = null;
  activeSessionId = "";
  suppressConsoleClosePrompt = false;
}

function ensureConsoleWindow(reservedWindow?: Window) {
  resetClosedWindow();
  if (consoleWindow && !consoleWindow.closed) {
    consoleWindow.focus();
    return consoleWindow;
  }

  const popup = reservedWindow ?? window.open("", "maintain-tool-console-workspace");
  if (!popup) return null;
  consoleWindow = popup;
  suppressConsoleClosePrompt = false;
  popup.document.open();
  popup.document.write(`<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark" />
    <title>Operations Console · Workspace</title>
    <style>${popupStyles()}</style>
  </head>
  <body>
    <div id="console-root">
      <div class="console-app">
        <header class="console-header">
          <div class="console-brand">
            <span class="console-mark">OC</span>
            <div><strong>Operations Workspace</strong><small>Action execution, remote shells and MinIO / OSS</small></div>
          </div>
          <span class="console-hint">Closing a virtual tab also closes its connection</span>
        </header>
        <nav class="console-tabs" id="console-tabs" aria-label="Workspace sessions"></nav>
        <main class="console-stack" id="console-stack"><div class="empty-console" id="empty-console">Open an action, shell or MinIO / OSS session from Operations Console</div></main>
      </div>
    </div>
  </body>
</html>`);
  popup.document.close();
  installFocusTracking(popup);
  let closing = false;
  const closeWorkspaceConnections = () => {
    if (closing) return;
    closing = true;
    clearIdleTimer();
    idlePromptOpen = false;
    for (const session of sessions.values()) {
      closeSocketFromClient(session.socket, "workspace_closed");
      if (session.socket) {
        session.socket.onopen = null;
        session.socket.onmessage = null;
        session.socket.onerror = null;
        session.socket.onclose = null;
      }
      session.stopFitting();
      session.terminal.dispose();
    }
    if (sessions.size > 0) {
      void requestAllUserSshConnectionsClose().catch((error) => {
        console.warn("Failed to close every SSH connection while closing the terminal workspace.", error);
      });
    }
    sessions.clear();
    disposeContentSessions();
    activeSessionId = "";
  };
  popup.addEventListener("beforeunload", confirmConsoleWorkspaceClose);
  popup.addEventListener("pagehide", closeWorkspaceConnections);
  return popup;
}

function updateSessionChrome(session: ConsoleSession) {
  const state = session.panel.querySelector<HTMLElement>("[data-session-state]");
  if (state) {
    state.textContent = stateText[session.state];
    state.className = `state ${session.state}`;
  }
  const reconnect = session.panel.querySelector<HTMLButtonElement>("[data-session-reconnect]");
  if (reconnect) {
    reconnect.hidden = !session.reconnectable;
    reconnect.disabled =
      !session.reconnectable ||
      session.state === "connecting" ||
      session.state === "connected" ||
      !session.socketFactory;
    reconnect.textContent = session.state === "disconnected" || session.state === "failed" ? "Reconnect" : "Connect";
  }
  const connected = session.state === "connected";
  session.panel.querySelectorAll<HTMLButtonElement>("[data-connected-only]").forEach((button) => {
    button.disabled = !connected;
  });
}

function renderTabs() {
  const popup = consoleWindow;
  if (!popup || popup.closed) return;
  const tabs = popup.document.getElementById("console-tabs");
  const empty = popup.document.getElementById("empty-console");
  if (!tabs) return;
  tabs.innerHTML = "";
  if (empty) empty.hidden = sessions.size + contentSessions.size > 0;

  for (const session of [...sessions.values(), ...contentSessions.values()]) {
    session.panel.hidden = session.id !== activeSessionId;
    const tab = popup.document.createElement("div");
    tab.className = session.id === activeSessionId ? "console-tab active" : "console-tab";
    const main = popup.document.createElement("button");
    main.className = "console-tab-main";
    main.type = "button";
    main.innerHTML = `<strong></strong><small></small>`;
    const strong = main.querySelector("strong");
    const small = main.querySelector("small");
    if (strong) strong.textContent = session.title;
    if (small) small.textContent = stateText[session.state];
    main.addEventListener("click", () => activateSession(session.id));
    const close = popup.document.createElement("button");
    close.className = "console-tab-close";
    close.type = "button";
    close.textContent = "×";
    close.title = `Close ${session.title}`;
    close.addEventListener("click", () => closeSession(session.id));
    tab.append(main, close);
    tabs.appendChild(tab);
  }
}

function activateSession(id: string) {
  const session = sessions.get(id) ?? contentSessions.get(id);
  if (!session || !consoleWindow || consoleWindow.closed) return;
  activeSessionId = id;
  renderTabs();
  const terminalSession = sessions.get(id);
  if (terminalSession) {
    terminalSession.scheduleFit();
    terminalSession.terminal.focus();
  }
  consoleWindow.focus();
  updateSessionFocus(consoleWindow.document.hasFocus());
}

function closeSession(id: string) {
  const content = contentSessions.get(id);
  if (content) {
    content.dispose();
    content.panel.remove();
    contentSessions.delete(id);
    if (activeSessionId === id) {
      activeSessionId = sessions.keys().next().value ?? contentSessions.keys().next().value ?? "";
    }
    renderTabs();
    if (activeSessionId) activateSession(activeSessionId);
    return;
  }
  const session = sessions.get(id);
  if (!session) return;
  closeSocketFromClient(session.socket, "session_closed");
  if (session.socket) {
    session.socket.onopen = null;
    session.socket.onmessage = null;
    session.socket.onerror = null;
    session.socket.onclose = null;
  }
  session.stopFitting();
  session.terminal.dispose();
  session.panel.remove();
  sessions.delete(id);
  if (activeSessionId === id) {
    activeSessionId = sessions.keys().next().value ?? contentSessions.keys().next().value ?? "";
  }
  renderTabs();
  if (activeSessionId) activateSession(activeSessionId);
  scheduleIdleCheck();
}

export function openConsoleContent(
  options: Pick<ConsoleSessionOptions, "key" | "title">,
  mount: (container: HTMLElement) => () => void,
  reservedWindow?: Window,
): boolean {
  const popup = ensureConsoleWindow(reservedWindow);
  if (!popup) return false;
  if (contentSessions.has(options.key)) {
    activateSession(options.key);
    return true;
  }
  if (sessions.has(options.key)) throw new Error("Workspace tab key is already in use.");
  const stack = popup.document.getElementById("console-stack");
  if (!stack) throw new Error("Operations workspace is not ready.");
  const panel = popup.document.createElement("section");
  panel.className = "content-session-panel";
  panel.dataset.sessionId = options.key;
  stack.appendChild(panel);
  let dispose: () => void;
  try {
    dispose = mount(panel);
  } catch (error) {
    panel.remove();
    throw error;
  }
  contentSessions.set(options.key, {
    id: options.key, title: options.title, state: "ready", panel, dispose,
  });
  activateSession(options.key);
  return true;
}

function writeMessage(session: ConsoleSession, raw: string) {
  let chromeChanged = false;
  try {
    const message = JSON.parse(raw) as {
      type?: string;
      data?: string;
      message?: string;
      code?: number | string;
      location?: string;
      script?: string;
      use_sudo?: boolean;
    };
    if (message.type === "stdout" || message.type === "stderr") {
      session.terminal.write(message.data ?? "");
    } else if (message.type === "command") {
      session.terminal.writeln(`\r\n\x1b[36m[working directory] ${message.location || "."}\x1b[0m`);
      session.terminal.writeln(`\x1b[36m[execution mode] ${message.use_sudo ? "sudo" : "SSH user"}\x1b[0m`);
      session.terminal.writeln(message.script || "");
      session.terminal.writeln("\x1b[36m[output]\x1b[0m");
    } else if (message.type === "meta") {
      session.terminal.writeln(`\r\n\x1b[36m[system] ${message.message ?? ""}\x1b[0m`);
    } else if (message.type === "error") {
      session.terminal.writeln(`\r\n\x1b[31m[error] ${message.message ?? ""}\x1b[0m`);
      session.state = "failed";
      chromeChanged = true;
    } else if (message.type === "exit") {
      const success = Number(message.code) === 0;
      session.terminal.writeln(
        `\r\n${success ? "\x1b[32m" : "\x1b[31m"}[exit code] ${String(message.code)}\x1b[0m`,
      );
    }
  } catch {
    session.terminal.write(raw);
  }
  if (chromeChanged) {
    updateSessionChrome(session);
    renderTabs();
  }
}

function connectSession(session: ConsoleSession) {
  if (!session.socketFactory || session.state === "connecting" || session.state === "connected") return;
  void refreshSshSessionPolicy();
  if (
    session.socket?.readyState === WebSocket.OPEN ||
    session.socket?.readyState === WebSocket.CONNECTING
  ) {
    session.socket.onopen = null;
    session.socket.onmessage = null;
    session.socket.onerror = null;
    session.socket.onclose = null;
    session.socket.close();
    session.socket = null;
  }
  session.state = "connecting";
  session.terminal.writeln("\r\n\x1b[36m[system] connecting...\x1b[0m");
  updateSessionChrome(session);
  renderTabs();

  let socket: WebSocket;
  try {
    socket = session.socketFactory();
  } catch (error) {
    session.state = "failed";
    session.terminal.writeln(`\x1b[31m[error] ${error instanceof Error ? error.message : String(error)}\x1b[0m`);
    updateSessionChrome(session);
    renderTabs();
    return;
  }

  session.socket = socket;
  session.unfocusedSince = session.id === activeSessionId && consoleWindow?.document.hasFocus()
    ? null : Date.now();
  scheduleIdleCheck();
  socket.onopen = () => {
    session.state = "connected";
    session.fitTerminal();
    socket.send(JSON.stringify({
      type: "resize",
      cols: session.terminal.cols,
      rows: session.terminal.rows,
    }));
    session.terminal.writeln("\x1b[32m[system] connected\x1b[0m");
    if (session.id === activeSessionId) session.terminal.focus();
    updateSessionChrome(session);
    renderTabs();
  };
  socket.onmessage = (event) => writeMessage(session, String(event.data));
  socket.onerror = () => {
    session.state = "failed";
    session.terminal.writeln("\r\n\x1b[31m[error] WebSocket connection failed\x1b[0m");
    updateSessionChrome(session);
    renderTabs();
  };
  socket.onclose = (event) => {
    if (session.socket === socket) session.socket = null;
    if (session.state !== "failed") session.state = "disconnected";
    session.terminal.writeln(`\r\n\x1b[33m[system] connection closed${event.reason ? `: ${event.reason}` : ""}\x1b[0m`);
    updateSessionChrome(session);
    renderTabs();
    scheduleIdleCheck();
  };
}

function createPanel(popup: Window, id: string, title: string, context: string) {
  const stack = popup.document.getElementById("console-stack");
  if (!stack) throw new Error("Terminal workspace is not ready.");
  const panel = popup.document.createElement("section");
  panel.className = "session-panel";
  panel.dataset.sessionId = id;
  panel.innerHTML = `
    <div class="session-toolbar">
      <div class="session-context"><strong></strong><small></small></div>
      <div class="session-actions">
        <span class="state preparing" data-session-state>Preparing</span>
        <button class="tool-button primary" type="button" data-session-reconnect disabled>Connect</button>
        <button class="tool-button" type="button" data-connected-only disabled>Ctrl+C</button>
        <button class="tool-button" type="button" data-session-clear>Clear</button>
        <button class="tool-button danger" type="button" data-connected-only disabled>Disconnect</button>
      </div>
    </div>
    <div class="workspace-terminal-host"></div>
  `;
  const heading = panel.querySelector(".session-context strong");
  const detail = panel.querySelector(".session-context small");
  if (heading) heading.textContent = title;
  if (detail) detail.textContent = context;
  stack.appendChild(panel);
  return panel;
}

export function openConsoleSession(
  options: ConsoleSessionOptions,
  reservedWindow?: Window,
): ConsoleSessionController | null {
  const popup = ensureConsoleWindow(reservedWindow);
  if (!popup) return null;
  const id = sessionId(options.key, Boolean(options.unique));
  const existing = sessions.get(id);
  if (existing) {
    activateSession(id);
    return {
      connect: (socketFactory) => {
        if (sessions.get(id) !== existing || !consoleWindow || consoleWindow.closed) return;
        existing.socketFactory = socketFactory;
        if (existing.state !== "connected" && existing.state !== "connecting") connectSession(existing);
      },
      fail: (message) => {
        if (sessions.get(id) !== existing || !consoleWindow || consoleWindow.closed) return;
        existing.state = "failed";
        existing.terminal.writeln(`\r\n\x1b[31m[error] ${message}\x1b[0m`);
        updateSessionChrome(existing);
        renderTabs();
      },
    };
  }

  const panel = createPanel(popup, id, options.title, options.context);
  const terminalHost = panel.querySelector<HTMLElement>(".workspace-terminal-host");
  if (!terminalHost) return null;
  const terminal = new Terminal({
    cursorBlink: true,
    convertEol: true,
    fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    lineHeight: 1.28,
    scrollback: 8000,
    theme: {
      background: "#0d1017",
      foreground: "#e5e7eb",
      cursor: "#a78bfa",
      selectionBackground: "#6d5bd080",
    },
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.open(terminalHost);
  const fitTerminal = () => {
    if (!panel.hidden && terminalHost.clientWidth && terminalHost.clientHeight) fitAddon.fit();
  };
  let fitFrame: number | null = null;
  const scheduleFit = () => {
    if (panel.hidden || fitFrame !== null) return;
    fitFrame = popup.requestAnimationFrame(() => {
      fitFrame = null;
      fitTerminal();
    });
  };
  fitTerminal();
  terminal.writeln(`\x1b[1;35m${options.title}\x1b[0m`);
  terminal.writeln(options.context);
  terminal.writeln("");

  const resizeObserver = new ResizeObserver(scheduleFit);
  resizeObserver.observe(terminalHost);
  popup.addEventListener("resize", scheduleFit);
  const session: ConsoleSession = {
    id,
    title: options.title,
    context: options.context,
    state: "preparing",
    panel,
    terminal,
    fitTerminal,
    scheduleFit,
    socket: null,
    stopFitting: () => {
      resizeObserver.disconnect();
      popup.removeEventListener("resize", scheduleFit);
      if (fitFrame !== null) popup.cancelAnimationFrame(fitFrame);
    },
    reconnectable: Boolean(options.reconnectable),
    unfocusedSince: Date.now(),
  };
  sessions.set(id, session);
  activeSessionId = id;

  terminal.onData((data) => {
    if (session.socket?.readyState === WebSocket.OPEN) {
      session.socket.send(JSON.stringify({ type: "input", data }));
    }
  });
  terminal.onResize(({ cols, rows }) => {
    if (session.socket?.readyState === WebSocket.OPEN) {
      session.socket.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  });

  panel.querySelector<HTMLButtonElement>("[data-session-reconnect]")?.addEventListener("click", () => connectSession(session));
  const connectedButtons = panel.querySelectorAll<HTMLButtonElement>("[data-connected-only]");
  connectedButtons[0]?.addEventListener("click", () => {
    session.socket?.send(JSON.stringify({ type: "interrupt" }));
  });
  connectedButtons[1]?.addEventListener("click", () => {
    const socket = session.socket;
    closeSocketFromClient(socket, "user_disconnect");
  });
  panel.querySelector<HTMLButtonElement>("[data-session-clear]")?.addEventListener("click", () => {
    terminal.clear();
    terminal.focus();
  });
  updateSessionChrome(session);
  renderTabs();
  activateSession(id);
  return {
    connect: (socketFactory) => {
      if (sessions.get(id) !== session || !consoleWindow || consoleWindow.closed) return;
      session.socketFactory = socketFactory;
      connectSession(session);
    },
    fail: (message) => {
      if (sessions.get(id) !== session || !consoleWindow || consoleWindow.closed) return;
      session.state = "failed";
      session.terminal.writeln(`\r\n\x1b[31m[error] ${message}\x1b[0m`);
      updateSessionChrome(session);
      renderTabs();
    },
  };
}

export function closeConsoleWorkspace() {
  const popup = consoleWindow;
  consoleWindow = null;
  activeSessionId = "";
  clearIdleTimer();
  idlePromptOpen = false;
  suppressConsoleClosePrompt = true;
  for (const session of sessions.values()) {
    closeSocketFromClient(session.socket, "application_closed");
    if (session.socket) {
      session.socket.onopen = null;
      session.socket.onmessage = null;
      session.socket.onerror = null;
      session.socket.onclose = null;
    }
    session.stopFitting();
    session.terminal.dispose();
    session.panel.remove();
  }
  sessions.clear();
  disposeContentSessions();
  if (popup && !popup.closed) popup.close();
}
