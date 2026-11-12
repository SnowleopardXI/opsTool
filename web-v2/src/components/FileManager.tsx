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
import { type CSSProperties, type MouseEvent as ReactMouseEvent, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";

import {
  closeCurrentUserSftpConnections,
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
} from "../shared/api";
import type { SftpEntry } from "../shared/types";
import {
  formatFileSize,
  fileVersions,
  parentRemotePath,
  sortEntries,
  visibleEntries,
} from "../shared/remoteFileUtils";
import { FileVersionsPanel } from "./FileVersionsPanel";
import { registerConnectionReleaser } from "../connectionCleanup";
import { showUiConfirm, showUiPrompt } from "../dialogs";
import { resourceContext } from "../resourceContext";

interface FileManagerProps {
  readOnly?: boolean;
  tag: string;
  site: string;
  vm: string;
  initialPath: string;
  serviceName?: string;
  useSudo: boolean;
  theme: "light" | "dark";
  onDirtyChange: (dirty: boolean) => void;
}

interface ContextMenuState {
  entry?: SftpEntry;
  targetPath: string;
  x: number;
  y: number;
}

function directoryLabel(path: string) {
  if (path === "." || path === "/") return path;
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

function sortedVisibleEntries(entries: SftpEntry[] | undefined) {
  return sortEntries(visibleEntries(entries ?? []), { key: "name", direction: "asc" });
}

export function FileManager({ readOnly = false, tag, site, vm, initialPath, serviceName, useSudo, theme, onDirtyChange }: FileManagerProps) {
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef("");
  const requestSerialRef = useRef(0);
  const resizeStartRef = useRef({ pointerX: 0, width: 250 });
  const [treeRoot, setTreeRoot] = useState(initialPath || ".");
  const [path, setPath] = useState(initialPath || ".");
  const [pathInput, setPathInput] = useState(initialPath || ".");
  const [directoryEntries, setDirectoryEntries] = useState<Record<string, SftpEntry[]>>({});
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [treeWidth, setTreeWidth] = useState(250);
  const [resizingTree, setResizingTree] = useState(false);
  const [busyLabel, setBusyLabel] = useState("");
  const [message, setMessage] = useState("");
  const [openedPath, setOpenedPath] = useState("");
  const [content, setContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [diff, setDiff] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const [versionFile, setVersionFile] = useState<SftpEntry | null>(null);
  const [versionDiff, setVersionDiff] = useState("");

  const busy = Boolean(busyLabel);
  const dirty = Boolean(openedPath && content !== originalContent);
  const fileContext = (remotePath?: string) => resourceContext(
    { tag, site },
    { vm, service: serviceName, path: remotePath },
  );
  const sortedEntriesByDirectory = useMemo(
    () => Object.fromEntries(
      Object.entries(directoryEntries).map(([directory, entries]) => [directory, sortedVisibleEntries(entries)]),
    ),
    [directoryEntries],
  );
  const rootEntries = sortedEntriesByDirectory[treeRoot] ?? [];
  const managerStyle = { "--file-tree-width": `${treeWidth}px` } as CSSProperties;

  useEffect(() => {
    const nextPath = initialPath || ".";
    requestSerialRef.current += 1;
    setTreeRoot(nextPath);
    setPath(nextPath);
    setPathInput(nextPath);
    setDirectoryEntries({});
    setExpandedPaths({});
    setOpenedPath("");
    setContent("");
    setOriginalContent("");
    setDiff("");
    setContextMenu(null);
    setVersionFile(null);
    setVersionDiff("");
    onDirtyChange(false);
    void loadDirectory(nextPath, { activate: true, resetTree: true, force: true });
  }, [initialPath, site, vm, serviceName, useSudo]);

  useEffect(() => {
    let released = false;
    let releasePromise: Promise<void> | null = null;
    const releaseConnection = () => {
      if (released) return Promise.resolve();
      if (releasePromise) return releasePromise;
      releasePromise = closeCurrentUserSftpConnections(true)
        .then(() => {
          released = true;
        })
        .finally(() => {
          releasePromise = null;
        });
      return releasePromise;
    };
    const releaseOnPageHide = () => {
      void releaseConnection().catch((error) => {
        console.warn("Failed to release the SFTP connection while closing the page.", error);
      });
    };
    const restoreAfterPageCache = (event: PageTransitionEvent) => {
      if (event.persisted) released = false;
    };
    const unregister = registerConnectionReleaser(releaseConnection);
    window.addEventListener("pagehide", releaseOnPageHide);
    window.addEventListener("pageshow", restoreAfterPageCache);
    return () => {
      unregister();
      window.removeEventListener("pagehide", releaseOnPageHide);
      window.removeEventListener("pageshow", restoreAfterPageCache);
      // Navigation keeps pooled connections warm until the server idle timeout.
    };
  }, [site, vm]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeMenu = () => setContextMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu();
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, true);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!resizingTree) return;
    const resizeTree = (event: PointerEvent) => {
      const nextWidth = resizeStartRef.current.width + event.clientX - resizeStartRef.current.pointerX;
      setTreeWidth(Math.max(190, Math.min(420, nextWidth)));
    };
    const stopResizing = () => setResizingTree(false);
    window.addEventListener("pointermove", resizeTree);
    window.addEventListener("pointerup", stopResizing, { once: true });
    return () => {
      window.removeEventListener("pointermove", resizeTree);
      window.removeEventListener("pointerup", stopResizing);
    };
  }, [resizingTree]);

  async function fetchDirectory(directory: string, requestSerial = requestSerialRef.current) {
    const nextEntries = await listSftp(site, vm, directory, serviceName);
    if (requestSerial !== requestSerialRef.current) return nextEntries;
    setDirectoryEntries((current) => ({ ...current, [directory]: nextEntries }));
    return nextEntries;
  }

  async function loadDirectory(
    nextPath: string,
    options: { activate?: boolean; resetTree?: boolean; force?: boolean } = {},
  ) {
    if (busy && !options.force) return;
    const requestSerial = ++requestSerialRef.current;
    setBusyLabel("正在读取目录...");
    setMessage("");
    setContextMenu(null);
    try {
      const nextEntries = await listSftp(site, vm, nextPath, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      setDirectoryEntries((current) => options.resetTree ? { [nextPath]: nextEntries } : { ...current, [nextPath]: nextEntries });
      setExpandedPaths((current) => options.resetTree ? { [nextPath]: true } : { ...current, [nextPath]: true });
      if (options.resetTree) setTreeRoot(nextPath);
      if (options.activate !== false) {
        setPath(nextPath);
        setPathInput(nextPath);
      }
    } catch (error) {
      if (requestSerial !== requestSerialRef.current) return;
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  function closeOpenedFileIfInside(entryPath: string) {
    if (openedPath !== entryPath && !openedPath.startsWith(`${entryPath}/`)) return;
    setOpenedPath("");
    setContent("");
    setOriginalContent("");
    setDiff("");
  }

  function clearDirectoryBranch(entryPath: string) {
    setDirectoryEntries((current) => Object.fromEntries(
      Object.entries(current).filter(([directory]) => directory !== entryPath && !directory.startsWith(`${entryPath}/`)),
    ));
    setExpandedPaths((current) => Object.fromEntries(
      Object.entries(current).filter(([directory]) => directory !== entryPath && !directory.startsWith(`${entryPath}/`)),
    ));
  }

  async function openEntry(entry: SftpEntry) {
    if (busy || entry.is_dir) return;
    if (dirty && !(await showUiConfirm("当前文件有未保存修改，确定放弃并打开其他文件吗？", {
      danger: true,
      context: fileContext(openedPath),
    }))) return;
    const requestSerial = ++requestSerialRef.current;
    setBusyLabel(`正在打开 ${entry.name}...`);
    setMessage("");
    setDiff("");
    setContextMenu(null);
    try {
      let result = await openRemoteFile(site, vm, entry.path, false, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      if (result.requires_confirmation) {
        const preview = result.preview_text || result.preview_bytes_hex || "无法生成文本预览";
        if (!(await showUiConfirm(`该文件可能不是普通 UTF-8 文本。\n\n${preview}\n\n仍要按文本打开吗？`, {
          context: fileContext(entry.path),
        }))) return;
        result = await openRemoteFile(site, vm, entry.path, true, serviceName);
        if (requestSerial !== requestSerialRef.current) return;
      }
      setOpenedPath(result.path);
      setContent(result.content);
      setOriginalContent(result.content);
      setMessage(`已打开 ${result.path}`);
    } catch (error) {
      if (requestSerial !== requestSerialRef.current) return;
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function showVersions(entry: SftpEntry) {
    if (busy) return;
    setContextMenu(null);
    setVersionFile(entry);
    setVersionDiff("");
    const serial = requestSerialRef.current;
    setBusyLabel("正在读取历史版本...");
    setMessage("");
    try {
      await fetchDirectory(parentRemotePath(entry.path) || ".", serial);
    } catch (error) {
      if (serial === requestSerialRef.current) setMessage(String(error));
    } finally {
      if (serial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function manageVersion(version: SftpEntry, action: "load" | "diff" | "delete") {
    if (readOnly && action === "delete") return;
    if (busy || !versionFile) return;
    const target = versionFile;
    const serial = requestSerialRef.current;
    setBusyLabel("正在处理历史版本...");
    setMessage("");
    try {
      if (action === "delete") {
        if (!(await showUiConfirm(`确认删除历史版本 ${version.name}？此操作无法撤销。`, {
          danger: true, context: fileContext(version.path),
        })) || serial !== requestSerialRef.current) return;
        await deleteSftp(site, vm, version.path, serviceName);
        if (serial !== requestSerialRef.current) return;
        setVersionDiff("");
        setMessage(`已删除版本 ${version.name}`);
        await fetchDirectory(parentRemotePath(target.path) || ".", serial);
      } else if (action === "diff") {
        const result = openedPath === target.path
          ? await diffRemoteFileWithContent(site, vm, version.path, `${target.path}（当前编辑内容）`, content, serviceName)
          : await diffRemoteFiles(site, vm, version.path, target.path, serviceName);
        if (serial === requestSerialRef.current) setVersionDiff(result.diff || "没有差异");
      } else {
        if (dirty && !(await showUiConfirm("加载版本将放弃当前未保存修改，确定继续吗？", {
          danger: true, context: fileContext(openedPath),
        }))) return;
        if (serial !== requestSerialRef.current) return;
        const current = await openRemoteFile(site, vm, target.path, false, serviceName);
        const historical = await openRemoteFile(site, vm, version.path, false, serviceName);
        if (serial !== requestSerialRef.current) return;
        if (current.requires_confirmation || historical.requires_confirmation) {
          throw new Error("该文件或历史版本不是 UTF-8 文本，无法安全加载到编辑器。");
        }
        setOpenedPath(target.path);
        setOriginalContent(current.content);
        setContent(historical.content);
        setDiff("");
        setVersionFile(null);
        setMessage(`已加载 ${version.name}，点击保存后写回原文件；保存时自动备份当前文件。`);
      }
    } catch (error) {
      if (serial === requestSerialRef.current) setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      if (serial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function toggleDirectory(entry: SftpEntry) {
    if (busy || !entry.is_dir) return;
    setContextMenu(null);
    setPath(entry.path);
    setPathInput(entry.path);
    if (expandedPaths[entry.path]) {
      setExpandedPaths((current) => ({ ...current, [entry.path]: false }));
      return;
    }
    if (directoryEntries[entry.path]) {
      setExpandedPaths((current) => ({ ...current, [entry.path]: true }));
      return;
    }
    await loadDirectory(entry.path);
  }

  async function enterDirectory(entry: SftpEntry) {
    if (busy || !entry.is_dir) return;
    setContextMenu(null);
    if (directoryEntries[entry.path]) {
      setPath(entry.path);
      setPathInput(entry.path);
      setExpandedPaths((current) => ({ ...current, [entry.path]: true }));
      return;
    }
    await loadDirectory(entry.path);
  }

  async function saveFile() {
    if (readOnly) return;
    if (!openedPath || !dirty || busy) return;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(`正在保存 ${directoryLabel(openedPath)}...`);
    setMessage("");
    setContextMenu(null);
    try {
      const result = await saveRemoteFile(site, vm, openedPath, content, useSudo, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      setOriginalContent(content);
      setDiff("");
      setMessage(result.backup_path ? `保存成功，备份：${result.backup_path}` : "保存成功");
      await fetchDirectory(parentRemotePath(openedPath) || path, requestSerial);
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function previewDiff() {
    if (!openedPath || !dirty || busy) return;
    const requestSerial = requestSerialRef.current;
    setBusyLabel("正在生成差异...");
    setMessage("");
    setContextMenu(null);
    try {
      const result = await diffRemoteFileWithContent(site, vm, openedPath, "当前编辑内容", content, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      setDiff(result.diff || "没有差异");
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function createEntry(kind: "file" | "directory", targetPath = path) {
    if (readOnly) return;
    if (busy) return;
    setContextMenu(null);
    const name = await showUiPrompt(kind === "directory" ? "新目录名称" : "新文件名称", "", {
      context: fileContext(targetPath),
    });
    if (!name?.trim()) return;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(kind === "directory" ? "正在创建目录..." : "正在创建文件...");
    setMessage("");
    setContextMenu(null);
    try {
      await createSftpEntry(site, vm, targetPath, name.trim(), kind, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      await fetchDirectory(targetPath, requestSerial);
      if (requestSerial !== requestSerialRef.current) return;
      setExpandedPaths((current) => ({ ...current, [targetPath]: true }));
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function renameEntry(entry: SftpEntry) {
    if (readOnly) return;
    if (busy) return;
    setContextMenu(null);
    const name = await showUiPrompt("新名称", entry.name, { context: fileContext(entry.path) });
    if (!name?.trim() || name.trim() === entry.name) return;
    if (
      dirty &&
      (openedPath === entry.path || openedPath.startsWith(`${entry.path}/`)) &&
      !(await showUiConfirm("该路径包含当前未保存的文件，重命名会放弃这些修改。确定继续吗？", {
        danger: true,
        context: fileContext(entry.path),
      }))
    ) {
      return;
    }
    const parent = parentRemotePath(entry.path) || path;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(`正在重命名 ${entry.name}...`);
    setMessage("");
    setContextMenu(null);
    try {
      await renameSftp(site, vm, entry.path, name.trim(), serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      closeOpenedFileIfInside(entry.path);
      clearDirectoryBranch(entry.path);
      if (path === entry.path || path.startsWith(`${entry.path}/`)) {
        setPath(parent);
        setPathInput(parent);
      }
      await fetchDirectory(parent, requestSerial);
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function removeEntry(entry: SftpEntry) {
    if (readOnly) return;
    if (busy) return;
    setContextMenu(null);
    if (
      dirty &&
      (openedPath === entry.path || openedPath.startsWith(`${entry.path}/`)) &&
      !(await showUiConfirm("该路径包含当前未保存的文件，删除会放弃这些修改。确定继续吗？", {
        danger: true,
        context: fileContext(entry.path),
      }))
    ) {
      return;
    }
    if (!(await showUiConfirm(`确认删除 ${entry.path}？\n\n此操作无法通过界面撤销。`, {
      danger: true,
      context: fileContext(entry.path),
    }))) return;
    const parent = parentRemotePath(entry.path) || path;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(`正在删除 ${entry.name}...`);
    setMessage("");
    setContextMenu(null);
    try {
      await deleteSftp(site, vm, entry.path, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      closeOpenedFileIfInside(entry.path);
      clearDirectoryBranch(entry.path);
      if (path === entry.path || path.startsWith(`${entry.path}/`)) {
        setPath(parent);
        setPathInput(parent);
      }
      await fetchDirectory(parent, requestSerial);
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  async function downloadEntry(entry: SftpEntry) {
    if (busy || entry.is_dir) return;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(`正在下载 ${entry.name}...`);
    setMessage("");
    setContextMenu(null);
    try {
      const result = await downloadSftp(site, vm, entry.path, undefined, (progress) => {
        if (requestSerial !== requestSerialRef.current) return;
        setBusyLabel(
          progress.percent === undefined
            ? `正在下载 ${entry.name}：${formatFileSize(progress.loaded)}`
            : `正在下载 ${entry.name}：${progress.percent}%`,
        );
      }, undefined, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      setMessage(`${result.filename} 下载完成`);
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  function chooseUpload(targetPath: string) {
    if (readOnly) return;
    if (busy) return;
    setContextMenu(null);
    uploadTargetRef.current = targetPath;
    uploadRef.current?.click();
  }

  async function upload(file: File | undefined, targetPath: string) {
    if (readOnly) return;
    if (!file || busy) return;
    const requestSerial = requestSerialRef.current;
    setBusyLabel(`正在检查 ${file.name}...`);
    setMessage("");
    setContextMenu(null);
    try {
      const targetEntries = directoryEntries[targetPath] ?? await fetchDirectory(targetPath, requestSerial);
      if (requestSerial !== requestSerialRef.current) return;
      if (
        targetEntries.some((entry) => entry.name === file.name) &&
        !(await showUiConfirm(`远程目录已存在 ${file.name}。\n\n继续上传会覆盖现有文件，确定继续吗？`, {
          danger: true,
          context: fileContext(`${targetPath.replace(/\/+$/, "")}/${file.name}`),
        }))
      ) {
        return;
      }
      setBusyLabel(`正在上传 ${file.name}...`);
      await uploadSftp(site, vm, targetPath, file, (progress) => {
        if (requestSerial !== requestSerialRef.current) return;
        setBusyLabel(
          progress.percent === undefined
            ? `正在上传 ${file.name}：${formatFileSize(progress.loaded)}`
            : `正在上传 ${file.name}：${progress.percent}%`,
        );
      }, serviceName);
      if (requestSerial !== requestSerialRef.current) return;
      setMessage(`${file.name} 上传完成`);
      await fetchDirectory(targetPath, requestSerial);
      if (requestSerial !== requestSerialRef.current) return;
      setExpandedPaths((current) => ({ ...current, [targetPath]: true }));
    } catch (error) {
      if (requestSerial === requestSerialRef.current) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestSerial === requestSerialRef.current) setBusyLabel("");
    }
  }

  function showContextMenu(event: ReactMouseEvent, entry?: SftpEntry, explicitTargetPath?: string) {
    if (busy) return;
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({
      entry,
      targetPath: explicitTargetPath ?? (entry?.is_dir ? entry.path : entry ? parentRemotePath(entry.path) || path : path),
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - 200)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - 290)),
    });
  }

  function renderEntry(entry: SftpEntry, depth: number) {
    const expanded = Boolean(expandedPaths[entry.path]);
    const children = sortedEntriesByDirectory[entry.path] ?? [];
    const active = entry.is_dir ? path === entry.path : openedPath === entry.path;
    return (
      <li key={entry.path}>
        <div
          className={`file-tree-node${active ? " active" : ""}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          role="treeitem"
          tabIndex={0}
          aria-expanded={entry.is_dir ? expanded : undefined}
          onDoubleClick={() => void (entry.is_dir ? toggleDirectory(entry) : openEntry(entry))}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void (entry.is_dir ? toggleDirectory(entry) : openEntry(entry));
          }}
          onContextMenu={(event) => showContextMenu(event, entry)}
          title={`${entry.path}\n双击${entry.is_dir ? "展开或收起" : "打开"}，右键查看更多操作`}
        >
          <span className="file-tree-chevron" aria-hidden>{entry.is_dir ? (expanded ? "▾" : "▸") : ""}</span>
          <span className="file-tree-icon" aria-hidden>{entry.is_dir ? "▰" : "·"}</span>
          <span className="file-tree-name">{entry.name}</span>
          {!entry.is_dir && <small>{formatFileSize(entry.size)}</small>}
        </div>
        {entry.is_dir && expanded && (
          <ul role="group">
            {children.map((child) => renderEntry(child, depth + 1))}
            {directoryEntries[entry.path] && children.length === 0 && <li className="file-tree-empty" style={{ paddingLeft: `${34 + depth * 14}px` }}>空目录</li>}
          </ul>
        )}
      </li>
    );
  }

  const contextTargetPath = contextMenu?.targetPath ?? path;

  return (
    <div
      className={`file-manager${treeCollapsed ? " tree-collapsed" : ""}${busy ? " is-busy" : ""}${resizingTree ? " is-resizing" : ""}`}
      style={managerStyle}
      aria-busy={busy}
    >
      <section className="panel file-browser" onContextMenu={(event) => showContextMenu(event)}>
        <div className="file-tree-heading">
          {!treeCollapsed && <div><h3>远程文件</h3><p>{fileContext()}</p></div>}
          <button
            className="file-tree-collapse"
            type="button"
            disabled={busy}
            onClick={() => setTreeCollapsed((current) => !current)}
            aria-label={treeCollapsed ? "展开文件树" : "收起文件树"}
            title={treeCollapsed ? "展开文件树" : "收起文件树"}
          >
            {treeCollapsed ? "›" : "‹"}
          </button>
        </div>
        {!treeCollapsed && (
          <>
            <div className="path-bar compact">
              <button
                className="button icon-button"
                type="button"
                disabled={!parentRemotePath(path) || busy}
                onClick={() => {
                  const parent = parentRemotePath(path);
                  if (parent) void loadDirectory(parent, { resetTree: true });
                }}
                aria-label="返回上级目录"
              >
                ↑
              </button>
              <input
                disabled={busy}
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                onContextMenu={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void loadDirectory(pathInput.trim() || ".", { resetTree: true });
                }}
              />
              <button className="button primary-soft" type="button" disabled={busy} onClick={() => void loadDirectory(pathInput.trim() || ".", { resetTree: true })}>
                跳转
              </button>
            </div>
            <div className="file-tree-help">单击不执行操作；双击打开或展开；右键显示操作。</div>
            <div className="file-tree-scroll" role="tree">
              <div
                className={`file-tree-node file-tree-root${path === treeRoot ? " active" : ""}`}
                role="treeitem"
                tabIndex={0}
                aria-expanded={Boolean(expandedPaths[treeRoot])}
                onDoubleClick={() => {
                  if (busy) return;
                  if (!directoryEntries[treeRoot]) {
                    void loadDirectory(treeRoot);
                    return;
                  }
                  setPath(treeRoot);
                  setPathInput(treeRoot);
                  setExpandedPaths((current) => ({ ...current, [treeRoot]: !current[treeRoot] }));
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || busy) return;
                  if (!directoryEntries[treeRoot]) {
                    void loadDirectory(treeRoot);
                    return;
                  }
                  setPath(treeRoot);
                  setPathInput(treeRoot);
                  setExpandedPaths((current) => ({ ...current, [treeRoot]: !current[treeRoot] }));
                }}
                onContextMenu={(event) => showContextMenu(event, undefined, treeRoot)}
                title={`${treeRoot}\n双击展开或收起，右键查看更多操作`}
              >
                <span className="file-tree-chevron" aria-hidden>{expandedPaths[treeRoot] ? "▾" : "▸"}</span>
                <span className="file-tree-icon" aria-hidden>▰</span>
                <span className="file-tree-name">{directoryLabel(treeRoot)}</span>
              </div>
              {expandedPaths[treeRoot] && (
                <ul role="group">
                  {rootEntries.map((entry) => renderEntry(entry, 1))}
                  {directoryEntries[treeRoot] && rootEntries.length === 0 && <li className="file-tree-empty">空目录</li>}
                </ul>
              )}
            </div>
          </>
        )}
      </section>

      <div
        className="file-tree-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整文件树宽度"
        onPointerDown={(event) => {
          if (treeCollapsed || busy) return;
          event.preventDefault();
          resizeStartRef.current = { pointerX: event.clientX, width: treeWidth };
          setResizingTree(true);
        }}
      />

      <section className="panel file-editor-panel">
        <div className="panel-heading">
          <div>
            <h3>文本编辑器</h3>
            <p>{openedPath || "在文件树中双击文本文件以打开"}</p>
          </div>
          <div className="button-row">
            <label className="checkbox-control">
              <input type="checkbox" checked={useSudo} disabled readOnly />
              {useSudo ? "sudo 文件操作" : "普通权限文件操作"}
            </label>
            <button className="button" type="button" onClick={() => void previewDiff()} disabled={readOnly || !openedPath || !dirty || busy}>
              预览差异
            </button>
            <button className="button primary" type="button" onClick={() => void saveFile()} disabled={readOnly || !openedPath || !dirty || busy}>
              保存
            </button>
          </div>
        </div>
        {readOnly && <div className="inline-message">只读模式：可以查看和下载文件，不能修改。</div>}
        {message && <div className="inline-message file-manager-message">{message}</div>}
        {serviceName && <div className={useSudo ? "file-permission-note sudo" : "file-permission-note"}>
          当前使用服务 <strong>{serviceName}</strong> 的权限策略：{useSudo ? "浏览、读写、上传下载及删除等文件操作使用 sudo" : "所有文件操作使用 SSH 用户权限"}。
        </div>}
        {versionFile && <FileVersionsPanel
          file={versionFile}
          versions={fileVersions(directoryEntries[parentRemotePath(versionFile.path) || "."] ?? [], versionFile.name)}
          busy={busy}
          readOnly={readOnly}
          status={busyLabel || message}
          diff={versionDiff}
          compareLabel={openedPath === versionFile.path ? "当前编辑内容" : "服务器当前文件"}
          onClose={() => setVersionFile(null)}
          onRefresh={() => void showVersions(versionFile)}
          onAction={(version, action) => void manageVersion(version, action)}
        />}
        <div className="file-editor">
          <CodeMirror
            value={content}
            height="100%"
            theme={theme}
            editable={Boolean(openedPath) && !busy && !readOnly}
            readOnly={readOnly}
            basicSetup={{
              lineNumbers: true,
              foldGutter: true,
              highlightActiveLine: true,
              searchKeymap: true,
            }}
            onChange={setContent}
            placeholder="双击左侧文件后在此编辑"
          />
        </div>
        {dirty && <div className="unsaved-indicator">有未保存修改</div>}
        {diff && <pre className="diff-preview">{diff}</pre>}
      </section>

      <input
        ref={uploadRef}
        className="sr-only"
        type="file"
        disabled={busy}
        onChange={(event) => {
          void upload(event.target.files?.[0], uploadTargetRef.current || path);
          event.target.value = "";
        }}
      />

      {contextMenu && (
        <div
          className="file-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          role="menu"
          onClick={(event) => event.stopPropagation()}
        >
          {contextMenu.entry?.is_dir && <button type="button" role="menuitem" onClick={() => void toggleDirectory(contextMenu.entry as SftpEntry)}>展开 / 收起</button>}
          {contextMenu.entry?.is_dir && <button type="button" role="menuitem" onClick={() => void enterDirectory(contextMenu.entry as SftpEntry)}>设为当前目录</button>}
          {contextMenu.entry && !contextMenu.entry.is_dir && <button type="button" role="menuitem" onClick={() => void openEntry(contextMenu.entry as SftpEntry)}>打开</button>}
          {contextMenu.entry && !contextMenu.entry.is_dir && <button type="button" role="menuitem" onClick={() => void downloadEntry(contextMenu.entry as SftpEntry)}>下载</button>}
          {contextMenu.entry && !contextMenu.entry.is_dir && <button type="button" role="menuitem" onClick={() => void showVersions(contextMenu.entry as SftpEntry)}>版本管理</button>}
          <button type="button" role="menuitem" onClick={() => void loadDirectory(contextTargetPath, { activate: contextTargetPath === path })}>刷新</button>
          {(contextMenu.entry?.is_dir || !contextMenu.entry) && <button disabled={readOnly} type="button" role="menuitem" onClick={() => void createEntry("directory", contextTargetPath)}>新建目录</button>}
          {(contextMenu.entry?.is_dir || !contextMenu.entry) && <button disabled={readOnly} type="button" role="menuitem" onClick={() => void createEntry("file", contextTargetPath)}>新建文件</button>}
          {(contextMenu.entry?.is_dir || !contextMenu.entry) && <button disabled={readOnly} type="button" role="menuitem" onClick={() => chooseUpload(contextTargetPath)}>上传文件</button>}
          {contextMenu.entry && <div className="file-context-separator" />}
          {contextMenu.entry && <button disabled={readOnly} type="button" role="menuitem" onClick={() => void renameEntry(contextMenu.entry as SftpEntry)}>重命名</button>}
          {contextMenu.entry && <button disabled={readOnly} className="danger-text" type="button" role="menuitem" onClick={() => void removeEntry(contextMenu.entry as SftpEntry)}>删除</button>}
        </div>
      )}

      {busy && (
        <div className="file-manager-lock" aria-live="polite">
          <span className="loading-spinner" />
          <strong>{busyLabel}</strong>
          <small>文件操作完成前，文件管理器已锁定。</small>
        </div>
      )}
    </div>
  );
}
