import { useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { downloadSftp, listSftp, renameSftp, uploadSftp, type SftpTransferProgress } from "../api";
import type { Selection, SftpEntry, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
}

interface TransferState extends SftpTransferProgress {
  label: string;
}

export function SftpPanel({ config, selection }: Props) {
  const vm = selection.vm ?? Object.keys(config?.vms ?? {})[0];
  const service = selection.service;
  const servicePath = service && vm ? config?.vms[vm]?.services[service]?.location : undefined;
  const defaultPath = servicePath || ".";
  const [path, setPath] = useState(defaultPath);
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const browserWindowRef = useRef<Window | null>(null);
  const browserRootRef = useRef<Root | null>(null);
  const browserCloseTimerRef = useRef<number | null>(null);

  const canUse = Boolean(config && vm);

  useEffect(() => {
    setPath(defaultPath);
    setEntries([]);
    setMessage("");
  }, [defaultPath, config?.site, vm, service]);

  useEffect(() => {
    renderBrowserWindow();
  });

  useEffect(() => {
    return () => disposeBrowserWindow(true);
  }, []);

  function stopBrowserCloseTimer() {
    if (browserCloseTimerRef.current !== null) {
      window.clearInterval(browserCloseTimerRef.current);
      browserCloseTimerRef.current = null;
    }
  }

  function disposeBrowserWindow(closeWindow = false) {
    stopBrowserCloseTimer();

    try {
      browserRootRef.current?.unmount();
    } catch {
      // The user may have already closed the popout document.
    }
    browserRootRef.current = null;

    const browserWindow = browserWindowRef.current;
    if (closeWindow && browserWindow && !browserWindow.closed) {
      browserWindow.close();
    }
    browserWindowRef.current = null;
  }

  function ensureBrowserWindow() {
    const currentWindow = browserWindowRef.current;
    if (currentWindow && !currentWindow.closed && browserRootRef.current) {
      currentWindow.focus();
      return true;
    }

    disposeBrowserWindow(false);
    const browserWindow = window.open("", "maintain-tool-sftp-browser", "popup,width=980,height=720");
    if (!browserWindow) {
      setMessage("SFTP browser popup was blocked. Allow popups for this site and try again.");
      return false;
    }

    browserWindowRef.current = browserWindow;
    browserWindow.document.open();
    browserWindow.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>SFTP Browser</title>
  </head>
  <body>
    <div id="sftp-browser-root"></div>
  </body>
</html>`);
    browserWindow.document.close();

    const style = browserWindow.document.createElement("style");
    style.textContent = `
      :root {
        color: var(--text);
        background: var(--app-bg);
        color-scheme: light dark;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        --app-bg: #f4f7fb;
        --button-bg: #ffffff;
        --empty-bg: #ffffff;
        --field-bg: #ffffff;
        --message: #2563eb;
        --muted: #667085;
        --panel-border: #dde5ef;
        --primary: #2563eb;
        --primary-text: #ffffff;
        --row-bg: #ffffff;
        --soft-border: #e6edf5;
        --text: #18202a;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --app-bg: #0f172a;
          --button-bg: #182235;
          --empty-bg: #111827;
          --field-bg: #111827;
          --message: #93c5fd;
          --muted: #9ca3af;
          --panel-border: #2f3b4f;
          --primary: #3b82f6;
          --primary-text: #ffffff;
          --row-bg: #111827;
          --soft-border: #263244;
          --text: #e5e7eb;
        }
      }
      * { box-sizing: border-box; }
      body { margin: 0; }
      button, input { font: inherit; }
      button {
        background: var(--button-bg);
        border: 1px solid var(--panel-border);
        border-radius: 8px;
        color: var(--text);
        cursor: pointer;
        padding: 8px 12px;
      }
      button:disabled { cursor: not-allowed; opacity: 0.5; }
      button.primary { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
      input {
        background: var(--field-bg);
        border: 1px solid var(--panel-border);
        border-radius: 8px;
        color: var(--text);
        padding: 9px 10px;
        width: 100%;
      }
      .sftp-browser { display: grid; gap: 14px; padding: 18px; }
      .sftp-header { align-items: center; display: flex; gap: 14px; justify-content: space-between; }
      .sftp-header h1 { font-size: 20px; margin: 0 0 4px; }
      .muted { color: var(--muted); margin: 0; }
      .path-row { display: flex; gap: 8px; }
      .path-row input { min-width: 0; }
      .toolbar-row { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; }
      .file-input { max-width: 320px; }
      .message { color: var(--message); margin: 0; }
      .progress-wrap { display: grid; gap: 6px; }
      .progress-meta { align-items: center; color: var(--muted); display: flex; font-size: 13px; gap: 8px; justify-content: space-between; }
      .progress-bar { background: var(--soft-border); border-radius: 999px; height: 10px; overflow: hidden; }
      .progress-fill { background: var(--primary); height: 100%; transition: width 120ms ease; }
      .file-list { display: grid; gap: 8px; }
      .file-row {
        align-items: center;
        background: var(--row-bg);
        border: 1px solid var(--soft-border);
        border-radius: 10px;
        display: grid;
        gap: 8px;
        grid-template-columns: minmax(0, 1fr) 120px 120px 100px;
        padding: 8px;
      }
      .file-name {
        min-width: 0;
        overflow: hidden;
        text-align: left;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .file-size { color: var(--muted); font-size: 13px; text-align: right; white-space: nowrap; }
      .empty-state {
        background: var(--empty-bg);
        border: 1px dashed var(--panel-border);
        border-radius: 10px;
        color: var(--muted);
        padding: 18px;
      }
      @media (max-width: 700px) {
        .path-row { flex-wrap: wrap; }
        .file-row { grid-template-columns: 1fr; }
        .file-size { text-align: left; }
      }
    `;
    browserWindow.document.head.appendChild(style);

    const host = browserWindow.document.getElementById("sftp-browser-root");
    if (!host) {
      disposeBrowserWindow(true);
      setMessage("SFTP browser window failed to initialize.");
      return false;
    }

    browserRootRef.current = createRoot(host);
    browserCloseTimerRef.current = window.setInterval(() => {
      if (!browserWindow.closed) return;

      disposeBrowserWindow(false);
      setMessage("SFTP browser window closed.");
    }, 500);

    renderBrowserWindow();
    browserWindow.focus();
    return true;
  }

  function renderBrowserWindow() {
    const browserWindow = browserWindowRef.current;
    const browserRoot = browserRootRef.current;
    if (!browserWindow || browserWindow.closed || !browserRoot) return;

    browserWindow.document.title = `SFTP Browser - ${config?.site ?? "Ops"}`;
    browserRoot.render(
      <SftpBrowserWindow
        canUse={canUse}
        entries={entries}
        loading={loading}
        message={message}
        path={path}
        site={config?.site}
        transfer={transfer}
        vm={vm}
        downloadingPath={downloadingPath}
        onBrowse={browse}
        onDownload={download}
        onRename={rename}
        onUpload={upload}
      />,
    );
  }

  async function browse(nextPath = path) {
    if (!config || !vm) return;
    if (!ensureBrowserWindow()) return;
    setLoading(true);
    setMessage("");
    try {
      const result = await listSftp(config.site, vm, nextPath);
      setEntries(result);
      setPath(nextPath);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function download(entry: SftpEntry) {
    if (!config || !vm) return;
    setMessage("");
    setDownloadingPath(entry.path);
    setTransfer({ label: `Downloading ${entry.name}`, loaded: 0, total: entry.size, percent: 0 });
    try {
      const result = await downloadSftp(config.site, vm, entry.path, entry.name, (progress) => {
        setTransfer({ label: `Downloading ${entry.name}`, ...progress });
      });
      setMessage(`Sent ${result.filename} to browser downloads (${result.size} bytes)`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloadingPath(null);
      setTransfer(null);
    }
  }

  async function upload(file: File) {
    if (!config || !vm) return;
    setMessage("");
    setTransfer({ label: `Uploading ${file.name}`, loaded: 0, total: file.size, percent: 0 });
    try {
      const result = await uploadSftp(config.site, vm, path, file, (progress) => {
        setTransfer({ label: `Uploading ${file.name}`, ...progress });
      });
      const refreshed = await listSftp(config.site, vm, path);
      setEntries(refreshed);
      setMessage(`Uploaded ${result.remote_path} (${result.size} bytes)`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setTransfer(null);
    }
  }

  async function rename(entry: SftpEntry) {
    if (!config || !vm) return;
    const promptWindow = browserWindowRef.current && !browserWindowRef.current.closed ? browserWindowRef.current : window;
    const newName = promptWindow.prompt("Rename to", entry.name)?.trim();
    if (!newName || newName === entry.name) return;

    setMessage("");
    setLoading(true);
    try {
      const result = await renameSftp(config.site, vm, entry.path, newName);
      const refreshed = await listSftp(config.site, vm, path);
      setEntries(refreshed);
      setMessage(`Renamed to ${result.remote_path}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title">SFTP Browser</div>
      <p className="muted">{canUse ? `VM: ${vm}` : "Select or create a VM first."}</p>
      <div className="path-row">
        <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="/remote/path" />
        <button disabled={!canUse || loading} onClick={() => browse()}>
          {loading ? "Browsing" : "Browse"}
        </button>
      </div>
      {message ? <p className="message">{message}</p> : null}
    </section>
  );
}

interface BrowserWindowProps {
  canUse: boolean;
  downloadingPath: string | null;
  entries: SftpEntry[];
  loading: boolean;
  message: string;
  path: string;
  site?: string;
  transfer: TransferState | null;
  vm?: string;
  onBrowse: (path?: string) => void;
  onDownload: (entry: SftpEntry) => void;
  onRename: (entry: SftpEntry) => void;
  onUpload: (file: File) => void;
}

function SftpBrowserWindow({
  canUse,
  downloadingPath,
  entries,
  loading,
  message,
  path,
  site,
  transfer,
  vm,
  onBrowse,
  onDownload,
  onRename,
  onUpload,
}: BrowserWindowProps) {
  const [draftPath, setDraftPath] = useState(path);
  const busy = loading || Boolean(transfer);

  useEffect(() => {
    setDraftPath(path);
  }, [path]);

  return (
    <main className="sftp-browser">
      <header className="sftp-header">
        <div>
          <h1>SFTP Browser</h1>
          <p className="muted">{canUse ? `${site} / ${vm}` : "Select or create a VM first."}</p>
        </div>
      </header>
      <div className="path-row">
        <input
          value={draftPath}
          onChange={(event) => setDraftPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onBrowse(draftPath);
          }}
          placeholder="/remote/path"
        />
        <button className="primary" disabled={!canUse || busy} onClick={() => onBrowse(draftPath)}>
          {loading ? "Browsing" : "Browse"}
        </button>
      </div>
      <div className="toolbar-row">
        <input
          className="file-input"
          disabled={!canUse || busy}
          type="file"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) onUpload(file);
          }}
        />
      </div>
      {message ? <p className="message">{message}</p> : null}
      {transfer ? <TransferProgress transfer={transfer} /> : null}
      <div className="file-list">
        {entries.length === 0 ? <div className="empty-state">{loading ? "Loading..." : "No files loaded."}</div> : null}
        {entries.map((entry) => (
          <div className="file-row" key={entry.path}>
            <button
              className="file-name"
              onClick={() => (entry.is_dir ? onBrowse(entry.path) : undefined)}
              disabled={!entry.is_dir || busy}
              title={entry.path}
            >
              {entry.is_dir ? "[dir]" : "[file]"} {entry.name}
            </button>
            <span className="file-size">{entry.size} bytes</span>
            <button disabled={entry.is_dir || busy || downloadingPath === entry.path} onClick={() => onDownload(entry)}>
              {downloadingPath === entry.path ? "Downloading" : "Download"}
            </button>
            <button disabled={busy} onClick={() => onRename(entry)}>
              Rename
            </button>
          </div>
        ))}
      </div>
    </main>
  );
}

function TransferProgress({ transfer }: { transfer: TransferState }) {
  const percent = transfer.percent ?? 0;
  const loaded = formatBytes(transfer.loaded);
  const total = transfer.total ? formatBytes(transfer.total) : undefined;

  return (
    <div className="progress-wrap">
      <div className="progress-meta">
        <span>{transfer.label}</span>
        <span>{total ? `${loaded} / ${total}` : loaded}</span>
      </div>
      <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="progress-fill" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}
