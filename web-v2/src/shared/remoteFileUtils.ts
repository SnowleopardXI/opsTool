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
import type { SftpEntry } from "./types";

export const MAX_BROWSER_OPEN_BYTES = 1 * 1024 * 1024;
export const MIN_FILE_NAME_COLUMN_WIDTH = 180;
export const MAX_FILE_NAME_COLUMN_WIDTH = 560;
export const DEFAULT_FILE_PANE_WIDTH = 240;
export const MIN_FILE_PANE_WIDTH = 200;
export const MAX_FILE_PANE_WIDTH = 720;
export const MIN_EDITOR_PANE_WIDTH = 360;
export const FILE_PANE_RESIZE_HANDLE_WIDTH = 14;
export const EDITOR_MIN_HEIGHT = 300;

const VERSION_BACKUP_NAME_RE = /^(.*)\.(\d{8}_\d{6}(?:\.\d+)?)\.bak$/;

export type FileSortKey = "name" | "size";
export type SortDirection = "asc" | "desc";

export interface FileSort {
  key: FileSortKey;
  direction: SortDirection;
}

export function joinRemotePath(base: string, name: string) {
  if (!base || base === ".") return name;
  return `${base.replace(/\/+$/, "")}/${name.replace(/^\/+/, "")}`;
}

export function parentRemotePath(path: string) {
  const normalized = (path.trim() || ".").replace(/\/+$/, "") || "/";
  if (normalized === "." || normalized === "/") return undefined;
  const slashIndex = normalized.lastIndexOf("/");
  if (slashIndex < 0) return ".";
  if (slashIndex === 0) return "/";
  return normalized.slice(0, slashIndex);
}

export function formatTimestamp(seconds?: number) {
  if (!seconds) return "";
  return new Date(seconds * 1000).toLocaleString();
}

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function nextSort(current: FileSort, key: FileSortKey): FileSort {
  if (current.key !== key) return { key, direction: "asc" };
  return { key, direction: current.direction === "asc" ? "desc" : "asc" };
}

export function sortEntries(entries: SftpEntry[], sort: FileSort) {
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

export function parseVersionBackupName(name: string): { baseName: string; versionTag: string } | null {
  const match = name.match(VERSION_BACKUP_NAME_RE);
  if (!match) return null;
  return { baseName: match[1], versionTag: match[2] };
}

function isVersionBackupEntry(entry: SftpEntry) {
  if (entry.is_dir) return false;
  return parseVersionBackupName(entry.name) !== null;
}

export function visibleEntries(entries: SftpEntry[]) {
  return entries.filter((entry) => !isVersionBackupEntry(entry));
}

export interface TextMatchRange {
  from: number;
  to: number;
}

export function collectTextMatches(content: string, keyword: string): TextMatchRange[] {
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

export function fileVersions(entries: SftpEntry[], baseName: string) {
  return entries.filter((entry) => !entry.is_dir && !entry.is_symlink &&
    parseVersionBackupName(entry.name)?.baseName === baseName)
    .sort((a, b) => {
      const left = parseVersionBackupName(a.name)!.versionTag.split(".");
      const right = parseVersionBackupName(b.name)!.versionTag.split(".");
      return right[0].localeCompare(left[0]) || Number(right[1] || 0) - Number(left[1] || 0);
    });
}

export function versionDate(name: string) {
  const tag = parseVersionBackupName(name)?.versionTag;
  if (!tag) return "";
  return `${tag.slice(0, 4)}-${tag.slice(4, 6)}-${tag.slice(6, 8)} ${tag.slice(9, 11)}:${tag.slice(11, 13)}:${tag.slice(13, 15)}${tag.includes(".") ? ` (#${tag.split(".")[1]})` : ""}`;
}
