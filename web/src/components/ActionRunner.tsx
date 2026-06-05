import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { getActionVariables } from "../actionConfig";
import { executionSocket } from "../api";
import type { Selection, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
}

export function ActionRunner({ config, selection }: Props) {
  const [running, setRunning] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const terminalHostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  const canRun = Boolean(config && selection.vm && selection.service && selection.action);

  useEffect(() => {
    if (!terminalHostRef.current || terminalRef.current) return;

    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: true,
      fontFamily: '"SFMono-Regular", Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
      theme: {
        background: "#0f172a",
        foreground: "#d1fae5",
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(terminalHostRef.current);
    fitAddon.fit();
    window.setTimeout(() => fitAddon.fit(), 0);
    terminal.write("SSH output will appear here.\r\n");
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;

    const fitTerminal = () => fitAddon.fit();
    const observer = new ResizeObserver(fitTerminal);
    observer.observe(terminalHostRef.current);
    window.addEventListener("resize", fitTerminal);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fitTerminal);
      socketRef.current?.close();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, []);

  function writeTerminal(data: string) {
    terminalRef.current?.write(data);
  }

  function run() {
    if (!config || !selection.vm || !selection.service || !selection.action) return;
    const action = config.vms[selection.vm]?.services[selection.service]?.actions[selection.action];
    const variableDefaults = getActionVariables(action);
    const variables: Record<string, string> = {};
    for (const [name, defaultValue] of Object.entries(variableDefaults)) {
      const value = prompt(`Value for ${name}`, defaultValue);
      if (value === null) return;
      variables[name] = value;
    }

    terminalRef.current?.reset();
    terminalRef.current?.clear();
    fitAddonRef.current?.fit();
    setRunning(true);
    const socket = executionSocket(config.site, selection.vm, selection.service, selection.action, variables);
    socketRef.current = socket;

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
    socket.onclose = () => setRunning(false);
  }

  function interrupt() {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: "interrupt" }));
      writeTerminal("\r\n[meta] sent Ctrl+C\r\n");
    }
  }

  return (
    <section className="panel">
      <div className="panel-title">Action Runner</div>
      <p className="muted">
        {canRun
          ? `${config?.site} / ${selection.vm} / ${selection.service} / ${selection.action}`
          : "Select an action to run it over SSH."}
      </p>
      <div className="button-row">
        <button className="primary" disabled={!canRun || running} onClick={run}>
          Run
        </button>
        <button disabled={!running} onClick={interrupt}>
          Send Ctrl+C
        </button>
      </div>
      <div className="terminal" ref={terminalHostRef} />
    </section>
  );
}
