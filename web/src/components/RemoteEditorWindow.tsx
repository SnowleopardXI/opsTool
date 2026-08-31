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

import { createSftpEntry, listSftp, type RemoteFileDiffResult, type SftpTransferProgress } from "../api";
import type { SftpEntry } from "../types";
import { showPrompt } from "./Dialog";
import { Pill } from "./Pill";
import {
  collectTextMatches,
  DEFAULT_FILE_PANE_WIDTH,
  EDITOR_MIN_HEIGHT,
  FILE_PANE_RESIZE_HANDLE_WIDTH,
  formatFileSize,
  formatTimestamp,
  MAX_FILE_NAME_COLUMN_WIDTH,
  MAX_FILE_PANE_WIDTH,
  MIN_EDITOR_PANE_WIDTH,
  MIN_FILE_NAME_COLUMN_WIDTH,
  MIN_FILE_PANE_WIDTH,
  nextSort,
  parentRemotePath,
  parseVersionBackupName,
  sortEntries,
  visibleEntries,
  type FileSort,
  type FileSortKey,
} from "./remoteFileUtils";

export interface TransferState extends SftpTransferProgress {
  label: string;
}

export interface RemoteEditorWindowProps {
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

export function RemoteEditorWindow({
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

