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
import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import xtermStyles from "@xterm/xterm/css/xterm.css?inline";

import { actionVariableValuesKey, resolveActionVariableValues } from "../actionConfig";
import { ACTION_RUN_CONFIRM_DELAY_SECONDS, actionRunConfirmationMessage } from "../actionRunConfirmation";
import { executionSocket, serviceShellSocket, vmShellSocket } from "../api";
import type { Selection, SiteConfig } from "../types";
import { ActionRunnerPanel, consoleStateText, type ConsoleState } from "./ActionRunnerPanel";
import { showConfirm } from "./Dialog";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  devMode: boolean;
  canRemoteAccess: boolean;
  actionVariableValues: Record<string, Record<string, string>>;
  onSaveConfig: () => Promise<SiteConfig | undefined>;
}

type ConsoleKind = "action" | "service" | "vm";

const darkConsoleTheme = {
  background: "#0f172a",
  foreground: "#d1fae5",
};

const FORCED_CONSOLE_BACKGROUND = darkConsoleTheme.background;
const FORCED_CONSOLE_FOREGROUND = darkConsoleTheme.foreground;

const TERMINAL_DIVIDER = "=".repeat(72);

type ConsoleSession = {
  contextKey: string;
  title: string;
  window: Window;
  host: HTMLElement;
  terminal: Terminal;
  fitAddon: FitAddon;
  socket: WebSocket | null;
  cleanup: () => void;
  closeTimer: number | null;
  state: ConsoleState;
};

function safeWindowKey(value: string | undefined) {
  return (value || "default").replace(/[^A-Za-z0-9_-]+/g, "_");
}

function getConsoleContextKey(kind: ConsoleKind, site: string, vm: string, service?: string, action?: string) {
  if (kind === "vm") {
    return `vm:${safeWindowKey(site)}:${safeWindowKey(vm)}`;
  }
  if (kind === "action") {
    return `action:${safeWindowKey(site)}:${safeWindowKey(vm)}:${safeWindowKey(service)}:${safeWindowKey(action)}`;
  }
  return `service:${safeWindowKey(site)}:${safeWindowKey(vm)}:${safeWindowKey(service)}`;
}

function getConsoleWindowName(contextKey: string) {
  return `maintain-tool-console-${contextKey.replace(/[^A-Za-z0-9_-]+/g, "_")}`;
}

function getUniqueConsoleContextKey(baseContextKey: string) {
  return `${baseContextKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
}

function buildConsolePopupUrl(contextKey?: string) {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams();
  fragment.set("popup", "console");
  if (contextKey) fragment.set("context", contextKey);
  url.hash = fragment.toString();
  return url.toString();
}

function normalizeTerminalLineEndings(value: string) {
  return value.replace(/\r?\n/g, "\r\n");
}

function terminalSection(title: string) {
  return `\r\n${TERMINAL_DIVIDER}\r\n${title}\r\n${TERMINAL_DIVIDER}\r\n`;
}

function formatActionCommandBlock(location: unknown, script: unknown, useSudo: unknown = false) {
  const workingDirectory = typeof location === "string" && location.trim() ? location : ".";
  const commandText = typeof script === "string" && script.trim() ? script : "(empty action script)";
  const executionMode = useSudo === true ? "sudo" : "SSH user";
  return `${terminalSection("ACTION COMMAND DEFINED IN CONFIG")}Working directory: ${workingDirectory}\r\nExecution mode: ${executionMode}\r\n\r\n${normalizeTerminalLineEndings(commandText)}\r\n${terminalSection("SCRIPT OUTPUT STARTS BELOW")}`;
}

function formatExitBlock(code: unknown) {
  const exitCode = typeof code === "number" || typeof code === "string" ? code : "unknown";
  return `${terminalSection(`SCRIPT FINISHED: EXIT ${exitCode}`)}`;
}

function lockConsoleWindowToDarkTheme(consoleWindow: Window) {
  const { document } = consoleWindow;
  document.documentElement.dataset.theme = "dark";
  document.documentElement.style.setProperty("color-scheme", "dark", "important");
  document.documentElement.style.setProperty("background-color", FORCED_CONSOLE_BACKGROUND, "important");

  let colorSchemeMeta = document.head.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!colorSchemeMeta) {
    colorSchemeMeta = document.createElement("meta");
    colorSchemeMeta.name = "color-scheme";
    document.head.appendChild(colorSchemeMeta);
  }
  colorSchemeMeta.content = "dark";

  let themeColorMeta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!themeColorMeta) {
    themeColorMeta = document.createElement("meta");
    themeColorMeta.name = "theme-color";
    document.head.appendChild(themeColorMeta);
  }
  themeColorMeta.content = FORCED_CONSOLE_BACKGROUND;

  if (document.body) {
    document.body.dataset.theme = "dark";
    document.body.style.setProperty("background-color", FORCED_CONSOLE_BACKGROUND, "important");
    document.body.style.setProperty("color", FORCED_CONSOLE_FOREGROUND, "important");
  }
}

export function ActionRunner({
  config,
  selection,
  devMode,
  canRemoteAccess,
  actionVariableValues,
  onSaveConfig,
}: Props) {
  const [confirmingRun, setConfirmingRun] = useState(false);
  const [savingBeforeRun, setSavingBeforeRun] = useState(false);
  const [consoleState, setConsoleState] = useState<ConsoleState>("closed");
  const [consoleMessage, setConsoleMessage] = useState("");
  const [sessionRevision, setSessionRevision] = useState(0);
  const activeContextKeyRef = useRef<string | null>(null);
  const consoleWindowRef = useRef<Window | null>(null);
  const sessionsRef = useRef<Map<string, ConsoleSession>>(new Map());

  const selectedService = selection.vm && selection.service ? config?.vms[selection.vm]?.services[selection.service] : undefined;
  const selectedAction = selectedService && selection.action ? selectedService.actions[selection.action] : undefined;
  const canRun = Boolean(config && selection.vm && selection.service && selection.action && selectedAction !== undefined);
  const canOpenVmShell = Boolean(canRemoteAccess && config && selection.vm && config.vms[selection.vm]);
  const canOpenServiceShell = Boolean(canRemoteAccess && config && selection.vm && selection.service && selectedService);

  useEffect(() => {
    return () => {
      disposeAllSessions(true);
    };
  }, []);

  const selectedContextKey =
    config && selection.vm
      ? selection.service
        ? selection.action
          ? getConsoleContextKey("action", config.site, selection.vm, selection.service, selection.action)
          : getConsoleContextKey("service", config.site, selection.vm, selection.service)
        : getConsoleContextKey("vm", config.site, selection.vm)
      : null;

  useEffect(() => {
    if (!selectedContextKey) {
      setConsoleState("closed");
      return;
    }

    removeClosedSession(selectedContextKey);
    const session = sessionsRef.current.get(selectedContextKey);
    if (session && !session.window.closed) {
      activateSession(session);
      return;
    }

    setConsoleState("closed");
  }, [selectedContextKey, sessionRevision]);

  const selectedSession = selectedContextKey ? sessionsRef.current.get(selectedContextKey) : undefined;
  const selectedActionRunning = Boolean(selectedContextKey && selectedSession?.state === "running");
  const activeSession = getActiveSession();
  const activeRunning = activeSession?.state === "running";
  const runButtonText = confirmingRun
    ? "Confirming..."
    : savingBeforeRun
      ? "Saving..."
      : selectedActionRunning
        ? "Running"
        : "Run in Terminal";

  function getActiveSession() {
    const contextKey = activeContextKeyRef.current;
    if (!contextKey) return undefined;
    return sessionsRef.current.get(contextKey);
  }

  function syncConsoleStateFromActiveSession() {
    const session = getActiveSession();
    setConsoleState(session?.state ?? "closed");
  }

  function bumpSessionRevision() {
    setSessionRevision((value) => value + 1);
  }

  function stopSessionCloseTimer(session: ConsoleSession) {
    if (session.closeTimer !== null) {
      window.clearInterval(session.closeTimer);
      session.closeTimer = null;
    }
  }

  function disposeSession(contextKey: string, closeWindow = false) {
    const session = sessionsRef.current.get(contextKey);
    if (!session) return;

    if (session.socket?.readyState === WebSocket.OPEN || session.socket?.readyState === WebSocket.CONNECTING) {
      session.socket.close();
    }

    stopSessionCloseTimer(session);
    try {
      session.cleanup();
    } catch {
      // The external tab document may already be gone.
    }

    try {
      session.terminal.dispose();
    } catch {
      // Disposing after a manual window close can throw in some browsers.
    }

    if (!session.window.closed) {
      session.host.remove();
    }

    if (closeWindow && !session.window.closed) {
      session.window.close();
    }

    sessionsRef.current.delete(contextKey);
    bumpSessionRevision();
    if (activeContextKeyRef.current === contextKey) {
      const nextSession = [...sessionsRef.current.values()].find((item) => !item.window.closed);
      if (nextSession) {
        activateSession(nextSession);
      } else {
        activeContextKeyRef.current = null;
        syncConsoleStateFromActiveSession();
        renderConsoleWindowTabs();
      }
    } else {
      renderConsoleWindowTabs();
    }
  }

  function disposeAllSessions(closeWindows = false) {
    for (const contextKey of [...sessionsRef.current.keys()]) {
      disposeSession(contextKey, closeWindows);
    }
    if (closeWindows && consoleWindowRef.current && !consoleWindowRef.current.closed) {
      consoleWindowRef.current.close();
    }
  }

  function removeClosedSession(contextKey: string) {
    const session = sessionsRef.current.get(contextKey);
    if (!session || !session.window.closed) return;
    if (session.socket?.readyState === WebSocket.OPEN || session.socket?.readyState === WebSocket.CONNECTING) {
      session.socket.close();
    }
    disposeSession(contextKey, false);
    if (activeContextKeyRef.current === contextKey) {
      setConsoleMessage("Console window closed.");
    }
  }

  function attachSessionCloseWatcher(session: ConsoleSession) {
    stopSessionCloseTimer(session);
    session.closeTimer = window.setInterval(() => {
      if (!session.window.closed) return;

      const contextKey = session.contextKey;
      if (session.socket?.readyState === WebSocket.OPEN || session.socket?.readyState === WebSocket.CONNECTING) {
        session.socket.close();
      }
      if (activeContextKeyRef.current === contextKey) {
        setConsoleMessage("Console window closed.");
      }

      disposeSession(contextKey, false);
      syncConsoleStateFromActiveSession();
    }, 500);
  }

  function activateSession(session: ConsoleSession) {
    lockConsoleWindowToDarkTheme(session.window);
    session.terminal.options.theme = darkConsoleTheme;
    activeContextKeyRef.current = session.contextKey;
    setConsoleState(session.state);
    renderConsoleWindowTabs();
    session.fitAddon.fit();
    sendTerminalResize(session);
  }

  function sendTerminalResize(session: ConsoleSession) {
    if (session.socket?.readyState !== WebSocket.OPEN) return;
    session.socket.send(JSON.stringify({ type: "resize", cols: session.terminal.cols, rows: session.terminal.rows }));
  }

  function renderConsoleWindowTabs() {
    const consoleWindow = consoleWindowRef.current;
    if (!consoleWindow || consoleWindow.closed) return;

    const tabsHost = consoleWindow.document.getElementById("console-tabs");
    const stackHost = consoleWindow.document.getElementById("terminal-stack");
    if (!tabsHost || !stackHost) return;

    tabsHost.innerHTML = "";
    const activeContextKey = activeContextKeyRef.current;
    for (const session of sessionsRef.current.values()) {
      if (session.window.closed) continue;

      session.host.classList.toggle("active", session.contextKey === activeContextKey);
      session.host.hidden = session.contextKey !== activeContextKey;
      session.host.id = `console-panel-${safeWindowKey(session.contextKey)}`;
      session.host.setAttribute("role", "tabpanel");
      session.host.setAttribute("aria-labelledby", `console-tab-${safeWindowKey(session.contextKey)}`);

      const tab = consoleWindow.document.createElement("div");
      tab.className = session.contextKey === activeContextKey ? "console-popup-tab active" : "console-popup-tab";
      tab.setAttribute("role", "presentation");

      const button = consoleWindow.document.createElement("button");
      button.type = "button";
      button.className = "console-popup-tab-main";
      button.title = session.title;
      button.id = `console-tab-${safeWindowKey(session.contextKey)}`;
      button.dataset.contextKey = session.contextKey;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-controls", session.host.id);
      button.setAttribute("aria-selected", String(session.contextKey === activeContextKey));
      button.tabIndex = session.contextKey === activeContextKey ? 0 : -1;
      button.innerHTML = `<span></span><small></small>`;
      const titleNode = button.querySelector("span");
      const stateNode = button.querySelector("small");
      if (titleNode) titleNode.textContent = session.title;
      if (stateNode) stateNode.textContent = consoleStateText[session.state];
      button.addEventListener("click", () => focusSession(session.contextKey, "tab"));
      button.addEventListener("keydown", (event) => {
        const tabButtons = Array.from(
          tabsHost.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
        );
        const currentIndex = tabButtons.indexOf(button);
        if (event.key === "Delete") {
          event.preventDefault();
          closeSession(session.contextKey);
          return;
        }
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || currentIndex < 0) return;
        let nextIndex = currentIndex;
        if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabButtons.length;
        if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
        if (event.key === "Home") nextIndex = 0;
        if (event.key === "End") nextIndex = tabButtons.length - 1;
        const nextContextKey = tabButtons[nextIndex]?.dataset.contextKey;
        if (!nextContextKey) return;
        event.preventDefault();
        focusSession(nextContextKey, "tab");
      });

      const closeButton = consoleWindow.document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "console-popup-tab-close";
      closeButton.setAttribute("aria-label", `Close ${session.title}`);
      closeButton.title = `Close ${session.title}`;
      closeButton.textContent = "x";
      closeButton.addEventListener("click", () => closeSession(session.contextKey));

      tab.append(button, closeButton);
      tabsHost.appendChild(tab);
    }
  }

  function createConsoleSession(contextKey: string, title: string) {
    removeClosedSession(contextKey);
    disposeSession(contextKey, false);

    setConsoleState("opening");
    const windowName = "maintain-tool-console-tabs";
    const popupUrl = buildConsolePopupUrl(contextKey);
    const consoleWindow = window.open(popupUrl, windowName);
    if (!consoleWindow) {
      setConsoleState("closed");
      setConsoleMessage("Console tab was blocked. Allow new tabs for this site and try again.");
      return null;
    }

    if (consoleWindow.closed) {
      setConsoleState("closed");
      setConsoleMessage("Console window failed to open.");
      return null;
    }

    consoleWindowRef.current = consoleWindow;

    const needsDocument = !consoleWindow.document.getElementById("terminal-stack");
    if (needsDocument) {
      consoleWindow.document.open();
      consoleWindow.document.write(`<!doctype html>
<html data-theme="dark" style="background-color: #0f172a !important; color-scheme: dark !important;">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="theme-color" content="#0f172a" />
  </head>
  <body data-theme="dark" style="background-color: #0f172a !important; color: #d1fae5 !important;">
    <header class="console-header">
      <strong>Remote Console</strong>
      <span id="console-subtitle">Switch between console tabs below.</span>
    </header>
    <nav id="console-tabs" class="console-tabs" role="tablist" aria-label="Console tabs" aria-orientation="horizontal"></nav>
    <main class="console-shell">
      <div id="terminal-stack" class="terminal-stack"></div>
    </main>
  </body>
</html>`);
      consoleWindow.document.close();
      try {
        consoleWindow.history.replaceState(null, "", popupUrl);
      } catch {
        // Ignore URL update failures in restricted browser contexts.
      }
    }

    lockConsoleWindowToDarkTheme(consoleWindow);
    consoleWindow.document.title = "Remote Console";

    if (!consoleWindow.document.getElementById("xterm-shell-style")) {
      const style = consoleWindow.document.createElement("style");
      style.textContent = xtermStyles;
      consoleWindow.document.head.appendChild(style);

      const shellStyle = consoleWindow.document.createElement("style");
      shellStyle.id = "xterm-shell-style";
      shellStyle.textContent = `
      :root {
        color-scheme: dark !important;
        --console-bg: #0f172a !important;
        --console-border: #334155 !important;
        --console-header-bg: #111827 !important;
        --console-muted: #94a3b8 !important;
        --console-text: #d1fae5 !important;
        --focus-ring: #60a5fa !important;
      }
      * { box-sizing: border-box; }
      html, body {
        background: #0f172a !important;
        color-scheme: dark !important;
        height: 100%;
        margin: 0;
      }
      body {
        background: #0f172a !important;
        color: #d1fae5 !important;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .console-header {
        align-items: center;
        background: #111827 !important;
        border-bottom: 1px solid var(--console-border);
        display: flex;
        gap: 12px;
        height: 34px;
        padding: 0 10px;
      }
      #console-subtitle {
        color: var(--console-muted);
        font-size: 13px;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .console-shell {
        height: calc(100% - 74px);
        padding: 6px;
      }
      .console-tabs {
        align-items: center;
        background: #111827 !important;
        border-bottom: 1px solid var(--console-border);
        display: flex;
        gap: 8px;
        height: 40px;
        overflow-x: auto;
        padding: 4px 8px;
        scrollbar-width: thin;
      }
      .console-popup-tab {
        align-items: stretch;
        border: 1px solid var(--console-border);
        border-radius: 8px;
        display: inline-flex;
        flex: 0 0 auto;
        max-width: 360px;
        overflow: hidden;
      }
      .console-popup-tab.active {
        border-color: #3b82f6;
        box-shadow: inset 0 -2px 0 #3b82f6;
      }
      .console-popup-tab-main,
      .console-popup-tab-close {
        background: transparent;
        border: 0;
        color: var(--console-text);
        cursor: pointer;
        font: inherit;
      }
      .console-popup-tab-main:hover,
      .console-popup-tab-close:hover {
        background: color-mix(in srgb, var(--focus-ring) 12%, transparent);
      }
      .console-popup-tab-main:focus,
      .console-popup-tab-close:focus {
        outline: none;
      }
      .console-popup-tab-main:focus-visible,
      .console-popup-tab-close:focus-visible {
        outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent);
        outline-offset: -3px;
      }
      .console-popup-tab-main {
        display: grid;
        gap: 2px;
        max-width: min(320px, 72vw);
        min-width: 150px;
        padding: 3px 10px;
        text-align: left;
      }
      .console-popup-tab-main span,
      .console-popup-tab-main small {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .console-popup-tab-main small {
        color: var(--console-muted);
        font-size: 11px;
      }
      .console-popup-tab-close {
        border-left: 1px solid var(--console-border);
        color: var(--console-muted);
        min-width: 30px;
        padding: 0 8px;
      }
      .terminal-stack {
        background: #0f172a !important;
        height: 100%;
        overflow: hidden;
        width: 100%;
      }
      .terminal-root {
        background: #0f172a !important;
        display: none;
        height: 100%;
        overflow: hidden;
        width: 100%;
      }
      .terminal-root.active {
        display: block;
      }
      .terminal-root:has(.xterm-helper-textarea:focus-visible) {
        outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent);
        outline-offset: -3px;
      }
      .terminal-root .xterm {
        background: #0f172a !important;
        height: 100%;
      }
      .terminal-root .xterm-screen,
      .terminal-root .xterm-viewport {
        background-color: #0f172a !important;
      }
    `;
      consoleWindow.document.head.appendChild(shellStyle);
    }

    const terminalStack = consoleWindow.document.getElementById("terminal-stack");
    if (!terminalStack) {
      consoleWindow.close();
      setConsoleState("closed");
      setConsoleMessage("Console window failed to initialize.");
      return null;
    }

    const terminalHost = consoleWindow.document.createElement("div");
    terminalHost.className = "terminal-root";
    terminalHost.dataset.contextKey = contextKey;
    terminalStack.appendChild(terminalHost);

    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: '"SFMono-Regular", Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: darkConsoleTheme,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(terminalHost);
    fitAddon.fit();
    window.setTimeout(() => fitAddon.fit(), 0);
    terminal.write("Interactive SSH console ready.\r\n");

    const fitTerminal = () => {
      fitAddon.fit();
      sendTerminalResize(session);
    };
    let session: ConsoleSession;
    const dataDisposable = terminal.onData((data) => {
      if (session.socket?.readyState === WebSocket.OPEN) {
        session.socket.send(JSON.stringify({ type: "input", data }));
      }
    });
    const closeSocket = () => {
      if (session.socket?.readyState === WebSocket.OPEN || session.socket?.readyState === WebSocket.CONNECTING) {
        session.socket.close();
      }
    };

    consoleWindow.addEventListener("resize", fitTerminal);
    consoleWindow.addEventListener("beforeunload", closeSocket);
    session = {
      contextKey,
      title,
      window: consoleWindow,
      host: terminalHost,
      terminal,
      fitAddon,
      socket: null,
      cleanup: () => {
        dataDisposable.dispose();
        consoleWindow.removeEventListener("resize", fitTerminal);
        consoleWindow.removeEventListener("beforeunload", closeSocket);
      },
      closeTimer: null,
      state: "ready",
    };

    attachSessionCloseWatcher(session);
    sessionsRef.current.set(contextKey, session);
    bumpSessionRevision();
    activateSession(session);
    setConsoleMessage("Console is open in a separate window.");
    consoleWindow.focus();
    terminal.focus();
    return session;
  }

  function ensureConsoleWindow(title: string, contextKey: string) {
    removeClosedSession(contextKey);

    const existingSession = sessionsRef.current.get(contextKey);
    if (existingSession && !existingSession.window.closed) {
      existingSession.title = title;
      existingSession.window.document.title = `Console - ${title}`;
      const subtitle = existingSession.window.document.getElementById("console-subtitle");
      if (subtitle) subtitle.textContent = title;
      activateSession(existingSession);
      existingSession.window.focus();
      existingSession.terminal.focus();
      return existingSession;
    }

    return createConsoleSession(contextKey, title);
  }

  function writeTerminal(data: string, session?: ConsoleSession) {
    const target = session ?? getActiveSession();
    target?.terminal.write(data);
  }

  function focusConsole() {
    const session = (selectedContextKey ? sessionsRef.current.get(selectedContextKey) : undefined) ?? getActiveSession();
    if (session && !session.window.closed) {
      activateSession(session);
      session.window.focus();
      session.terminal.focus();
    }
  }

  function focusSession(contextKey: string, focusTarget: "tab" | "terminal" = "terminal") {
    const session = sessionsRef.current.get(contextKey);
    if (!session || session.window.closed) {
      removeClosedSession(contextKey);
      return;
    }
    activateSession(session);
    session.window.focus();
    if (focusTarget === "tab") {
      session.window.document.getElementById(`console-tab-${safeWindowKey(contextKey)}`)?.focus();
    } else {
      session.terminal.focus();
    }
  }

  function closeSession(contextKey: string) {
    disposeSession(contextKey, false);
    const activeSession = getActiveSession();
    if (activeSession) {
      focusSession(activeSession.contextKey, "tab");
    }
  }

  function setSessionState(contextKey: string, state: ConsoleState) {
    const session = sessionsRef.current.get(contextKey);
    if (session) {
      session.state = state;
    }
    if (activeContextKeyRef.current === contextKey) {
      setConsoleState(state);
    }
    renderConsoleWindowTabs();
  }

  function attachSocket(socket: WebSocket, contextKey: string, closedMessage: string) {
    const session = sessionsRef.current.get(contextKey);
    if (!session) {
      socket.close();
      return;
    }
    session.socket = socket;
    activeContextKeyRef.current = contextKey;

    socket.onopen = () => {
      session.fitAddon.fit();
      sendTerminalResize(session);
      writeTerminal("\r\n[meta] websocket connected\r\n", session);
      session.terminal.focus();
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "stdout" || message.type === "stderr") {
        writeTerminal(message.data, session);
      } else if (message.type === "command") {
        writeTerminal(formatActionCommandBlock(message.location, message.script, message.use_sudo), session);
      } else if (message.type === "meta") {
        writeTerminal(`\r\n[meta] ${message.message}\r\n`, session);
      } else if (message.type === "error") {
        writeTerminal(`\r\n[error] ${message.message}\r\n`, session);
      } else if (message.type === "exit") {
        writeTerminal(formatExitBlock(message.code), session);
      }
    };
    socket.onerror = () => {
      writeTerminal("\r\n[error] WebSocket failed\r\n", session);
    };
    socket.onclose = () => {
      if (session.socket !== socket) return;
      session.socket = null;
      setSessionState(contextKey, "finished");
      if (activeContextKeyRef.current === contextKey) {
        setConsoleMessage(closedMessage);
      }
      writeTerminal("\r\n[meta] websocket closed\r\n", session);
      bumpSessionRevision();
    };
  }

  async function run() {
    if (!config || !selection.vm || !selection.service || !selection.action || selectedAction === undefined || selectedActionRunning || confirmingRun || savingBeforeRun) return;

    setConfirmingRun(true);
    const confirmed = await showConfirm(
      actionRunConfirmationMessage({
        site: config.site,
        vm: selection.vm,
        service: selection.service,
        action: selection.action,
      }),
      {
        title: "Confirm action execution",
        confirmLabel: "Run Action",
        confirmDelaySeconds: ACTION_RUN_CONFIRM_DELAY_SECONDS,
        confirmTone: "action",
      },
    );
    setConfirmingRun(false);
    if (!confirmed) return;

    let savedConfig: SiteConfig | undefined = config;
    if (devMode) {
      setSavingBeforeRun(true);
      setConsoleMessage("Saving config before running action...");
      savedConfig = await onSaveConfig().catch((error) => {
        setConsoleMessage(error instanceof Error ? error.message : String(error));
        return undefined;
      });
      setSavingBeforeRun(false);
    }

    if (!savedConfig) {
      setConsoleMessage("Config save failed. Action was not started.");
      return;
    }

    const savedAction = savedConfig.vms[selection.vm]?.services[selection.service]?.actions[selection.action];
    if (savedAction === undefined) {
      setConsoleMessage("Saved config does not contain the selected action. Action was not started.");
      return;
    }

    const actionTitle = `${savedConfig.site} / ${selection.vm} / ${selection.service} / ${selection.action}`;
    const variablesKey = actionVariableValuesKey(
      savedConfig.site,
      selection.vm,
      selection.service,
      selection.action,
    );
    const variables = resolveActionVariableValues(savedAction, actionVariableValues[variablesKey]);
    const contextKey = getConsoleContextKey("action", savedConfig.site, selection.vm, selection.service, selection.action);
    const existingSession = sessionsRef.current.get(contextKey);
    if (existingSession?.state === "running") {
      setConsoleMessage("This action is already running.");
      focusConsole();
      return;
    }

    const session = ensureConsoleWindow(actionTitle, contextKey);
    if (!session) return;

    session.terminal.reset();
    session.terminal.clear();
    session.fitAddon.fit();
    writeTerminal(`Starting ${actionTitle}\r\n`, session);

    setSessionState(contextKey, "running");
    setConsoleMessage(devMode ? "Config saved. Action is running in the console window." : "Action is running in the console window.");
    const socket = executionSocket(savedConfig.site, selection.vm, selection.service, selection.action, variables);
    attachSocket(socket, contextKey, "Action connection closed.");
  }

  function openServiceSsh() {
    if (!config || !selection.vm || !selection.service || !canOpenServiceShell) return;
    const shellTitle = `${config.site} / ${selection.vm} / ${selection.service} / SSH`;
    const contextKey = getUniqueConsoleContextKey(getConsoleContextKey("service", config.site, selection.vm, selection.service));

    const session = ensureConsoleWindow(shellTitle, contextKey);
    if (!session) return;

    session.terminal.reset();
    session.terminal.clear();
    session.fitAddon.fit();
    writeTerminal(`Opening service SSH: ${shellTitle}\r\n`, session);

    setSessionState(contextKey, "running");
    setConsoleMessage("Service SSH is open in the console window.");
    const socket = serviceShellSocket(config.site, selection.vm, selection.service);
    attachSocket(socket, contextKey, "Service SSH connection closed.");
  }

  function openVmSsh() {
    if (!config || !selection.vm || !canOpenVmShell) return;
    const shellTitle = `${config.site} / ${selection.vm} / SSH`;
    const contextKey = getUniqueConsoleContextKey(getConsoleContextKey("vm", config.site, selection.vm));

    const session = ensureConsoleWindow(shellTitle, contextKey);
    if (!session) return;

    session.terminal.reset();
    session.terminal.clear();
    session.fitAddon.fit();
    writeTerminal(`Opening VM SSH: ${shellTitle}\r\n`, session);

    setSessionState(contextKey, "running");
    setConsoleMessage("VM SSH is open in the console window.");
    const socket = vmShellSocket(config.site, selection.vm);
    attachSocket(socket, contextKey, "VM SSH connection closed.");
  }

  function interrupt() {
    const session = getActiveSession();
    if (session?.socket?.readyState === WebSocket.OPEN) {
      session.socket.send(JSON.stringify({ type: "interrupt" }));
      writeTerminal("\r\n[meta] sent Ctrl+C\r\n");
    }
  }

  const canFocusConsole = Boolean(sessionRevision >= 0 && ((selectedSession && !selectedSession.window.closed) || (activeSession && !activeSession.window.closed)));

  function forceStop() {
    const session = getActiveSession();
    const socket = session?.socket;
    if (!socket) return;
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "force_stop" }));
      writeTerminal("\r\n[meta] sent force stop\r\n");
    } else if (socket.readyState === WebSocket.CONNECTING) {
      socket.close();
      writeTerminal("\r\n[meta] closed pending websocket\r\n");
    }
    setConsoleMessage("Force stop requested.");
  }

  const targetLabel = canRun
    ? `${config?.site} / ${selection.vm} / ${selection.service} / ${selection.action}`
    : canOpenServiceShell
      ? `${config?.site} / ${selection.vm} / ${selection.service}`
      : canOpenVmShell
        ? `${config?.site} / ${selection.vm}`
        : "Select a VM, service, or action to open SSH.";

  return (
    <ActionRunnerPanel
      activeRunning={Boolean(activeRunning)}
      canFocusConsole={canFocusConsole}
      canOpenServiceShell={canOpenServiceShell}
      canOpenVmShell={canOpenVmShell}
      canRemoteAccess={canRemoteAccess}
      canRun={canRun}
      confirmingRun={confirmingRun}
      consoleMessage={consoleMessage}
      consoleState={consoleState}
      onFocusConsole={focusConsole}
      onForceStop={forceStop}
      onInterrupt={interrupt}
      onOpenServiceSsh={openServiceSsh}
      onOpenVmSsh={openVmSsh}
      onRun={() => void run()}
      runButtonText={runButtonText}
      savingBeforeRun={savingBeforeRun}
      selectedActionRunning={selectedActionRunning}
      targetLabel={targetLabel}
    />
  );
}
