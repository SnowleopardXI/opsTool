import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import xtermStyles from "@xterm/xterm/css/xterm.css?inline";

import { getActionVariables } from "../actionConfig";
import { executionSocket, serviceShellSocket } from "../api";
import type { Selection, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  onSaveConfig: () => Promise<SiteConfig | undefined>;
}

type ConsoleState = "closed" | "opening" | "ready" | "running" | "finished";

const RUN_COOLDOWN_MS = 10_000;

const consoleStateText: Record<ConsoleState, string> = {
  closed: "Closed",
  opening: "Opening",
  ready: "Ready",
  running: "Running",
  finished: "Finished",
};

const darkConsoleTheme = {
  background: "#0f172a",
  foreground: "#d1fae5",
};

const lightConsoleTheme = {
  background: "#f8fafc",
  foreground: "#18202a",
};

function getConsoleTerminalTheme(prefersDark: boolean) {
  return prefersDark ? darkConsoleTheme : lightConsoleTheme;
}

function safeWindowKey(value: string | undefined) {
  return (value || "default").replace(/[^A-Za-z0-9_-]+/g, "_");
}

export function ActionRunner({ config, selection, onSaveConfig }: Props) {
  const [running, setRunning] = useState(false);
  const [savingBeforeRun, setSavingBeforeRun] = useState(false);
  const [consoleState, setConsoleState] = useState<ConsoleState>("closed");
  const [consoleMessage, setConsoleMessage] = useState("");
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(Date.now());
  const socketRef = useRef<WebSocket | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const consoleWindowRef = useRef<Window | null>(null);
  const consoleCleanupRef = useRef<() => void>(() => undefined);
  const consoleCloseTimerRef = useRef<number | null>(null);

  const selectedService = selection.vm && selection.service ? config?.vms[selection.vm]?.services[selection.service] : undefined;
  const selectedAction = selectedService && selection.action ? selectedService.actions[selection.action] : undefined;
  const canRun = Boolean(config && selection.vm && selection.service && selection.action && selectedAction !== undefined);
  const canOpenServiceShell = Boolean(config && selection.vm && selection.service && selectedService);
  const cooldownRemaining = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  const coolingDown = cooldownRemaining > 0;
  const runButtonText = running
    ? cooldownRemaining > 0
      ? `Running (${cooldownRemaining}s)`
      : "Running"
    : savingBeforeRun
      ? "Saving..."
      : cooldownRemaining > 0
        ? `Run in ${cooldownRemaining}s`
        : "Run in Console";

  useEffect(() => {
    if (!cooldownUntil) return;

    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [cooldownUntil]);

  useEffect(() => {
    if (cooldownUntil > 0 && cooldownUntil <= now) {
      setCooldownUntil(0);
    }
  }, [cooldownUntil, now]);

  useEffect(() => {
    return () => {
      socketRef.current?.close();
      disposeConsole(true);
    };
  }, []);

  function stopConsoleCloseTimer() {
    if (consoleCloseTimerRef.current !== null) {
      window.clearInterval(consoleCloseTimerRef.current);
      consoleCloseTimerRef.current = null;
    }
  }

  function disposeConsole(closeWindow = false) {
    stopConsoleCloseTimer();
    try {
      consoleCleanupRef.current();
    } catch {
      // The popout document may already be gone.
    }
    consoleCleanupRef.current = () => undefined;

    try {
      terminalRef.current?.dispose();
    } catch {
      // Disposing after a manual window close can throw in some browsers.
    }
    terminalRef.current = null;
    fitAddonRef.current = null;

    const consoleWindow = consoleWindowRef.current;
    if (closeWindow && consoleWindow && !consoleWindow.closed) {
      consoleWindow.close();
    }
    consoleWindowRef.current = null;
  }

  function ensureConsoleWindow(title: string) {
    const currentWindow = consoleWindowRef.current;
    if (currentWindow && !currentWindow.closed && terminalRef.current) {
      currentWindow.document.title = `Console - ${title}`;
      const subtitle = currentWindow.document.getElementById("console-subtitle");
      if (subtitle) subtitle.textContent = title;
      currentWindow.focus();
      return true;
    }

    disposeConsole(false);
    setConsoleState("opening");
    const consoleWindowName = `maintain-tool-console-${safeWindowKey(config?.site)}-${safeWindowKey(selection.vm)}-${safeWindowKey(selection.service)}-${safeWindowKey(selection.action)}`;
    const consoleWindow = window.open("", consoleWindowName, "popup,width=1000,height=640");
    if (!consoleWindow) {
      setConsoleState("closed");
      setConsoleMessage("Console popup was blocked. Allow popups for this site and try again.");
      return false;
    }

    consoleWindowRef.current = consoleWindow;
    consoleWindow.document.open();
    consoleWindow.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <header class="console-header">
      <strong>Remote Console</strong>
      <span id="console-subtitle"></span>
    </header>
    <main class="console-shell">
      <div id="terminal-root" class="terminal-root"></div>
    </main>
  </body>
</html>`);
    consoleWindow.document.close();
    consoleWindow.document.title = `Console - ${title}`;

    const style = consoleWindow.document.createElement("style");
    style.textContent = xtermStyles;
    consoleWindow.document.head.appendChild(style);

    const shellStyle = consoleWindow.document.createElement("style");
    shellStyle.textContent = `
      :root {
        color-scheme: light dark;
        --console-bg: #f8fafc;
        --console-border: #cfd8e3;
        --console-header-bg: #ffffff;
        --console-muted: #667085;
        --console-text: #18202a;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --console-bg: #0f172a;
          --console-border: #334155;
          --console-header-bg: #111827;
          --console-muted: #94a3b8;
          --console-text: #d1fae5;
        }
      }
      * { box-sizing: border-box; }
      html, body { height: 100%; margin: 0; }
      body {
        background: var(--console-bg);
        color: var(--console-text);
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .console-header {
        align-items: center;
        background: var(--console-header-bg);
        border-bottom: 1px solid var(--console-border);
        display: flex;
        gap: 12px;
        height: 44px;
        padding: 0 14px;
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
        height: calc(100% - 44px);
        padding: 12px;
      }
      .terminal-root {
        height: 100%;
        overflow: hidden;
        width: 100%;
      }
      .terminal-root .xterm {
        height: 100%;
      }
    `;
    consoleWindow.document.head.appendChild(shellStyle);

    const subtitle = consoleWindow.document.getElementById("console-subtitle");
    if (subtitle) subtitle.textContent = title;

    const terminalHost = consoleWindow.document.getElementById("terminal-root");
    if (!terminalHost) {
      disposeConsole(true);
      setConsoleState("closed");
      setConsoleMessage("Console window failed to initialize.");
      return false;
    }

    const prefersDarkConsole = consoleWindow.matchMedia("(prefers-color-scheme: dark)");
    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: '"SFMono-Regular", Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: getConsoleTerminalTheme(prefersDarkConsole.matches),
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(terminalHost);
    fitAddon.fit();
    window.setTimeout(() => fitAddon.fit(), 0);
    terminal.write("Interactive SSH console ready.\r\n");
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

    const fitTerminal = () => fitAddon.fit();
    const applyConsoleTheme = () => {
      terminal.options.theme = getConsoleTerminalTheme(prefersDarkConsole.matches);
    };
    const dataDisposable = terminal.onData((data) => {
      if (socketRef.current?.readyState === WebSocket.OPEN) {
        socketRef.current.send(JSON.stringify({ type: "input", data }));
      }
    });
    const closeSocket = () => {
      if (socketRef.current?.readyState === WebSocket.OPEN || socketRef.current?.readyState === WebSocket.CONNECTING) {
        socketRef.current.close();
      }
    };

    consoleWindow.addEventListener("resize", fitTerminal);
    consoleWindow.addEventListener("beforeunload", closeSocket);
    prefersDarkConsole.addEventListener("change", applyConsoleTheme);
    consoleCleanupRef.current = () => {
      dataDisposable.dispose();
      consoleWindow.removeEventListener("resize", fitTerminal);
      consoleWindow.removeEventListener("beforeunload", closeSocket);
      prefersDarkConsole.removeEventListener("change", applyConsoleTheme);
    };

    consoleCloseTimerRef.current = window.setInterval(() => {
      if (!consoleWindow.closed) return;

      closeSocket();
      disposeConsole(false);
      setRunning(false);
      setConsoleState("closed");
      setConsoleMessage("Console window closed.");
    }, 500);

    setConsoleState("ready");
    setConsoleMessage("Console is open in a separate window.");
    consoleWindow.focus();
    terminal.focus();
    return true;
  }

  function writeTerminal(data: string) {
    terminalRef.current?.write(data);
  }

  function focusConsole() {
    const consoleWindow = consoleWindowRef.current;
    if (consoleWindow && !consoleWindow.closed) {
      consoleWindow.focus();
      terminalRef.current?.focus();
    }
  }

  function attachSocket(socket: WebSocket, closedMessage: string) {
    socketRef.current = socket;

    socket.onopen = () => {
      writeTerminal("\r\n[meta] websocket connected\r\n");
      terminalRef.current?.focus();
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "stdout" || message.type === "stderr") {
        writeTerminal(message.data);
      } else if (message.type === "meta") {
        writeTerminal(`\r\n[meta] ${message.message}\r\n`);
      } else if (message.type === "error") {
        writeTerminal(`\r\n[error] ${message.message}\r\n`);
      } else if (message.type === "exit") {
        writeTerminal(`\r\n[exit] ${message.code}\r\n`);
      }
    };
    socket.onerror = () => writeTerminal("\r\n[error] WebSocket failed\r\n");
    socket.onclose = () => {
      if (socketRef.current !== socket) return;
      socketRef.current = null;
      setRunning(false);
      setConsoleState((state) => (state === "closed" ? "closed" : "finished"));
      setConsoleMessage(closedMessage);
      writeTerminal("\r\n[meta] websocket closed\r\n");
    };
  }

  async function run() {
    if (!config || !selection.vm || !selection.service || !selection.action || selectedAction === undefined || running || savingBeforeRun || coolingDown) return;

    setSavingBeforeRun(true);
    setConsoleMessage("Saving config before running action...");
    const savedConfig = await onSaveConfig().catch((error) => {
      setConsoleMessage(error instanceof Error ? error.message : String(error));
      return undefined;
    });
    setSavingBeforeRun(false);

    if (!savedConfig) {
      setConsoleMessage("Config save failed. Action was not started.");
      return;
    }

    const savedAction = savedConfig.vms[selection.vm]?.services[selection.service]?.actions[selection.action];
    if (savedAction === undefined) {
      setConsoleMessage("Saved config does not contain the selected action. Action was not started.");
      return;
    }

    const variables = getActionVariables(savedAction);
    const actionTitle = `${savedConfig.site} / ${selection.vm} / ${selection.service} / ${selection.action}`;

    if (!ensureConsoleWindow(actionTitle)) return;

    terminalRef.current?.reset();
    terminalRef.current?.clear();
    fitAddonRef.current?.fit();
    writeTerminal(`Starting ${actionTitle}\r\n`);

    if (socketRef.current) {
      socketRef.current.onclose = null;
      socketRef.current.close();
    }

    const nextCooldownUntil = Date.now() + RUN_COOLDOWN_MS;
    setNow(Date.now());
    setCooldownUntil(nextCooldownUntil);
    setRunning(true);
    setConsoleState("running");
    setConsoleMessage("Config saved. Action is running in the console window.");
    const socket = executionSocket(savedConfig.site, selection.vm, selection.service, selection.action, variables);
    attachSocket(socket, "Action connection closed.");
  }

  function openServiceSsh() {
    if (!config || !selection.vm || !selection.service || !canOpenServiceShell || running) return;
    const shellTitle = `${config.site} / ${selection.vm} / ${selection.service} / SSH`;

    if (!ensureConsoleWindow(shellTitle)) return;

    terminalRef.current?.reset();
    terminalRef.current?.clear();
    fitAddonRef.current?.fit();
    writeTerminal(`Opening service SSH: ${shellTitle}\r\n`);

    if (socketRef.current) {
      socketRef.current.onclose = null;
      socketRef.current.close();
    }

    setRunning(true);
    setConsoleState("running");
    setConsoleMessage("Service SSH is open in the console window.");
    const socket = serviceShellSocket(config.site, selection.vm, selection.service);
    attachSocket(socket, "Service SSH connection closed.");
  }

  function interrupt() {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: "interrupt" }));
      writeTerminal("\r\n[meta] sent Ctrl+C\r\n");
    }
  }

  function forceStop() {
    const socket = socketRef.current;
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

  return (
    <section className="panel">
      <div className="panel-title">Action Runner</div>
      <p className="muted">
        {canRun
          ? `${config?.site} / ${selection.vm} / ${selection.service} / ${selection.action}`
          : canOpenServiceShell
            ? `${config?.site} / ${selection.vm} / ${selection.service}`
            : "Select a service or action to open SSH."}
      </p>
      <p className="muted">Console: {consoleStateText[consoleState]}</p>
      <div className="button-row">
        <button className="primary" disabled={!canRun || running || savingBeforeRun || coolingDown} onClick={run}>
          {runButtonText}
        </button>
        <button disabled={!canOpenServiceShell || running || savingBeforeRun} onClick={openServiceSsh}>
          Open Service SSH
        </button>
        <button disabled={!running} onClick={interrupt}>
          Send Ctrl+C
        </button>
        <button className="small-button danger" disabled={!running} onClick={forceStop}>
          Force Stop
        </button>
        <button disabled={consoleState === "closed"} onClick={focusConsole}>
          Focus Console
        </button>
      </div>
      {consoleMessage ? <p className="message">{consoleMessage}</p> : null}
    </section>
  );
}
