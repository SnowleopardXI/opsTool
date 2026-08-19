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
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import CodeMirror from "@uiw/react-codemirror";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { java } from "@codemirror/lang-java";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { oneDark } from "@codemirror/theme-one-dark";
import type { Extension } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { createRoot, type Root } from "react-dom/client";

import {
  createSftpEntry,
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
  type SftpTransferProgress,
} from "../api";
import { showAlert, showConfirm, showPrompt } from "./Dialog";
import { Pill } from "./Pill";
import type { Selection, SftpEntry, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  onChange: (config: SiteConfig) => void;
  theme?: "light" | "dark";
  canEditConfig?: boolean;
}

interface TransferState extends SftpTransferProgress {
  label: string;
}

interface DiffCell {
  kind: "added" | "blank" | "changed" | "context" | "removed";
  lineNumber?: number;
  text: string;
}

interface DiffRow {
  kind: "hunk" | "line";
  hunk?: string;
  left: DiffCell;
  right: DiffCell;
}

const MAX_BROWSER_OPEN_BYTES = 1 * 1024 * 1024;
const MIN_FILE_NAME_COLUMN_WIDTH = 180;
const MAX_FILE_NAME_COLUMN_WIDTH = 560;
const DEFAULT_FILE_PANE_WIDTH = 240;
const MIN_FILE_PANE_WIDTH = 200;
const MAX_FILE_PANE_WIDTH = 720;
const MIN_EDITOR_PANE_WIDTH = 360;
const FILE_PANE_RESIZE_HANDLE_WIDTH = 14;
const EDITOR_MIN_HEIGHT = 300;
const VERSION_BACKUP_NAME_RE = /^(.*)\.(\d{8}_\d{6}(?:\.\d+)?)\.bak$/;

type FileSortKey = "name" | "size";
type SortDirection = "asc" | "desc";

interface FileSort {
  key: FileSortKey;
  direction: SortDirection;
}

function joinRemotePath(base: string, name: string) {
  if (!base || base === ".") return name;
  return `${base.replace(/\/+$/, "")}/${name.replace(/^\/+/, "")}`;
}

function parentRemotePath(path: string) {
  const normalized = (path.trim() || ".").replace(/\/+$/, "") || "/";
  if (normalized === "." || normalized === "/") return undefined;
  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex < 0) return ".";
  if (slashIndex === 0) return "/";
  return normalized.slice(0, slashIndex);
}

function formatTimestamp(seconds?: number) {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleString();
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function nextSort(current: FileSort, key: FileSortKey): FileSort {
  if (current.key !== key) return { key, direction: "asc" };
  return { key, direction: current.direction === "asc" ? "desc" : "asc" };
}

function sortEntries(entries: SftpEntry[], sort: FileSort) {
  return [...entries].sort((left, right) => {
    if (left.is_dir !== right.is_dir) return left.is_dir ? -1 : 1;

    let result = 0;
    if (sort.key === "name") {
      result = left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" });
    } else {
      result = left.size - right.size;
    }

    if (result === 0) {
      result = left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" });
    }
    return sort.direction === "asc" ? result : -result;
  });
}

function parseVersionBackupName(name: string): { baseName: string; versionTag: string } | null {
  const match = name.match(VERSION_BACKUP_NAME_RE);
  if (!match) return null;
  return { baseName: match[1], versionTag: match[2] };
}

function isVersionBackupEntry(entry: SftpEntry) {
  if (entry.is_dir) return false;
  return parseVersionBackupName(entry.name) !== null;
}

function visibleEntries(entries: SftpEntry[]) {
  return entries.filter((entry) => !isVersionBackupEntry(entry));
}

interface TextMatchRange {
  from: number;
  to: number;
}

function collectTextMatches(content: string, keyword: string): TextMatchRange[] {
  const needle = keyword.trim();
  if (!needle) return [];

  const matches: TextMatchRange[] = [];
  const text = content.toLowerCase();
  const search = needle.toLowerCase();
  let fromIndex = 0;

  while (fromIndex <= text.length - search.length) {
    const index = text.indexOf(search, fromIndex);
    if (index < 0) break;
    matches.push({ from: index, to: index + search.length });
    fromIndex = index + Math.max(1, search.length);
  }

  return matches;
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
    diffRoot.render(<DiffViewerWindow diff={nextDiff} />);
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

interface RemoteEditorWindowProps {
  backupPath: string;
  canUse: boolean;
  content: string;
  diff: RemoteFileDiffResult | null;
  directoryPath: string;
  directoryInputPath: string;
  dirty: boolean;
  entries: SftpEntry[];
  filePath: string;
  loading: boolean;
  message: string;
  modifiedAt: string;
  openedPath: string;
  servicePath?: string;
  serviceUseSudo: boolean;
  site?: string;
  theme: "light" | "dark";
  transfer: TransferState | null;
  vm?: string;
  canToggleServiceUseSudo: boolean;
  downloadingPath: string | null;
  leftPath: string;
  rightPath: string;
  onBrowse: (path?: string) => void;
  onChangeContent: () => void;
  onCompare: (leftPath?: string, rightPath?: string) => void;
  onCompareBrowser: (content: string, leftPath?: string) => void;
  onDownload: (entry: SftpEntry) => void;
  onDelete: (entry: SftpEntry) => void;
  onOpenFile: (path?: string, size?: number) => void;
  onOpenDiff: () => void;
  onRename: (entry: SftpEntry) => void;
  onSave: (content: string) => void;
  onSetFilePath: (path: string) => void;
  onSetLeftPath: (path: string) => void;
  onSetMessage: (message: string) => void;
  onSetRightPath: (path: string) => void;
  onSetServiceUseSudo: (value: boolean) => void;
  onShowInfo: (entry: SftpEntry) => void;
  onUseCommonName: (name: string, basePath?: string) => void;
  onUseServicePath: () => void;
  onUpload: (file: File) => void;
  onCancelDownload: () => void;
}

type EditorLanguage = "json" | "python" | "shell" | "yaml" | "java" | "javascript" | "html" | "css" | "plain";
function detectEditorLanguage(path: string, content: string): EditorLanguage {
  const normalizedPath = (path || "").toLowerCase();
  if (normalizedPath.endsWith(".json") || normalizedPath.endsWith(".jsonc")) return "json";
  if (normalizedPath.endsWith(".yaml") || normalizedPath.endsWith(".yml")) return "yaml";
  if (normalizedPath.endsWith(".py")) return "python";
  if (normalizedPath.endsWith(".java")) return "java";
  if (normalizedPath.endsWith(".js") || normalizedPath.endsWith(".mjs") || normalizedPath.endsWith(".cjs")) return "javascript";
  if (normalizedPath.endsWith(".html") || normalizedPath.endsWith(".htm")) return "html";
  if (normalizedPath.endsWith(".css")) return "css";
  if (normalizedPath.endsWith(".txt")) return "plain";
  if (
    normalizedPath.endsWith(".sh") ||
    normalizedPath.endsWith(".bash") ||
    normalizedPath.endsWith(".zsh") ||
    normalizedPath.endsWith(".ksh")
  ) {
    return "shell";
  }

  const firstLine = (content.split(/\r?\n/, 1)[0] || "").toLowerCase();
  if (firstLine.startsWith("#!")) {
    if (/(^|\s|\/)python(3)?(\s|$)/.test(firstLine)) return "python";
    if (/(^|\s|\/)(ba|z|k)?sh(\s|$)/.test(firstLine)) return "shell";
  }

  return "plain";
}

function languageExtensions(language: EditorLanguage): Extension[] {
  switch (language) {
    case "json":
      return [json()];
    case "yaml":
      return [yaml()];
    case "python":
      return [python()];
    case "java":
      return [java()];
    case "javascript":
      return [javascript()];
    case "html":
      return [html()];
    case "css":
      return [css()];
    case "shell":
      return [StreamLanguage.define(shell)];
    default:
      return [];
  }
}

function isTreePath(path: string, parentPath: string) {
  const normalizedParent = (parentPath.trim() || ".").replace(/\/+$/, "") || "/";
  if (normalizedParent === ".") {
    return path.trim() !== "" && path !== "/";
  }
  if (normalizedParent === "/") {
    return path === "/" || path.startsWith("/");
  }
  return path === normalizedParent || path.startsWith(`${normalizedParent}/`);
}

function RemoteEditorWindow({
  backupPath,
  canUse,
  content,
  diff,
  directoryPath,
  directoryInputPath,
  dirty,
  entries,
  filePath,
  loading,
  message,
  modifiedAt,
  openedPath,
  servicePath,
  serviceUseSudo,
  site,
  theme,
  transfer,
  vm,
  canToggleServiceUseSudo,
  downloadingPath,
  leftPath,
  rightPath,
  onBrowse,
  onChangeContent,
  onCompare,
  onCompareBrowser,
  onDownload,
  onDelete,
  onOpenFile,
  onOpenDiff,
  onRename,
  onSave,
  onSetFilePath,
  onSetLeftPath,
  onSetMessage,
  onSetRightPath,
  onSetServiceUseSudo,
  onShowInfo,
  onUseCommonName,
  onUseServicePath,
  onUpload,
  onCancelDownload,
}: RemoteEditorWindowProps) {
  const busy = loading || Boolean(transfer);
  const canCancelDownload = Boolean(downloadingPath);
  const [draftContent, setDraftContent] = useState(content);
  const [sort, setSort] = useState<FileSort>({ key: "name", direction: "asc" });
  const [nameColumnWidth, setNameColumnWidth] = useState(220);
  const [filePaneWidth, setFilePaneWidth] = useState(DEFAULT_FILE_PANE_WIDTH);
  const [draftDirectoryPath, setDraftDirectoryPath] = useState(directoryInputPath || directoryPath || ".");
  const [treeRootPath, setTreeRootPath] = useState(directoryPath || ".");
  const [treeEntriesByPath, setTreeEntriesByPath] = useState<Record<string, SftpEntry[]>>({});
  const [expandedTreePaths, setExpandedTreePaths] = useState<Record<string, boolean>>({});
  const [loadingTreePaths, setLoadingTreePaths] = useState<Record<string, boolean>>({});
  const [selectedVersionPath, setSelectedVersionPath] = useState("");
  const [selectedEntryPath, setSelectedEntryPath] = useState(openedPath || filePath || "");
  const [searchPanelVisible, setSearchPanelVisible] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchMatchIndex, setActiveSearchMatchIndex] = useState(0);
  const [searchPanelPosition, setSearchPanelPosition] = useState({ x: 12, y: 12 });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; entry: SftpEntry; focusFirst: boolean } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const editorViewRef = useRef<EditorView | null>(null);
  const editorContentWrapRef = useRef<HTMLDivElement | null>(null);
  const editorGridRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuTriggerRef = useRef<HTMLElement | null>(null);
  const treeRootPathRef = useRef(treeRootPath);
  const editorLanguage = useMemo(() => detectEditorLanguage(openedPath || filePath, draftContent), [openedPath, filePath, draftContent]);
  const editorExtensions = useMemo(() => languageExtensions(editorLanguage), [editorLanguage]);
  const editorTheme = theme === "dark" ? oneDark : undefined;
  const parentPath = parentRemotePath(directoryPath);
  const visibleRootEntries = useMemo(() => visibleEntries(treeEntriesByPath[treeRootPath] ?? []), [treeEntriesByPath, treeRootPath]);
  const sortedRootEntries = useMemo(() => sortEntries(visibleRootEntries, sort), [visibleRootEntries, sort]);
  const versionTargetPath = (openedPath || filePath).trim();
  const versionTargetName = versionTargetPath.split("/").filter(Boolean).pop() || "";
  const versionTargetDirectory = versionTargetPath ? (parentRemotePath(versionTargetPath) ?? ".") : "";
  const versionEntries = useMemo(() => {
    if (!versionTargetDirectory || !versionTargetName) return [];
    return (treeEntriesByPath[versionTargetDirectory] ?? [])
      .filter((entry) => {
        if (entry.is_dir) return false;
        const parsed = parseVersionBackupName(entry.name);
        return parsed?.baseName === versionTargetName;
      })
      .sort((left, right) => {
        const modifiedCompare = (right.modified_at ?? 0) - (left.modified_at ?? 0);
        if (modifiedCompare !== 0) return modifiedCompare;
        return right.name.localeCompare(left.name, undefined, { numeric: true, sensitivity: "base" });
      });
  }, [treeEntriesByPath, versionTargetDirectory, versionTargetName]);
  const searchMatches = useMemo(() => collectTextMatches(draftContent, searchQuery), [draftContent, searchQuery]);
  const searchHighlightExtension = useMemo<Extension>(() => {
    const decorations = searchMatches.map((match, index) =>
      Decoration.mark({
        class: index === activeSearchMatchIndex ? "cm-search-match cm-search-match-active" : "cm-search-match",
      }).range(match.from, match.to),
    );
    return EditorView.decorations.of(Decoration.set(decorations));
  }, [activeSearchMatchIndex, searchMatches]);
  const editorExtensionsWithSearch = useMemo(
    () => [...editorExtensions, searchHighlightExtension],
    [editorExtensions, searchHighlightExtension],
  );
  const fileListStyle = { "--file-name-column": `${nameColumnWidth}px` } as CSSProperties;
  const editorGridStyle = { "--file-pane-width": `${filePaneWidth}px` } as CSSProperties;

  useEffect(() => {
    setDraftContent(content);
  }, [content, openedPath]);

  useEffect(() => {
    setDraftDirectoryPath(directoryInputPath || directoryPath || ".");
  }, [directoryInputPath, directoryPath]);

  useEffect(() => {
    const rootPath = directoryPath || ".";
    treeRootPathRef.current = rootPath;
    setTreeRootPath(rootPath);
    setTreeEntriesByPath({ [rootPath]: entries });
    setExpandedTreePaths({ [rootPath]: true });
    setLoadingTreePaths({});
  }, [directoryPath, entries]);

  useEffect(() => {
    if (!openedPath && !filePath) {
      setSelectedEntryPath("");
      return;
    }
    setSelectedEntryPath(openedPath || filePath);
  }, [openedPath, filePath]);

  useEffect(() => {
    if (versionEntries.length === 0) {
      setSelectedVersionPath("");
      return;
    }
    if (!versionEntries.some((entry) => entry.path === selectedVersionPath)) {
      setSelectedVersionPath(versionEntries[0].path);
    }
  }, [versionEntries, selectedVersionPath]);

  useEffect(() => {
    if (!searchPanelVisible) return;
    if (!searchQuery.trim() || searchMatches.length === 0) {
      setActiveSearchMatchIndex(0);
      return;
    }
    const nextIndex = Math.min(activeSearchMatchIndex, searchMatches.length - 1);
    if (nextIndex !== activeSearchMatchIndex) {
      setActiveSearchMatchIndex(nextIndex);
    }
    const match = searchMatches[nextIndex];
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({
      effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    });
  }, [searchPanelVisible, searchQuery, searchMatches, activeSearchMatchIndex]);

  useEffect(() => {
    if (!contextMenu) return;
    const doc = rootRef.current?.ownerDocument ?? document;
    const ownerWindow = doc.defaultView ?? window;
    const menu = contextMenuRef.current;
    if (menu) {
      const margin = 8;
      const rect = menu.getBoundingClientRect();
      const x = Math.max(margin, Math.min(contextMenu.x, ownerWindow.innerWidth - rect.width - margin));
      const y = Math.max(margin, Math.min(contextMenu.y, ownerWindow.innerHeight - rect.height - margin));
      if (x !== contextMenu.x || y !== contextMenu.y) {
        setContextMenu((current) => (current ? { ...current, x, y } : current));
        return;
      }
      const firstItem = menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
      (contextMenu.focusFirst ? firstItem : menu)?.focus();
    }
    function close() {
      setContextMenu(null);
    }
    function closeOnOutsideScroll(event: Event) {
      if (event.target instanceof Node && menu?.contains(event.target)) return;
      close();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
      contextMenuTriggerRef.current?.focus();
    }
    doc.addEventListener("mousedown", close);
    doc.addEventListener("scroll", closeOnOutsideScroll, true);
    ownerWindow.addEventListener("resize", close);
    doc.addEventListener("keydown", onKeyDown);
    return () => {
      doc.removeEventListener("mousedown", close);
      doc.removeEventListener("scroll", closeOnOutsideScroll, true);
      ownerWindow.removeEventListener("resize", close);
      doc.removeEventListener("keydown", onKeyDown);
    };
  }, [contextMenu]);

  function openContextMenu(event: ReactMouseEvent, entry: SftpEntry) {
    event.preventDefault();
    event.stopPropagation();
    setSelectedEntryPath(entry.path);
    if (!entry.is_dir) onSetFilePath(entry.path);
    const trigger = event.currentTarget as HTMLElement;
    const doc = trigger.ownerDocument;
    const activeElement = doc.activeElement;
    contextMenuTriggerRef.current =
      activeElement instanceof HTMLElement && trigger.contains(activeElement) ? activeElement : trigger;
    const openedFromKeyboard = event.clientX === 0 && event.clientY === 0;
    const triggerRect = trigger.getBoundingClientRect();
    setContextMenu({
      x: openedFromKeyboard ? triggerRect.left + 12 : event.clientX,
      y: openedFromKeyboard ? triggerRect.bottom : event.clientY,
      entry,
      focusFirst: openedFromKeyboard,
    });
  }

  async function createEntry(parentDir: string, kind: "file" | "directory") {
    if (!canUse || !site || !vm || busy) return;
    const ownerWindow = rootRef.current?.ownerDocument.defaultView ?? window;
    const name = (
      await showPrompt(kind === "directory" ? "New folder name" : "New file name", "", { targetWindow: ownerWindow })
    )?.trim();
    if (!name) return;
    const target = parentDir.trim() || ".";
    try {
      const result = await createSftpEntry(site, vm, target, name, kind);
      const children = await listSftp(site, vm, target);
      setTreeEntriesByPath((current) => ({ ...current, [target]: children }));
      setExpandedTreePaths((current) => ({ ...current, [target]: true }));
      onSetMessage(`Created ${result.remote_path}`);
    } catch (error) {
      onSetMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function runContextAction(action: () => void) {
    setContextMenu(null);
    action();
  }

  function handleContextMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menu = contextMenuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
    const currentIndex = items.indexOf(menu.ownerDocument.activeElement as HTMLButtonElement);
    let nextIndex: number | undefined;

    if (event.key === "ArrowDown") nextIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
    if (event.key === "ArrowUp") nextIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = items.length - 1;
    if (event.key === "Tab") {
      setContextMenu(null);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setContextMenu(null);
      contextMenuTriggerRef.current?.focus();
      return;
    }
    if (nextIndex === undefined || !items[nextIndex]) return;
    event.preventDefault();
    items[nextIndex].focus();
  }

  function sortLabel(key: FileSortKey, label: string) {
    if (sort.key !== key) return label;
    return `${label} ${sort.direction}`;
  }

  function startNameColumnResize(event: ReactPointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = nameColumnWidth;
    const ownerWindow = event.currentTarget.ownerDocument.defaultView ?? window;

    function onPointerMove(moveEvent: PointerEvent) {
      const nextWidth = Math.min(MAX_FILE_NAME_COLUMN_WIDTH, Math.max(MIN_FILE_NAME_COLUMN_WIDTH, startWidth + moveEvent.clientX - startX));
      setNameColumnWidth(nextWidth);
    }

    function onPointerUp() {
      ownerWindow.removeEventListener("pointermove", onPointerMove);
      ownerWindow.removeEventListener("pointerup", onPointerUp);
    }

    ownerWindow.addEventListener("pointermove", onPointerMove);
    ownerWindow.addEventListener("pointerup", onPointerUp, { once: true });
  }

  function maxFilePaneWidth() {
    const availableWidth = editorGridRef.current?.clientWidth;
    if (!availableWidth) return MAX_FILE_PANE_WIDTH;
    return Math.max(
      MIN_FILE_PANE_WIDTH,
      Math.min(MAX_FILE_PANE_WIDTH, availableWidth - MIN_EDITOR_PANE_WIDTH - FILE_PANE_RESIZE_HANDLE_WIDTH),
    );
  }

  function clampFilePaneWidth(width: number) {
    return Math.min(maxFilePaneWidth(), Math.max(MIN_FILE_PANE_WIDTH, width));
  }

  function startFilePaneResize(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    const startX = event.clientX;
    const startWidth = filePaneWidth;
    const ownerDocument = event.currentTarget.ownerDocument;
    const ownerWindow = ownerDocument.defaultView ?? window;
    ownerDocument.body.classList.add("file-pane-resizing");

    function finishResize() {
      ownerDocument.body.classList.remove("file-pane-resizing");
      ownerWindow.removeEventListener("pointermove", onPointerMove);
      ownerWindow.removeEventListener("pointerup", finishResize);
      ownerWindow.removeEventListener("pointercancel", finishResize);
    }

    function onPointerMove(moveEvent: PointerEvent) {
      setFilePaneWidth(clampFilePaneWidth(startWidth + moveEvent.clientX - startX));
    }

    ownerWindow.addEventListener("pointermove", onPointerMove);
    ownerWindow.addEventListener("pointerup", finishResize, { once: true });
    ownerWindow.addEventListener("pointercancel", finishResize, { once: true });
  }

  async function loadTreeDirectory(entry: SftpEntry) {
    if (!entry.is_dir || !canUse || !site || !vm || loadingTreePaths[entry.path]) return;

    setExpandedTreePaths((current) => ({ ...current, [entry.path]: true }));
    if (Object.prototype.hasOwnProperty.call(treeEntriesByPath, entry.path)) return;

    setLoadingTreePaths((current) => ({ ...current, [entry.path]: true }));
    try {
      const childEntries = await listSftp(site, vm, entry.path);
      setTreeEntriesByPath((current) => {
        const rootPath = treeRootPathRef.current;
        const nextEntries = Object.fromEntries(Object.entries(current).filter(([path]) => isTreePath(path, rootPath)));
        nextEntries[entry.path] = childEntries;
        return nextEntries;
      });
    } catch (error) {
      onSetMessage(error instanceof Error ? error.message : String(error));
      setExpandedTreePaths((current) => ({ ...current, [entry.path]: false }));
    } finally {
      setLoadingTreePaths((current) => {
        const { [entry.path]: _done, ...next } = current;
        return next;
      });
    }
  }

  function toggleTreeDirectory(entry: SftpEntry) {
    if (!entry.is_dir || busy) return;
    if (expandedTreePaths[entry.path]) {
      setExpandedTreePaths((current) => ({ ...current, [entry.path]: false }));
      return;
    }
    void loadTreeDirectory(entry);
  }

  function revealSearchMatch(index: number) {
    if (searchMatches.length === 0) return;
    const normalizedIndex = ((index % searchMatches.length) + searchMatches.length) % searchMatches.length;
    setActiveSearchMatchIndex(normalizedIndex);
    const match = searchMatches[normalizedIndex];
    const view = editorViewRef.current;
    if (!view) return;
    view.dispatch({
      effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    });
  }

  function jumpSearchMatch(step: 1 | -1) {
    if (searchMatches.length === 0) return;
    revealSearchMatch(activeSearchMatchIndex + step);
  }

  function openSearchPanel() {
    setSearchPanelVisible(true);
    const ownerWindow = editorContentWrapRef.current?.ownerDocument.defaultView ?? window;
    const panelWidth = Math.min(360, ownerWindow.innerWidth - 24);
    setSearchPanelPosition({ x: Math.max(12, ownerWindow.innerWidth - panelWidth - 12), y: 12 });
    const view = editorViewRef.current;
    if (view && !searchQuery.trim()) {
      const { from, to } = view.state.selection.main;
      if (from !== to) {
        const selectedText = view.state.sliceDoc(from, to).trim();
        if (selectedText && !selectedText.includes("\n")) {
          setSearchQuery(selectedText);
        }
      }
    }
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
  }

  function closeSearchPanel() {
    setSearchPanelVisible(false);
    editorViewRef.current?.focus();
  }

  function startSearchPanelDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = searchPanelPosition.x;
    const startTop = searchPanelPosition.y;
    const ownerWindow = event.currentTarget.ownerDocument.defaultView ?? window;

    function onPointerMove(moveEvent: PointerEvent) {
      const viewportWidth = ownerWindow.innerWidth;
      const viewportHeight = ownerWindow.innerHeight;
      const panelWidth = Math.min(360, viewportWidth - 24);
      const maxLeft = Math.max(12, viewportWidth - panelWidth - 12);
      const maxTop = Math.max(12, viewportHeight - 46);
      const nextLeft = Math.min(maxLeft, Math.max(12, startLeft + moveEvent.clientX - startX));
      const nextTop = Math.min(maxTop, Math.max(12, startTop + moveEvent.clientY - startY));
      setSearchPanelPosition({ x: nextLeft, y: nextTop });
    }

    function onPointerUp() {
      ownerWindow.removeEventListener("pointermove", onPointerMove);
      ownerWindow.removeEventListener("pointerup", onPointerUp);
    }

    ownerWindow.addEventListener("pointermove", onPointerMove);
    ownerWindow.addEventListener("pointerup", onPointerUp, { once: true });
  }

  return (
    <main className="remote-editor" ref={rootRef}>
      <header className="remote-header">
        <div>
          <h1>Remote File Editor</h1>
          <p className="muted">{canUse ? `${site} / ${vm}${servicePath ? ` / base: ${servicePath}` : ""}` : "Select or create a VM first."}</p>
        </div>
        <Pill announce tone={dirty ? "warning" : openedPath ? "info" : "success"}>
          {dirty ? "Modified" : openedPath ? "Opened" : "Ready"}
        </Pill>
      </header>
      <div className="button-row">
        <span className="field-prefix">Create in {directoryPath || "."}:</span>
        <button disabled={!canUse || busy} onClick={() => void createEntry(directoryPath || ".", "file")}>
          New File
        </button>
        <button disabled={!canUse || busy} onClick={() => void createEntry(directoryPath || ".", "directory")}>
          New Folder
        </button>
      </div>
      <div className="button-row">
        <span className="field-prefix">Defaults:</span>
        <button disabled={!draftDirectoryPath || busy} onClick={() => onUseCommonName("appsettings.json", draftDirectoryPath)}>
          appsettings.json
        </button>
        <button disabled={!draftDirectoryPath || busy} onClick={() => onUseCommonName("restart.sh", draftDirectoryPath)}>
          restart.sh
        </button>
        <button disabled={!draftDirectoryPath || busy} onClick={() => onUseCommonName("docker-compose.yml", draftDirectoryPath)}>
          docker-compose.yml
        </button>
      </div>
      <div className="toolbar-row">
        <span className="field-prefix">Upload file:</span>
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
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={serviceUseSudo}
            disabled={!canToggleServiceUseSudo || busy}
            onChange={(event) => onSetServiceUseSudo(event.target.checked)}
          />
          Use sudo
        </label>
        <span className="field-prefix">Path:</span>
        <input
          className="remote-directory-input"
          value={draftDirectoryPath}
          onChange={(event) => setDraftDirectoryPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") onBrowse(event.currentTarget.value);
          }}
          placeholder="/remote/directory"
        />
        <button className="primary" disabled={!canUse || busy} onClick={() => onBrowse(draftDirectoryPath)}>
          {loading ? "Working" : "Browse"}
        </button>
        <button disabled={!servicePath || busy} onClick={onUseServicePath}>
          Service Path
        </button>
      </div>
      {message ? <p className="message">{message}</p> : null}
      {transfer ? <TransferProgress transfer={transfer} /> : null}
      {canCancelDownload ? (
        <div className="toolbar-row">
          <button type="button" onClick={onCancelDownload}>
            Cancel Download
          </button>
        </div>
      ) : null}
      <div className="editor-grid" ref={editorGridRef} style={editorGridStyle}>
        <section className="file-pane">
          <div className="file-list-shell" style={fileListStyle}>
            <div className="file-list-header compact">
              <span className="file-header-cell">
                <button className="file-sort-button" type="button" onClick={() => setSort((current) => nextSort(current, "name"))}>
                  {sortLabel("name", "Name")}
                </button>
                <button
                  aria-label="Resize name column"
                  className="file-resize-handle"
                  type="button"
                  onPointerDown={startNameColumnResize}
                  title="Resize name column"
                />
              </span>
            </div>
            <div className="file-list tree-file-list">
              {parentPath ? (
                <div className="file-row tree-file-row parent-row">
                  <button className="file-main" disabled={busy} onClick={() => onBrowse(parentPath)} title={parentPath}>
                    <span className="file-name-text">..</span>
                  </button>
                  <span className="file-hover-meta">parent</span>
                </div>
              ) : null}
              {sortedRootEntries.length === 0 ? <div className="empty-state">{loading ? "Loading..." : "No files loaded."}</div> : null}
              <FileTreeRows
                busy={busy}
                entries={sortedRootEntries}
                expandedTreePaths={expandedTreePaths}
                filePath={filePath}
                level={0}
                loadingTreePaths={loadingTreePaths}
                openedPath={openedPath}
                selectedEntryPath={selectedEntryPath}
                treeEntriesByPath={treeEntriesByPath}
                onOpenFile={onOpenFile}
                onOpenContextMenu={openContextMenu}
                onToggleDirectory={toggleTreeDirectory}
                sort={sort}
              />
            </div>
          </div>
        </section>
        <button
          aria-label="Resize file browser pane"
          aria-orientation="vertical"
          aria-valuemax={MAX_FILE_PANE_WIDTH}
          aria-valuemin={MIN_FILE_PANE_WIDTH}
          aria-valuenow={Math.round(filePaneWidth)}
          className="file-pane-resize-handle"
          onDoubleClick={() => setFilePaneWidth(DEFAULT_FILE_PANE_WIDTH)}
          onKeyDown={(event) => {
            let nextWidth = filePaneWidth;
            if (event.key === "ArrowLeft") nextWidth -= 24;
            else if (event.key === "ArrowRight") nextWidth += 24;
            else if (event.key === "Home") nextWidth = MIN_FILE_PANE_WIDTH;
            else if (event.key === "End") nextWidth = maxFilePaneWidth();
            else return;
            event.preventDefault();
            setFilePaneWidth(clampFilePaneWidth(nextWidth));
          }}
          onPointerDown={startFilePaneResize}
          role="separator"
          title="Drag to resize the file browser; double-click to reset"
          type="button"
        />
        <section className="edit-pane">
          <div className="path-row">
            <span className="field-prefix">File:</span>
            <input value={filePath} onChange={(event) => onSetFilePath(event.target.value)} placeholder="/remote/path/config.json" />
            <button disabled={!canUse || busy || !filePath.trim()} onClick={() => onOpenFile(filePath)}>
              Open File
            </button>
            <button disabled={!canUse || busy || !(openedPath || filePath.trim())} onClick={() => onSave(draftContent)}>
              Save With Backup
            </button>
          </div>
          {openedPath ? (
            <p className="muted">
              Opened: {openedPath}
              {modifiedAt ? ` / modified: ${modifiedAt}` : ""}
            </p>
          ) : null}
          {backupPath ? <p className="muted">Last backup: {backupPath}</p> : null}
          <div
            className="remote-editor-content-wrap"
            style={{ minHeight: EDITOR_MIN_HEIGHT }}
            ref={editorContentWrapRef}
            onKeyDownCapture={(event) => {
              const key = event.key.toLowerCase();
              if ((event.metaKey || event.ctrlKey) && key === "f") {
                event.preventDefault();
                event.stopPropagation();
                openSearchPanel();
                return;
              }
              if (event.key === "F3") {
                event.preventDefault();
                event.stopPropagation();
                if (!searchPanelVisible) {
                  openSearchPanel();
                  return;
                }
                jumpSearchMatch(event.shiftKey ? -1 : 1);
              }
            }}
          >
            {searchPanelVisible ? (
              <div className="floating-find-panel" style={{ left: searchPanelPosition.x, top: searchPanelPosition.y }}>
                <div className="floating-find-header" onPointerDown={startSearchPanelDrag}>
                  <span>Find</span>
                  <button
                    type="button"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={closeSearchPanel}
                    title="Close search"
                  >
                    ×
                  </button>
                </div>
                <div
                  className="floating-find-body"
                  onKeyDown={(event) => {
                    event.stopPropagation();
                  }}
                >
                  <input
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        jumpSearchMatch(event.shiftKey ? -1 : 1);
                        return;
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        closeSearchPanel();
                      }
                    }}
                    placeholder="Search in file..."
                  />
                  <span className="floating-find-count">
                    {searchQuery.trim() ? (searchMatches.length ? `${Math.min(activeSearchMatchIndex + 1, searchMatches.length)}/${searchMatches.length}` : "0/0") : "-"}
                  </span>
                  <span className="floating-find-actions">
                    <button type="button" disabled={searchMatches.length === 0} onClick={() => jumpSearchMatch(-1)} title="Previous match">
                      ↑
                    </button>
                    <button type="button" disabled={searchMatches.length === 0} onClick={() => jumpSearchMatch(1)} title="Next match">
                      ↓
                    </button>
                  </span>
                </div>
              </div>
            ) : null}
            <CodeMirror
              className="remote-file-code-editor"
              key={openedPath || filePath || "empty"}
              value={draftContent}
              height="100%"
              theme={editorTheme}
              extensions={editorExtensionsWithSearch}
              onCreateEditor={(view) => {
                editorViewRef.current = view;
              }}
              basicSetup={{
                lineNumbers: true,
                highlightActiveLine: false,
                foldGutter: false,
                dropCursor: false,
              }}
              onChange={(value) => {
                setDraftContent(value);
                if (!dirty) {
                  onChangeContent();
                }
              }}
              placeholder="Click a remote UTF-8 text file to edit it here."
            />
          </div>
          <div className="remote-diff-box">
            <div className="subsection-title">Remote File Diff</div>
            <div className="diff-input-grid">
              <label>
                Left
                <input value={leftPath} onChange={(event) => onSetLeftPath(event.target.value)} placeholder="/remote/file.old" />
              </label>
              <label>
                Right
                <input value={rightPath} onChange={(event) => onSetRightPath(event.target.value)} placeholder="/remote/file.new" />
              </label>
              <button disabled={!canUse || busy} onClick={() => onCompare(leftPath, rightPath)}>
                Compare
              </button>
              <button disabled={!canUse || busy || !(leftPath || backupPath || openedPath || filePath)} onClick={() => onCompareBrowser(draftContent, leftPath || backupPath || openedPath || filePath)}>
                Compare Browser
              </button>
            </div>
            {versionTargetPath ? (
              <div className="toolbar-row">
                <span className="field-prefix">Versions:</span>
                <select
                  value={selectedVersionPath}
                  disabled={!versionEntries.length || busy}
                  onChange={(event) => setSelectedVersionPath(event.target.value)}
                >
                  {versionEntries.length ? (
                    versionEntries.map((entry) => {
                      const parsed = parseVersionBackupName(entry.name);
                      const versionLabel = parsed ? parsed.versionTag.replace("_", " ") : entry.name;
                      return (
                        <option key={entry.path} value={entry.path}>
                          {versionLabel}
                          {entry.modified_at ? ` (${formatTimestamp(entry.modified_at)})` : ""}
                        </option>
                      );
                    })
                  ) : (
                    <option value="">No versions found</option>
                  )}
                </select>
                <button disabled={!canUse || busy || !selectedVersionPath} onClick={() => onCompare(selectedVersionPath, versionTargetPath)}>
                  Compare Version
                </button>
                <span className="muted">Latest: {versionTargetPath}</span>
              </div>
            ) : null}
            {diff ? (
              <div className="toolbar-row">
                <p className="muted">
                  Last diff: {diff.left_path} {"<->"} {diff.right_path}
                </p>
                <button disabled={busy} onClick={onOpenDiff}>
                  Open Diff Window
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </div>
      {contextMenu ? (
        <div
          aria-label={`${contextMenu.entry.name} actions`}
          className="tree-context-menu"
          onKeyDown={handleContextMenuKeyDown}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
          ref={contextMenuRef}
          role="menu"
          tabIndex={-1}
        >
          {contextMenu.entry.is_dir ? (
            <>
              <button
                disabled={busy || Boolean(loadingTreePaths[contextMenu.entry.path])}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => toggleTreeDirectory(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">
                  {expandedTreePaths[contextMenu.entry.path] ? "Collapse" : "Expand"}
                </span>
              </button>
              <button
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => void createEntry(contextMenu.entry.path, "file"))}
              >
                <span className="tree-context-menu-label">New File Here</span>
              </button>
              <button
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => void createEntry(contextMenu.entry.path, "directory"))}
              >
                <span className="tree-context-menu-label">New Folder Here</span>
              </button>
              <div className="tree-context-sep" role="separator" />
              <button
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onRename(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">Rename</span>
              </button>
              <button role="menuitem" type="button" onClick={() => runContextAction(() => onShowInfo(contextMenu.entry))}>
                <span className="tree-context-menu-label">Info</span>
              </button>
              <button
                className="danger"
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onDelete(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">Delete</span>
              </button>
            </>
          ) : (
            <>
              <button
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onOpenFile(contextMenu.entry.path, contextMenu.entry.size))}
              >
                <span className="tree-context-menu-label">Open</span>
              </button>
              <button
                disabled={busy || downloadingPath === contextMenu.entry.path}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onDownload(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">
                  {downloadingPath === contextMenu.entry.path ? "Downloading…" : "Download"}
                </span>
              </button>
              <button
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onRename(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">Rename</span>
              </button>
              <button role="menuitem" type="button" onClick={() => runContextAction(() => onShowInfo(contextMenu.entry))}>
                <span className="tree-context-menu-label">Info</span>
              </button>
              <div className="tree-context-sep" role="separator" />
              <button
                className="danger"
                disabled={busy}
                role="menuitem"
                type="button"
                onClick={() => runContextAction(() => onDelete(contextMenu.entry))}
              >
                <span className="tree-context-menu-label">Delete</span>
              </button>
            </>
          )}
        </div>
      ) : null}
    </main>
  );
}

interface FileTreeRowsProps {
  busy: boolean;
  entries: SftpEntry[];
  expandedTreePaths: Record<string, boolean>;
  filePath: string;
  level: number;
  loadingTreePaths: Record<string, boolean>;
  openedPath: string;
  selectedEntryPath: string;
  treeEntriesByPath: Record<string, SftpEntry[]>;
  sort: FileSort;
  onOpenFile: (path?: string, size?: number) => void;
  onOpenContextMenu: (event: ReactMouseEvent, entry: SftpEntry) => void;
  onToggleDirectory: (entry: SftpEntry) => void;
}

function FileTreeRows({
  busy,
  entries,
  expandedTreePaths,
  filePath,
  level,
  loadingTreePaths,
  openedPath,
  selectedEntryPath,
  treeEntriesByPath,
  sort,
  onOpenFile,
  onOpenContextMenu,
  onToggleDirectory,
}: FileTreeRowsProps) {
  return (
    <>
      {entries.map((entry) => {
        const selected = selectedEntryPath === entry.path || (!selectedEntryPath && !entry.is_dir && (openedPath === entry.path || filePath === entry.path));
        const isOpen = Boolean(expandedTreePaths[entry.path]);
        const children = sortEntries(visibleEntries(treeEntriesByPath[entry.path] ?? []), sort);
        const loadingChildren = Boolean(loadingTreePaths[entry.path]);
        const childrenLoaded = Object.prototype.hasOwnProperty.call(treeEntriesByPath, entry.path);
        return (
          <div className="tree-file-node" key={entry.path}>
            <div
              className={selected ? "file-row tree-file-row selected" : "file-row tree-file-row"}
              style={{ "--tree-level": level } as CSSProperties}
              onContextMenu={(event) => onOpenContextMenu(event, entry)}
            >
              <button
                aria-label={entry.is_dir ? (isOpen ? `Collapse ${entry.name}` : `Expand ${entry.name}`) : undefined}
                className={entry.is_dir ? "tree-disclosure" : "tree-disclosure placeholder"}
                disabled={busy || !entry.is_dir}
                onClick={() => onToggleDirectory(entry)}
                title={entry.is_dir ? (isOpen ? "Collapse" : "Expand") : ""}
                type="button"
              >
                {entry.is_dir ? (loadingChildren ? "…" : isOpen ? "▾" : "▸") : ""}
              </button>
              <button
                className="file-main"
                disabled={busy}
                onClick={() => {
                  if (entry.is_dir) {
                    onToggleDirectory(entry);
                    return;
                  }
                  onOpenFile(entry.path, entry.size);
                }}
                title={entry.path}
              >
                <span className="file-name-text">{entry.name}{entry.is_symlink ? "@" : ""}</span>
              </button>
              <span className="file-hover-meta">
                {entry.is_symlink
                  ? `symlink${entry.symlink_target ? ` → ${entry.symlink_target}` : ""}`
                  : entry.is_dir
                    ? "folder"
                    : formatFileSize(entry.size)}
              </span>
            </div>
            {entry.is_dir && isOpen ? (
              loadingChildren ? (
                <div className="tree-empty-row" style={{ "--tree-level": level + 1 } as CSSProperties}>
                  Loading...
                </div>
              ) : children.length ? (
                <FileTreeRows
                  busy={busy}
                  entries={children}
                  expandedTreePaths={expandedTreePaths}
                  filePath={filePath}
                  level={level + 1}
                  loadingTreePaths={loadingTreePaths}
                  openedPath={openedPath}
                  selectedEntryPath={selectedEntryPath}
                  treeEntriesByPath={treeEntriesByPath}
                  onOpenFile={onOpenFile}
                  onOpenContextMenu={onOpenContextMenu}
                  onToggleDirectory={onToggleDirectory}
                  sort={sort}
                />
              ) : childrenLoaded ? (
                <div className="tree-empty-row" style={{ "--tree-level": level + 1 } as CSSProperties}>
                  Empty
                </div>
              ) : null
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function DiffViewerWindow({ diff }: { diff: RemoteFileDiffResult }) {
  const rows = parseUnifiedDiff(diff.diff);

  return (
    <main className="diff-viewer">
      <header className="diff-header">
        <div>
          <h1>Remote File Diff</h1>
          <p className="muted">Left: {diff.left_path}</p>
          <p className="muted">Right: {diff.right_path}</p>
        </div>
      </header>
      {rows.length === 0 ? (
        <div className="empty-state">No differences.</div>
      ) : (
        <section className="diff-grid">
          <div className="diff-labels">
            <div className="diff-label">{diff.left_path}</div>
            <div className="diff-label">{diff.right_path}</div>
          </div>
          {rows.map((row, index) =>
            row.kind === "hunk" ? (
              <div className="diff-hunk" key={`hunk-${index}`}>
                {row.hunk}
              </div>
            ) : (
              <div className="diff-row" key={`line-${index}`}>
                <DiffCellView cell={row.left} side="left" />
                <DiffCellView cell={row.right} side="right" />
              </div>
            ),
          )}
        </section>
      )}
    </main>
  );
}

function DiffCellView({ cell, side }: { cell: DiffCell; side: "left" | "right" }) {
  const className = cell.kind === "changed" ? `changed-${side}` : cell.kind;
  return (
    <div className={`diff-cell ${className}`}>
      <span className="diff-no">{cell.lineNumber ?? ""}</span>
      <span className="diff-text">{cell.text}</span>
    </div>
  );
}

function parseUnifiedDiff(diffText: string): DiffRow[] {
  if (!diffText.trim()) return [];

  const rows: DiffRow[] = [];
  const removed: DiffCell[] = [];
  const added: DiffCell[] = [];
  let leftLine = 0;
  let rightLine = 0;

  function blank(): DiffCell {
    return { kind: "blank", text: "" };
  }

  function flushChanges() {
    const max = Math.max(removed.length, added.length);
    for (let index = 0; index < max; index += 1) {
      const left = removed[index] ?? blank();
      const right = added[index] ?? blank();
      rows.push({
        kind: "line",
        left: right.kind === "added" && left.kind === "removed" ? { ...left, kind: "changed" } : left,
        right: right.kind === "added" && left.kind === "removed" ? { ...right, kind: "changed" } : right,
      });
    }
    removed.length = 0;
    added.length = 0;
  }

  const lines = diffText.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();

  for (const line of lines) {
    if (line.startsWith("--- ") || line.startsWith("+++ ")) continue;
    if (line.startsWith("@@")) {
      flushChanges();
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) {
        leftLine = Number(match[1]);
        rightLine = Number(match[2]);
      }
      rows.push({ kind: "hunk", hunk: line, left: blank(), right: blank() });
      continue;
    }
    if (line.startsWith("\\")) continue;

    const prefix = line[0];
    const text = line.slice(1);
    if (prefix === " ") {
      flushChanges();
      rows.push({
        kind: "line",
        left: { kind: "context", lineNumber: leftLine, text },
        right: { kind: "context", lineNumber: rightLine, text },
      });
      leftLine += 1;
      rightLine += 1;
    } else if (prefix === "-") {
      removed.push({ kind: "removed", lineNumber: leftLine, text });
      leftLine += 1;
    } else if (prefix === "+") {
      added.push({ kind: "added", lineNumber: rightLine, text });
      rightLine += 1;
    }
  }

  flushChanges();
  return rows;
}

function DownloadIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

function RenameIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 10v6" />
      <path d="M12 7h.01" />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
      <path d="M21 12a9 9 0 1 1-9-9" />
    </svg>
  );
}

function TransferProgress({ transfer }: { transfer: TransferState }) {
  const determinate = transfer.percent !== undefined && Number.isFinite(transfer.percent);
  const percent = determinate ? Math.max(0, Math.min(100, transfer.percent ?? 0)) : undefined;
  const loaded = formatBytes(transfer.loaded);
  const total = transfer.total !== undefined ? formatBytes(transfer.total) : undefined;
  const byteProgress = total ? `${loaded} / ${total}` : `${loaded} transferred`;
  const detail = percent === undefined ? byteProgress : `${Math.round(percent)}% · ${byteProgress}`;

  return (
    <div className="transfer-progress" role="status" aria-live="polite">
      <div className="transfer-progress-meta">
        <span className="transfer-progress-label" title={transfer.label}>
          {transfer.label}
        </span>
        <span className="transfer-progress-detail" title={detail}>
          {detail}
        </span>
      </div>
      <progress
        aria-label={transfer.label}
        aria-valuetext={detail}
        className="transfer-progress-bar"
        max={100}
        value={percent}
      >
        {percent === undefined ? byteProgress : `${Math.round(percent)}%`}
      </progress>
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
