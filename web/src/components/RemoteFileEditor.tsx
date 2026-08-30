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
import { createRoot, type Root } from "react-dom/client";

import {
  deleteSftp,
  diffRemoteFileWithContent,
  diffRemoteFiles,
  downloadSftp,
  listSftp,
  openRemoteFile,
  renameSftp,
  saveRemoteFile,
  uploadSftp,
  type RemoteFileDiffResult,
} from "../api";
import { showAlert, showConfirm, showPrompt } from "./Dialog";
import { Pill } from "./Pill";
import { RemoteEditorWindow, type TransferState } from "./RemoteEditorWindow";
import { RemoteFileDiffViewer } from "./RemoteFileDiffViewer";
import { formatFileSize, formatTimestamp, joinRemotePath, MAX_BROWSER_OPEN_BYTES } from "./remoteFileUtils";
import type { Selection, SftpEntry, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  onChange: (config: SiteConfig) => void;
  theme?: "light" | "dark";
  canEditConfig?: boolean;
}

function safeWindowKey(value: string | undefined) {
  return (value || "default").replace(/[^A-Za-z0-9_-]+/g, "_");
}

function buildPopupUrl(view: "remote-editor" | "remote-diff", site?: string, vm?: string, service?: string) {
  const url = new URL(window.location.href);
  const fragment = new URLSearchParams();
  fragment.set("popup", view);
  if (site) fragment.set("site", site);
  if (vm) fragment.set("vm", vm);
  if (service) fragment.set("service", service);
  url.hash = fragment.toString();
  return url.toString();
}

export function RemoteFileEditor({ config, selection, onChange, theme = "light", canEditConfig = true }: Props) {
  const vm = selection.vm ?? Object.keys(config?.vms ?? {})[0];
  const service = selection.service;
  const selectedVm = vm ? config?.vms[vm] : undefined;
  const selectedService = service && selectedVm ? selectedVm.services[service] : undefined;
  const servicePath = selectedService?.location;
  const serviceUseSudo = Boolean(selectedService?.use_sudo);
  const canToggleServiceUseSudo = Boolean(canEditConfig && config && vm && service && selectedVm && selectedService);
  const defaultPath = servicePath || ".";
  const [directoryPath, setDirectoryPath] = useState(defaultPath);
  const [directoryInputPath, setDirectoryInputPath] = useState(defaultPath);
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [filePath, setFilePath] = useState("");
  const [content, setContent] = useState("");
  const [openedPath, setOpenedPath] = useState("");
  const [modifiedAt, setModifiedAt] = useState("");
  const [backupPath, setBackupPath] = useState("");
  const [leftPath, setLeftPath] = useState("");
  const [rightPath, setRightPath] = useState("");
  const [diff, setDiff] = useState<RemoteFileDiffResult | null>(null);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const editorWindowRef = useRef<Window | null>(null);
  const editorRootRef = useRef<Root | null>(null);
  const editorCloseTimerRef = useRef<number | null>(null);
  const diffWindowRef = useRef<Window | null>(null);
  const diffRootRef = useRef<Root | null>(null);
  const diffCloseTimerRef = useRef<number | null>(null);
  const downloadAbortControllerRef = useRef<AbortController | null>(null);
  const openRequestSerialRef = useRef(0);
  const contextKey = `${config?.site ?? ""}/${vm ?? ""}/${service ?? ""}`;
  const previousContextKeyRef = useRef(contextKey);

  const canUse = Boolean(config && vm);

  useEffect(() => {
    if (previousContextKeyRef.current !== contextKey) {
      stopEditorCloseTimer();
      stopDiffCloseTimer();
      editorWindowRef.current = null;
      editorRootRef.current = null;
      diffWindowRef.current = null;
      diffRootRef.current = null;
      previousContextKeyRef.current = contextKey;
    }
    setDirectoryPath(defaultPath);
    setDirectoryInputPath(defaultPath);
    setEntries([]);
    setFilePath("");
    setContent("");
    setOpenedPath("");
    setModifiedAt("");
    setBackupPath("");
    setLeftPath("");
    setRightPath("");
    setDiff(null);
    setMessage("");
    openRequestSerialRef.current += 1;
    downloadAbortControllerRef.current?.abort();
    downloadAbortControllerRef.current = null;
    setTransfer(null);
    setDownloadingPath(null);
    setDirty(false);
  }, [contextKey, defaultPath, config?.site, vm, service]);

  useEffect(() => {
    renderEditorWindow();
    renderDiffWindow();
  });

  useEffect(() => {
    return () => {
      downloadAbortControllerRef.current?.abort();
      downloadAbortControllerRef.current = null;
      disposeEditorWindow(true);
      disposeDiffWindow(true);
    };
  }, []);

  function stopEditorCloseTimer() {
    if (editorCloseTimerRef.current !== null) {
      window.clearInterval(editorCloseTimerRef.current);
      editorCloseTimerRef.current = null;
    }
  }

  function disposeEditorWindow(closeWindow = false) {
    stopEditorCloseTimer();
    try {
      editorRootRef.current?.unmount();
    } catch {
      // The external tab document may already be gone.
    }
    editorRootRef.current = null;

    const editorWindow = editorWindowRef.current;
    if (closeWindow && editorWindow && !editorWindow.closed) {
      editorWindow.close();
    }
    editorWindowRef.current = null;
  }

  function stopDiffCloseTimer() {
    if (diffCloseTimerRef.current !== null) {
      window.clearInterval(diffCloseTimerRef.current);
      diffCloseTimerRef.current = null;
    }
  }

  function disposeDiffWindow(closeWindow = false) {
    stopDiffCloseTimer();
    try {
      diffRootRef.current?.unmount();
    } catch {
      // The external tab document may already be gone.
    }
    diffRootRef.current = null;

    const diffWindow = diffWindowRef.current;
    if (closeWindow && diffWindow && !diffWindow.closed) {
      diffWindow.close();
    }
    diffWindowRef.current = null;
  }

  function ensureEditorWindow() {
    const currentWindow = editorWindowRef.current;
    if (currentWindow && !currentWindow.closed && editorRootRef.current) {
      currentWindow.focus();
      return true;
    }

    disposeEditorWindow(false);
    const windowName = `maintain-tool-remote-editor-${safeWindowKey(config?.site)}-${safeWindowKey(vm)}-${safeWindowKey(service)}`;
    const popupUrl = buildPopupUrl("remote-editor", config?.site, vm, service);
    const editorWindow = window.open(popupUrl, windowName);
    if (!editorWindow) {
      setMessage("Remote editor tab was blocked. Allow new tabs for this site and try again.");
      return false;
    }

    editorWindowRef.current = editorWindow;
    editorWindow.document.open();
    editorWindow.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Remote File Editor</title>
  </head>
  <body>
    <div id="remote-editor-root"></div>
  </body>
</html>`);
    editorWindow.document.close();
    try {
      editorWindow.history.replaceState(null, "", popupUrl);
    } catch {
      // Ignore URL update failures in restricted browser contexts.
    }
    editorWindow.document.documentElement.dataset.theme = theme;

    const style = editorWindow.document.createElement("style");
    style.textContent = `
      :root {
        color: var(--text);
        background: var(--app-bg);
        color-scheme: light dark;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        --app-bg: #f8f9fa;
        --button-bg: #ffffff;
        --field-bg: #ffffff;
        --focus-border: #86b7fe;
        --focus-ring: #0d6efd;
        --message: #0d6efd;
        --muted: #6c757d;
        --panel-border: #dee2e6;
        --primary: #0d6efd;
        --primary-text: #ffffff;
        --row-bg: #ffffff;
        --soft-border: #e9ecef;
        --success: #198754;
        --terminal-bg: #212529;
        --terminal-text: #f8f9fa;
        --text: #212529;
        --warning: #fd7e14;
      }
      :root[data-theme="dark"] {
          --app-bg: #212529;
          --button-bg: #2b3035;
          --field-bg: #212529;
          --focus-border: #6ea8fe;
          --focus-ring: #6ea8fe;
          --message: #6ea8fe;
          --muted: #adb5bd;
          --panel-border: #495057;
          --primary: #0d6efd;
          --primary-text: #ffffff;
          --row-bg: #2b3035;
          --soft-border: #343a40;
          --success: #75b798;
          --terminal-bg: #111315;
          --terminal-text: #f8f9fa;
          --text: #f8f9fa;
          --warning: #feb272;
      }
      * { box-sizing: border-box; }
      body { margin: 0; }
      button, input, textarea, select { font: inherit; }
      button {
        background: var(--button-bg);
        border: 1px solid var(--panel-border);
        border-radius: 6px;
        color: var(--text);
        cursor: pointer;
        padding: 6px 12px;
      }
      button:hover:not(:disabled) {
        background: color-mix(in srgb, var(--primary) 8%, var(--button-bg));
        border-color: var(--muted);
      }
      button:disabled { cursor: not-allowed; opacity: 0.5; }
      button.primary { background: var(--primary); border-color: var(--primary); color: var(--primary-text); }
      button.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--primary) 88%, var(--text)); }
      input, textarea, select {
        background: var(--field-bg);
        border: 1px solid var(--panel-border);
        border-radius: 6px;
        color: var(--text);
        padding: 6px 12px;
      }
      input, textarea {
        width: 100%;
      }
      :where(button, input, textarea, select, [tabindex]):focus { outline: none; }
      :where(button, input, textarea, select, [tabindex]):focus-visible:not(:disabled) {
        outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent);
        outline-offset: 2px;
      }
      @media (forced-colors: active) {
        :where(button, input, textarea, select, [tabindex]):focus-visible:not(:disabled) {
          outline: 2px solid Highlight;
        }
      }
      :where(input, textarea, select):hover:not(:disabled) { border-color: var(--muted); }
      :where(input, textarea, select):focus { border-color: var(--focus-border); }
      :where(input, textarea, select):disabled { cursor: not-allowed; opacity: 0.5; }
      textarea { font-family: "SFMono-Regular", Consolas, monospace; }
      .remote-editor {
        display: grid;
        gap: 14px;
        margin: 0 auto;
        max-width: 1600px;
        min-height: 100vh;
        overflow: visible;
        padding: 18px;
      }
      .remote-editor .editor-grid > .file-pane {
        position: sticky;
        top: 12px;
        max-height: calc(100vh - 36px);
        overflow: auto;
      }
      .remote-header { align-items: center; display: flex; gap: 14px; justify-content: space-between; }
      .remote-header h1 { font-size: 20px; margin: 0 0 4px; }
      .muted { color: var(--muted); margin: 0; }
      .message { color: var(--message); margin: 0; }
      .pill {
        align-items: center;
        background: color-mix(in srgb, var(--muted) 10%, transparent);
        border: 1px solid color-mix(in srgb, var(--muted) 38%, transparent);
        border-radius: 999px;
        color: var(--muted);
        display: inline-flex;
        flex: 0 1 auto;
        font-size: 12px;
        font-weight: 600;
        gap: 6px;
        line-height: 1.25;
        max-width: min(100%, 20rem);
        min-width: 0;
        padding: 4px 9px;
        white-space: nowrap;
      }
      .pill-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .pill-success {
        background: color-mix(in srgb, var(--success) 14%, transparent);
        border-color: color-mix(in srgb, var(--success) 42%, transparent);
        color: var(--success);
      }
      .pill-warning {
        background: color-mix(in srgb, var(--warning) 14%, transparent);
        border-color: color-mix(in srgb, var(--warning) 42%, transparent);
        color: var(--warning);
      }
      .pill-info {
        background: color-mix(in srgb, var(--message) 13%, transparent);
        border-color: color-mix(in srgb, var(--message) 40%, transparent);
        color: var(--message);
      }
      .path-row, .button-row, .toolbar-row { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; }
      .field-prefix { color: var(--muted); font-size: 12px; font-weight: 700; white-space: nowrap; }
      .path-row input { min-width: 260px; width: auto; flex: 1; }
      .checkbox-label { align-items: center; color: var(--text); display: inline-flex; gap: 8px; white-space: nowrap; }
      .checkbox-label input { width: auto; }
      .file-input { max-width: 320px; }
      .remote-directory-input {
        flex: 1 1 520px;
        min-width: 360px;
      }
      .transfer-progress { display: grid; gap: 6px; min-width: 0; }
      .transfer-progress-meta {
        align-items: center;
        color: var(--muted);
        display: flex;
        font-size: 13px;
        gap: 12px;
        justify-content: space-between;
        min-width: 0;
      }
      .transfer-progress-label {
        color: var(--text);
        flex: 1 1 auto;
        font-weight: 600;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .transfer-progress-detail {
        flex: 0 1 auto;
        max-width: 55%;
        overflow: hidden;
        text-align: right;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .transfer-progress-bar {
        accent-color: var(--primary);
        display: block;
        height: 10px;
        width: 100%;
      }
      .editor-grid {
        --file-pane-width: 240px;
        align-items: start;
        display: grid;
        gap: 0;
        grid-template-columns: clamp(200px, var(--file-pane-width), calc(100% - 374px)) 14px minmax(0, 1fr);
        min-height: 0;
        overflow: visible;
      }
      .file-pane-resize-handle {
        align-self: stretch;
        background: transparent;
        border: 0;
        border-radius: 0;
        cursor: col-resize;
        min-height: 240px;
        padding: 0;
        position: relative;
        touch-action: none;
        width: 14px;
      }
      .file-pane-resize-handle::before {
        background: var(--panel-border);
        border-radius: 999px;
        bottom: 0;
        content: "";
        left: 50%;
        position: absolute;
        top: 0;
        transform: translateX(-50%);
        transition: background 120ms ease, width 120ms ease;
        width: 2px;
      }
      .file-pane-resize-handle:hover::before,
      .file-pane-resize-handle:focus-visible::before {
        background: var(--primary);
        width: 4px;
      }
      body.file-pane-resizing,
      body.file-pane-resizing * {
        cursor: col-resize !important;
        user-select: none !important;
      }
      .file-pane {
        align-content: start;
        display: grid;
        gap: 10px;
        min-width: 0;
      }
      .edit-pane {
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: calc(100vh - 36px);
        min-width: 0;
      }
      .file-browser-address { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr) auto auto; }
      .file-list-shell {
        --file-name-column: 220px;
        border: 1px solid var(--panel-border);
        border-radius: 6px;
        overflow: hidden;
      }
      .file-list-header {
        align-items: center;
        background: var(--button-bg);
        border-bottom: 1px solid var(--panel-border);
        color: var(--muted);
        display: grid;
        font-size: 12px;
        font-weight: 700;
        gap: 8px;
        grid-template-columns: minmax(0, 1fr);
        padding: 6px 8px;
      }
      .file-list-header.compact { grid-template-columns: minmax(0, 1fr); }
      .file-header-cell {
        align-items: center;
        display: flex;
        min-width: 0;
        position: relative;
      }
      .file-sort-button {
        background: transparent;
        border: 0;
        color: inherit;
        font-size: 12px;
        font-weight: 700;
        overflow: hidden;
        padding: 0;
        text-align: left;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .file-sort-button:hover:not(:disabled) { color: var(--text); }
      .file-resize-handle {
        align-self: stretch;
        background: transparent;
        border: 0;
        border-radius: 0;
        cursor: col-resize;
        margin: -6px -6px -6px auto;
        padding: 0;
        width: 10px;
      }
      .file-resize-handle:hover { background: color-mix(in srgb, var(--primary) 28%, transparent); }
      .file-list { display: block; height: auto; max-height: none; overflow: visible; }
      .file-row {
        align-items: center;
        background: var(--row-bg);
        border: 0;
        border-bottom: 1px solid var(--soft-border);
        display: grid;
        gap: 8px;
        grid-template-columns: minmax(0, 1fr);
        min-height: 32px;
        padding: 0 8px;
        position: relative;
      }
      .tree-file-row {
        grid-template-columns: 24px minmax(0, 1fr);
        padding-left: calc(6px + var(--tree-level, 0) * 10px);
      }
      .tree-file-row:hover,
      .tree-file-row:focus-within,
      .tree-file-row.selected {
        grid-template-columns: 24px minmax(0, 1fr) auto;
      }
      .file-row:last-child { border-bottom: 0; }
      .file-row:hover { background: color-mix(in srgb, var(--primary) 8%, var(--row-bg)); }
      .file-row.selected { background: color-mix(in srgb, var(--primary) 18%, var(--row-bg)); }
      .tree-file-row.parent-row { grid-template-columns: minmax(0, 1fr) auto; }
      .tree-file-row.parent-row:hover,
      .tree-file-row.parent-row:focus-within,
      .tree-file-row.parent-row.selected {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .file-main {
        align-items: center;
        background: transparent;
        border: 0;
        border-radius: 0;
        display: flex;
        gap: 7px;
        min-width: 0;
        padding: 5px 0;
        text-align: left;
      }
      .tree-disclosure {
        align-items: center;
        background: transparent;
        border: 0;
        border-radius: 0;
        color: var(--muted);
        display: inline-flex;
        height: 24px;
        justify-content: center;
        padding: 0;
        width: 24px;
      }
      .tree-disclosure.placeholder {
        cursor: default;
        visibility: hidden;
      }
      .file-main:hover:not(:disabled) { background: transparent; border-color: transparent; }
      .file-name-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .file-hover-meta,
      .file-actions {
        display: none;
      }
      .file-row:hover .file-hover-meta {
        display: inline-flex;
        color: var(--muted);
        font-size: 12px;
        justify-self: end;
        white-space: nowrap;
      }
      .file-row:focus-within .file-hover-meta,
      .file-row.selected .file-hover-meta { display: none; }
      .file-row:focus-within .file-actions,
      .file-row.selected .file-actions {
        align-items: center;
        display: inline-flex;
        gap: 4px;
        justify-self: end;
        pointer-events: auto;
      }
      .file-actions {
        background: color-mix(in srgb, var(--row-bg) 82%, transparent);
        border: 1px solid var(--soft-border);
        border-radius: 6px;
        padding: 2px;
      }
      .tree-file-row.parent-row .file-actions { display: none !important; }
      .file-actions button { font-size: 12px; padding: 0; }
      .file-actions .icon-button {
        align-items: center;
        display: inline-flex;
        height: 24px;
        justify-content: center;
        width: 24px;
      }
      .tree-context-menu {
        background: var(--button-bg);
        border: 1px solid var(--panel-border);
        border-radius: 8px;
        box-shadow: 0 8px 24px color-mix(in srgb, #000 22%, transparent);
        display: grid;
        gap: 2px;
        max-height: calc(100vh - 16px);
        max-width: min(280px, calc(100vw - 16px));
        min-width: min(172px, calc(100vw - 16px));
        overflow-x: hidden;
        overflow-y: auto;
        padding: 4px;
        position: fixed;
        z-index: 1000;
      }
      .tree-context-menu button {
        align-items: center;
        background: transparent;
        border: 0;
        border-radius: 5px;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font-size: 13px;
        min-width: 0;
        padding: 7px 10px;
        text-align: left;
        width: 100%;
      }
      .tree-context-menu button:hover:not(:disabled),
      .tree-context-menu button:focus-visible:not(:disabled) {
        background: color-mix(in srgb, var(--primary) 14%, var(--button-bg));
        outline-offset: -3px;
      }
      .tree-context-menu button:disabled { cursor: default; opacity: 0.45; }
      .tree-context-menu button.danger { color: #dc3545; }
      .tree-context-menu button.danger:hover:not(:disabled),
      .tree-context-menu button.danger:focus-visible:not(:disabled) {
        background: color-mix(in srgb, #dc3545 14%, var(--button-bg));
        outline-color: color-mix(in srgb, #dc3545 55%, transparent);
      }
      .tree-context-menu-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .tree-context-sep { background: var(--soft-border); height: 1px; margin: 3px 2px; }
      .icon-button svg {
        height: 14px;
        stroke: currentColor;
        stroke-linecap: round;
        stroke-linejoin: round;
        stroke-width: 2;
        width: 14px;
      }
      .empty-state { border: 1px dashed var(--panel-border); border-radius: 6px; color: var(--muted); padding: 18px; }
      .remote-editor-content-wrap {
        background: var(--field-bg);
        border: 1px solid var(--panel-border);
        border-radius: 6px;
        flex: 1 1 auto;
        min-height: 300px;
        overflow: hidden;
        position: relative;
      }
      .floating-find-panel {
        background: var(--button-bg);
        border: 1px solid var(--panel-border);
        border-radius: 8px;
        box-shadow: 0 8px 20px color-mix(in srgb, #000 18%, transparent);
        display: grid;
        gap: 8px;
        left: 12px;
        min-width: 280px;
        padding: 8px;
        position: fixed;
        top: 12px;
        width: min(360px, calc(100vw - 24px));
        z-index: 1000;
      }
      .floating-find-header {
        align-items: center;
        cursor: move;
        display: flex;
        font-size: 12px;
        font-weight: 700;
        justify-content: space-between;
      }
      .floating-find-body {
        align-items: center;
        display: grid;
        gap: 6px;
        grid-template-columns: minmax(0, 1fr) auto auto;
      }
      .floating-find-count {
        color: var(--muted);
        font-size: 12px;
        justify-self: end;
        white-space: nowrap;
      }
      .floating-find-actions {
        align-items: center;
        display: inline-flex;
        gap: 4px;
      }
      .remote-file-code-editor {
        height: 100%;
      }
      .remote-file-code-editor .cm-theme,
      .remote-file-code-editor .cm-editor {
        height: 100%;
      }
      .remote-file-code-editor .cm-editor {
        background: transparent;
        border: 0;
        border-radius: 0;
        font-size: 12px;
        min-height: 300px;
      }
      .remote-file-code-editor .cm-scroller {
        font-family: "SFMono-Regular", Consolas, monospace;
        line-height: 1.5;
      }
      .remote-file-code-editor .cm-gutters {
        background: color-mix(in srgb, var(--button-bg) 88%, var(--soft-border));
        border-right: 1px solid var(--panel-border);
        color: var(--muted);
      }
      .remote-file-code-editor .cm-content {
        padding: 10px 12px;
      }
      .remote-file-code-editor .cm-lineNumbers .cm-gutterElement {
        padding-top: 0;
      }
      .remote-file-code-editor .cm-editor.cm-focused {
        box-shadow: none;
      }
      .remote-file-code-editor:has(.cm-content:focus-visible) {
        outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent);
        outline-offset: 2px;
      }
      .remote-file-code-editor .cm-content:focus {
        outline: none;
      }
      .remote-file-code-editor .cm-line {
        overflow-wrap: normal;
        word-break: normal;
      }
      .remote-file-code-editor .cm-activeLine,
      .remote-file-code-editor .cm-activeLineGutter {
        background: transparent;
      }
      .remote-file-code-editor .cm-search-match {
        background: color-mix(in srgb, #ffc107 58%, transparent);
        border-radius: 2px;
        box-shadow: inset 0 -1px 0 color-mix(in srgb, #b58100 65%, transparent);
      }
      .remote-file-code-editor .cm-search-match-active {
        background: color-mix(in srgb, #ffc107 88%, transparent);
      }
      .remote-diff-box { border-top: 1px solid var(--soft-border); display: grid; gap: 10px; padding-top: 12px; }
      .subsection-title { font-weight: 700; }
      .diff-input-grid { align-items: end; display: grid; gap: 8px; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto auto; }
      .diff-input-grid label { color: var(--text); display: grid; gap: 6px; font-size: 14px; }
      .diff-output {
        background: var(--terminal-bg);
        border: 1px solid var(--soft-border);
        border-radius: 6px;
        color: var(--terminal-text);
        font-family: "SFMono-Regular", Consolas, monospace;
        font-size: 12px;
        line-height: 1.5;
        margin: 0;
        max-height: 300px;
        overflow: auto;
        padding: 12px;
        white-space: pre-wrap;
      }
      @media (max-width: 900px) {
        .editor-grid, .diff-input-grid { grid-template-columns: 1fr; }
        .file-pane-resize-handle { display: none; }
        .file-browser-address { grid-template-columns: 1fr; }
        .file-list-header, .file-row { grid-template-columns: minmax(160px, var(--file-name-column)) 64px 108px; }
        .file-list-header.compact { grid-template-columns: minmax(0, 1fr); }
        .tree-file-row { grid-template-columns: 24px minmax(0, 1fr); }
        .file-list { height: 260px; }
        .transfer-progress-meta { align-items: flex-start; flex-direction: column; gap: 2px; }
        .transfer-progress-detail { max-width: 100%; text-align: left; width: 100%; }
      }
    `;
    editorWindow.document.head.appendChild(style);

    const host = editorWindow.document.getElementById("remote-editor-root");
    if (!host) {
      disposeEditorWindow(true);
      setMessage("Remote editor window failed to initialize.");
      return false;
    }

    editorRootRef.current = createRoot(host);
    editorCloseTimerRef.current = window.setInterval(() => {
      if (!editorWindow.closed) return;
      disposeEditorWindow(false);
      setMessage("Remote editor window closed.");
    }, 500);

    renderEditorWindow();
    editorWindow.focus();
    return true;
  }

  function renderEditorWindow() {
    const editorWindow = editorWindowRef.current;
    const editorRoot = editorRootRef.current;
    if (!editorWindow || editorWindow.closed || !editorRoot) return;

    editorWindow.document.documentElement.dataset.theme = theme;
    editorWindow.document.title = `Remote File Editor - ${config?.site ?? "Ops"}`;
    editorRoot.render(
      <RemoteEditorWindow
        backupPath={backupPath}
        canUse={canUse}
        content={content}
        diff={diff}
        directoryPath={directoryPath}
        directoryInputPath={directoryInputPath}
        dirty={dirty}
        entries={entries}
        filePath={filePath}
        loading={loading}
        message={message}
        modifiedAt={modifiedAt}
        openedPath={openedPath}
        servicePath={servicePath}
        serviceUseSudo={serviceUseSudo}
        site={config?.site}
        theme={theme}
        transfer={transfer}
        vm={vm}
        canToggleServiceUseSudo={canToggleServiceUseSudo}
        downloadingPath={downloadingPath}
        leftPath={leftPath}
        rightPath={rightPath}
        onBrowse={browse}
        onChangeContent={() => setDirty(true)}
        onCompare={compareFiles}
        onCompareBrowser={compareWithBrowser}
        onDownload={download}
        onDelete={removeEntry}
        onOpenFile={openFile}
        onOpenDiff={() => renderDiffWindow(diff, true)}
        onRename={rename}
        onSave={saveFile}
        onSetFilePath={setFilePath}
        onSetLeftPath={setLeftPath}
        onSetMessage={setMessage}
        onSetRightPath={setRightPath}
        onSetServiceUseSudo={updateServiceUseSudo}
        onShowInfo={showEntryInfo}
        onUseCommonName={(name, basePath) => setFilePath(joinRemotePath(basePath || directoryInputPath || directoryPath || defaultPath, name))}
        onUseServicePath={() => setDirectoryInputPath(defaultPath)}
        onUpload={upload}
        onCancelDownload={cancelDownload}
      />,
    );
  }

  function ensureDiffWindow() {
    const currentWindow = diffWindowRef.current;
    if (currentWindow && !currentWindow.closed && diffRootRef.current) {
      currentWindow.focus();
      return true;
    }

    disposeDiffWindow(false);
    const windowName = `maintain-tool-diff-viewer-${safeWindowKey(config?.site)}-${safeWindowKey(vm)}-${safeWindowKey(service)}`;
    const popupUrl = buildPopupUrl("remote-diff", config?.site, vm, service);
    const diffWindow = window.open(popupUrl, windowName);
    if (!diffWindow) {
      setMessage("Diff tab was blocked. Allow new tabs for this site and try again.");
      return false;
    }

    diffWindowRef.current = diffWindow;
    diffWindow.document.open();
    diffWindow.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Remote File Diff</title>
  </head>
  <body>
    <div id="remote-diff-root"></div>
  </body>
</html>`);
    diffWindow.document.close();
    try {
      diffWindow.history.replaceState(null, "", popupUrl);
    } catch {
      // Ignore URL update failures in restricted browser contexts.
    }
    diffWindow.document.documentElement.dataset.theme = theme;

    const style = diffWindow.document.createElement("style");
    style.textContent = `
      :root {
        color-scheme: light dark;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        --app-bg: #f8f9fa;
        --blank-bg: #f1f3f5;
        --cell-border: #dee2e6;
        --context-bg: #ffffff;
        --hunk-bg: #cfe2ff;
        --line-no: #6c757d;
        --muted: #6c757d;
        --focus-ring: #0d6efd;
        --removed-bg: #f8d7da;
        --removed-border: #f1aeb5;
        --removed-text: #842029;
        --added-bg: #d1e7dd;
        --added-border: #a3cfbb;
        --added-text: #0f5132;
        --text: #212529;
      }
      :root[data-theme="dark"] {
          --app-bg: #212529;
          --blank-bg: #343a40;
          --cell-border: #495057;
          --context-bg: #2b3035;
          --hunk-bg: #031633;
          --line-no: #adb5bd;
          --muted: #adb5bd;
          --focus-ring: #6ea8fe;
          --removed-bg: #2c0b0e;
          --removed-border: #842029;
          --removed-text: #ea868f;
          --added-bg: #051b11;
          --added-border: #0f5132;
          --added-text: #75b798;
          --text: #f8f9fa;
      }
      * { box-sizing: border-box; }
      body { background: var(--app-bg); color: var(--text); margin: 0; }
      .diff-viewer { display: grid; gap: 14px; padding: 18px; }
      .diff-header { align-items: start; display: flex; gap: 16px; justify-content: space-between; }
      h1 { font-size: 20px; margin: 0 0 6px; }
      .muted { color: var(--muted); margin: 0; overflow-wrap: anywhere; }
      .diff-grid { border: 1px solid var(--cell-border); border-radius: 6px; display: grid; overflow: hidden; }
      .diff-labels, .diff-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      .diff-labels { background: var(--blank-bg); border-bottom: 1px solid var(--cell-border); font-weight: 700; position: sticky; top: 0; z-index: 1; }
      .diff-label { overflow-wrap: anywhere; padding: 10px 12px; }
      .diff-label + .diff-label, .diff-cell + .diff-cell { border-left: 1px solid var(--cell-border); }
      .diff-hunk { background: var(--hunk-bg); border-bottom: 1px solid var(--cell-border); color: var(--text); font-family: "SFMono-Regular", Consolas, monospace; font-size: 12px; padding: 7px 12px; }
      .diff-cell { border-bottom: 1px solid var(--cell-border); display: grid; font-family: "SFMono-Regular", Consolas, monospace; font-size: 12px; grid-template-columns: 56px minmax(0, 1fr); line-height: 1.5; min-height: 26px; }
      .diff-no { color: var(--line-no); padding: 4px 8px; text-align: right; user-select: none; }
      .diff-text { overflow-wrap: anywhere; padding: 4px 10px; white-space: pre-wrap; }
      .diff-cell.context { background: var(--context-bg); }
      .diff-cell.blank { background: var(--blank-bg); }
      .diff-cell.removed, .diff-cell.changed-left { background: var(--removed-bg); color: var(--removed-text); }
      .diff-cell.added, .diff-cell.changed-right { background: var(--added-bg); color: var(--added-text); }
      .diff-cell.removed, .diff-cell.changed-left { box-shadow: inset 3px 0 0 var(--removed-border); }
      .diff-cell.added, .diff-cell.changed-right { box-shadow: inset 3px 0 0 var(--added-border); }
      .empty-state { border: 1px dashed var(--cell-border); border-radius: 6px; color: var(--muted); padding: 18px; }
      @media (max-width: 820px) {
        .diff-labels, .diff-row { grid-template-columns: 1fr; }
        .diff-cell + .diff-cell, .diff-label + .diff-label { border-left: 0; }
      }
    `;
    diffWindow.document.head.appendChild(style);

    const host = diffWindow.document.getElementById("remote-diff-root");
    if (!host) {
      disposeDiffWindow(true);
      setMessage("Diff window failed to initialize.");
      return false;
    }

    diffRootRef.current = createRoot(host);
    diffCloseTimerRef.current = window.setInterval(() => {
      if (!diffWindow.closed) return;
      disposeDiffWindow(false);
    }, 500);

    diffWindow.focus();
    return true;
  }

  function renderDiffWindow(nextDiff = diff, openIfNeeded = false) {
    if (!nextDiff) return;
    if (openIfNeeded && !ensureDiffWindow()) return;

    const diffWindow = diffWindowRef.current;
    const diffRoot = diffRootRef.current;
    if (!diffWindow || diffWindow.closed || !diffRoot) return;

    diffWindow.document.documentElement.dataset.theme = theme;
    diffWindow.document.title = `Diff - ${nextDiff.left_path} <> ${nextDiff.right_path}`;
    diffRoot.render(<RemoteFileDiffViewer diff={nextDiff} />);
    diffWindow.focus();
  }

  function confirmDiscardDirty() {
    if (!dirty) return Promise.resolve(true);
    const promptWindow = editorWindowRef.current && !editorWindowRef.current.closed ? editorWindowRef.current : window;
    return showConfirm("Current file has unsaved changes. Discard them?", {
      confirmLabel: "Discard",
      danger: true,
      targetWindow: promptWindow,
    });
  }

  async function browse(nextPath = directoryInputPath) {
    if (!config || !vm) return;
    if (!ensureEditorWindow()) return;
    setLoading(true);
    setMessage("");
    try {
      const normalizedPath = nextPath.trim() || ".";
      const result = await listSftp(config.site, vm, normalizedPath);
      setEntries(result);
      setDirectoryPath(normalizedPath);
      setDirectoryInputPath(normalizedPath);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function openFile(path = filePath, size?: number) {
    if (!config || !vm) return;
    const targetPath = path.trim();
    if (!targetPath || !(await confirmDiscardDirty())) return;
    if (size !== undefined && size > MAX_BROWSER_OPEN_BYTES) {
      setMessage(`${targetPath} is larger than 1 MB. Use Download instead of opening it in the browser.`);
      return;
    }
    if (!ensureEditorWindow()) return;
    const requestSerial = openRequestSerialRef.current + 1;
    openRequestSerialRef.current = requestSerial;
    setFilePath(targetPath);
    setOpenedPath("");
    setContent("");
    setModifiedAt("");
    setBackupPath("");
    setLeftPath("");
    setRightPath(targetPath);
    setDirty(false);
    setLoading(true);
    setMessage("");
    setDiff(null);
    try {
      const result = await openRemoteFile(config.site, vm, targetPath);
      if (requestSerial !== openRequestSerialRef.current) return;
      if (result.requires_confirmation && result.is_utf8 === false) {
        const promptWindow = editorWindowRef.current && !editorWindowRef.current.closed ? editorWindowRef.current : window;
        const preview = [
          `${result.path} is not valid UTF-8.`,
          "First 128 bytes:",
          result.preview_bytes_hex || "(empty)",
          result.preview_text ? `Text preview:\n${result.preview_text}` : "",
          "Continue opening it as text? Invalid bytes will be replaced.",
        ]
          .filter(Boolean)
          .join("\n\n");
        if (!(await showConfirm(preview, { title: "Open non-UTF-8 file?", confirmLabel: "Open as text", targetWindow: promptWindow }))) {
          if (requestSerial !== openRequestSerialRef.current) return;
          setMessage(`Cancelled opening ${result.path}; file is not valid UTF-8.`);
          return;
        }

        const forcedResult = await openRemoteFile(config.site, vm, targetPath, true);
        if (requestSerial !== openRequestSerialRef.current) return;
        setFilePath(forcedResult.path);
        setOpenedPath(forcedResult.path);
        setContent(forcedResult.content);
        setModifiedAt(formatTimestamp(forcedResult.modified_at));
        setBackupPath("");
        setLeftPath("");
        setRightPath(forcedResult.path);
        setDirty(false);
        setMessage(`Opened ${forcedResult.path} as text with replacement characters (${forcedResult.size} bytes)`);
        return;
      }
      setFilePath(result.path);
      setOpenedPath(result.path);
      setContent(result.content);
      setModifiedAt(formatTimestamp(result.modified_at));
      setBackupPath("");
      setLeftPath("");
      setRightPath(result.path);
      setDirty(false);
      setMessage(`Opened ${result.path} (${result.size} bytes)`);
    } catch (error) {
      if (requestSerial !== openRequestSerialRef.current) return;
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestSerial === openRequestSerialRef.current) {
        setLoading(false);
      }
    }
  }

  async function saveFile(nextContent = content) {
    if (!config || !vm) return;
    const targetPath = (openedPath || filePath).trim();
    if (!targetPath) return;
    if (!ensureEditorWindow()) return;
    setLoading(true);
    setMessage("");
    setDiff(null);
    try {
      const result = await saveRemoteFile(config.site, vm, targetPath, nextContent, serviceUseSudo);
      setFilePath(result.path);
      setOpenedPath(result.path);
      setContent(nextContent);
      setBackupPath(result.backup_path ?? "");
      setLeftPath(result.backup_path ?? "");
      setRightPath(result.path);
      setDirty(false);
      setMessage(
        result.backup_path
          ? `Saved ${result.path}; backup created at ${result.backup_path}`
          : `Saved ${result.path}; no previous file was found to back up`,
      );
      if (directoryPath) {
        const refreshed = await listSftp(config.site, vm, directoryPath);
        setEntries(refreshed);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function upload(file: File) {
    if (!config || !vm) return;
    if (!ensureEditorWindow()) return;
    setMessage("");
    setTransfer({ label: `Uploading ${file.name}`, loaded: 0, total: file.size, percent: 0 });
    try {
      const result = await uploadSftp(config.site, vm, directoryPath || ".", file, (progress) => {
        setTransfer({ label: `Uploading ${file.name}`, ...progress });
      });
      const refreshed = await listSftp(config.site, vm, directoryPath || ".");
      setEntries(refreshed);
      setMessage(`Uploaded ${result.remote_path} (${result.size} bytes)`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setTransfer(null);
    }
  }

  async function download(entry: SftpEntry) {
    if (!config || !vm || entry.is_dir) return;
    if (!ensureEditorWindow()) return;
    downloadAbortControllerRef.current?.abort();
    const controller = new AbortController();
    downloadAbortControllerRef.current = controller;
    setMessage("");
    setDownloadingPath(entry.path);
    setTransfer({ label: `Downloading ${entry.name}`, loaded: 0, total: entry.size, percent: 0 });
    try {
      const result = await downloadSftp(config.site, vm, entry.path, entry.name, (progress) => {
        setTransfer({ label: `Downloading ${entry.name}`, ...progress });
      }, controller.signal);
      setMessage(`Sent ${result.filename} to browser downloads (${result.size} bytes)`);
    } catch (error) {
      const cancelled =
        (error instanceof DOMException && error.name === "AbortError") ||
        (error instanceof Error && /abort|cancel/i.test(error.message));
      setMessage(cancelled ? "Download cancelled." : error instanceof Error ? error.message : String(error));
    } finally {
      if (downloadAbortControllerRef.current === controller) {
        downloadAbortControllerRef.current = null;
      }
      setDownloadingPath(null);
      setTransfer(null);
    }
  }

  function cancelDownload() {
    if (!downloadAbortControllerRef.current) return;
    downloadAbortControllerRef.current.abort();
    downloadAbortControllerRef.current = null;
    setMessage("Cancelling download...");
  }

  async function rename(entry: SftpEntry) {
    if (!config || !vm) return;
    const promptWindow = editorWindowRef.current && !editorWindowRef.current.closed ? editorWindowRef.current : window;
    const newName = (await showPrompt("Rename to", entry.name, { targetWindow: promptWindow }))?.trim();
    if (!newName || newName === entry.name) return;

    setMessage("");
    setLoading(true);
    try {
      const result = await renameSftp(config.site, vm, entry.path, newName);
      const refreshed = await listSftp(config.site, vm, directoryPath || ".");
      setEntries(refreshed);
      if (openedPath === entry.path) {
        setOpenedPath(result.remote_path);
        setFilePath(result.remote_path);
        setRightPath(result.remote_path);
      }
      setMessage(`Renamed to ${result.remote_path}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  function showEntryInfo(entry: SftpEntry) {
    const typeLabel = entry.is_symlink ? "symlink" : entry.is_dir ? "folder" : "file";
    const details = [
      `Type: ${typeLabel}`,
      `Path: ${entry.path}`,
      entry.is_dir ? "" : `Size: ${formatFileSize(entry.size)} (${entry.size} bytes)`,
      entry.modified_at ? `Modified: ${formatTimestamp(entry.modified_at)}` : "",
      entry.is_symlink && entry.symlink_target ? `Target: ${entry.symlink_target}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const promptWindow = editorWindowRef.current && !editorWindowRef.current.closed ? editorWindowRef.current : window;
    void showAlert(details, { title: "Entry Info", targetWindow: promptWindow });
    setMessage(details.replace(/\n/g, " | "));
  }

  async function removeEntry(entry: SftpEntry) {
    if (!config || !vm) return;
    const promptWindow = editorWindowRef.current && !editorWindowRef.current.closed ? editorWindowRef.current : window;
    const targetLabel = entry.is_dir ? `folder ${entry.path}` : `file ${entry.path}`;
    const hint = entry.is_dir ? "\nOnly empty folders can be deleted." : "";
    if (!(await showConfirm(`Delete ${targetLabel}?${hint}`, { danger: true, confirmLabel: "Delete", targetWindow: promptWindow }))) return;

    setMessage("");
    setLoading(true);
    try {
      const result = await deleteSftp(config.site, vm, entry.path);
      const refreshed = await listSftp(config.site, vm, directoryPath || ".");
      setEntries(refreshed);

      if (openedPath === entry.path || filePath === entry.path) {
        setFilePath("");
        setOpenedPath("");
        setContent("");
        setModifiedAt("");
        setBackupPath("");
        setLeftPath("");
        setRightPath("");
        setDiff(null);
        setDirty(false);
      } else {
        if (backupPath === entry.path) setBackupPath("");
        if (leftPath === entry.path) setLeftPath("");
        if (rightPath === entry.path) setRightPath("");
      }
      setMessage(`Deleted ${result.remote_path}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  function updateServiceUseSudo(value: boolean) {
    if (!config || !vm || !service || !selectedVm || !selectedService) return;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [service]: { ...selectedService, use_sudo: value },
          },
        },
      },
    });
  }

  async function compareFiles(nextLeft = leftPath, nextRight = rightPath || openedPath || filePath) {
    if (!config || !vm) return;
    if (!nextLeft.trim() || !nextRight.trim()) {
      setMessage("Select two remote files to compare.");
      return;
    }
    if (!ensureEditorWindow()) return;
    setLoading(true);
    setMessage("");
    try {
      const result = await diffRemoteFiles(config.site, vm, nextLeft.trim(), nextRight.trim());
      setDiff(result);
      setLeftPath(result.left_path);
      setRightPath(result.right_path);
      renderDiffWindow(result, true);
      setMessage(result.diff ? "Diff opened in comparison window." : "Files are identical; comparison window opened.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function compareWithBrowser(browserContent: string, nextLeft = leftPath || backupPath || openedPath || filePath) {
    if (!config || !vm) return;
    if (!nextLeft.trim()) {
      setMessage("Select a remote file to compare with browser content.");
      return;
    }
    if (!ensureEditorWindow()) return;
    setLoading(true);
    setMessage("");
    try {
      const rightLabel = `${openedPath || filePath || "browser content"} (browser)`;
      const result = await diffRemoteFileWithContent(config.site, vm, nextLeft.trim(), rightLabel, browserContent);
      setDiff(result);
      setLeftPath(result.left_path);
      setRightPath(result.right_path);
      renderDiffWindow(result, true);
      setMessage(result.diff ? "Browser diff opened in comparison window." : "Browser content matches the remote file; comparison window opened.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-title">
        Remote File Editor
        <Pill announce tone={dirty ? "warning" : openedPath ? "info" : "success"}>
          {dirty ? "Modified" : openedPath ? "Opened" : "Ready"}
        </Pill>
      </div>
      <p className="muted">{canUse ? `VM: ${vm}${servicePath ? ` / base: ${servicePath}` : ""}` : "Select or create a VM first."}</p>
      <div className="path-row remote-file-path-row">
        <input
          value={directoryInputPath}
          onChange={(event) => setDirectoryInputPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") browse(event.currentTarget.value);
          }}
          placeholder="/remote/directory"
        />
        <button disabled={!canUse || loading} onClick={() => browse()}>
          {loading ? "Working" : "Browse Files"}
        </button>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={serviceUseSudo}
            disabled={!canToggleServiceUseSudo}
            onChange={(event) => updateServiceUseSudo(event.target.checked)}
          />
          Use sudo
        </label>
      </div>
      {message ? <p className="message">{message}</p> : null}
    </section>
  );
}
