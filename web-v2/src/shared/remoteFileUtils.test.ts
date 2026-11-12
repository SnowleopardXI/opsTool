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
import { describe, expect, it } from "vitest";

import {
  collectTextMatches,
  fileVersions,
  versionDate,
  formatFileSize,
  joinRemotePath,
  nextSort,
  parentRemotePath,
  parseVersionBackupName,
  sortEntries,
  visibleEntries,
} from "./remoteFileUtils";

describe("remote file utilities", () => {
  it("joins and navigates POSIX paths", () => {
    expect(joinRemotePath("/srv/", "/app.log")).toBe("/srv/app.log");
    expect(parentRemotePath("/srv/app.log")).toBe("/srv");
    expect(parentRemotePath("file.txt")).toBe(".");
    expect(parentRemotePath("/")).toBeUndefined();
  });

  it("formats byte sizes at unit boundaries", () => {
    expect(formatFileSize(1023)).toBe("1023 B");
    expect(formatFileSize(1024)).toBe("1.0 KB");
    expect(formatFileSize(1024 * 1024)).toBe("1.0 MB");
  });

  it("sorts directories first and toggles the selected column", () => {
    const entries = [
      { name: "file10", path: "file10", is_dir: false, size: 1 },
      { name: "dir", path: "dir", is_dir: true, size: 0 },
      { name: "file2", path: "file2", is_dir: false, size: 2 },
    ];
    expect(sortEntries(entries, { key: "name", direction: "asc" }).map((entry) => entry.name)).toEqual([
      "dir",
      "file2",
      "file10",
    ]);
    expect(nextSort({ key: "name", direction: "asc" }, "name")).toEqual({ key: "name", direction: "desc" });
    expect(nextSort({ key: "name", direction: "desc" }, "size")).toEqual({ key: "size", direction: "asc" });
  });

  it("recognizes and hides version backup files but not directories", () => {
    expect(parseVersionBackupName("app.conf.20260831_120000.2.bak")).toEqual({
      baseName: "app.conf",
      versionTag: "20260831_120000.2",
    });
    expect(parseVersionBackupName("app.conf.bak")).toBeNull();
    expect(
      visibleEntries([
        { name: "app.conf.20260831_120000.bak", path: "backup", is_dir: false, size: 1 },
        { name: "app.conf.20260831_120000.bak", path: "dir", is_dir: true, size: 0 },
      ]),
    ).toHaveLength(1);
  });

  it("collects case-insensitive non-overlapping text matches", () => {
    expect(collectTextMatches("One one ONE", " one ")).toEqual([
      { from: 0, to: 3 },
      { from: 4, to: 7 },
      { from: 8, to: 11 },
    ]);
    expect(collectTextMatches("text", "  ")).toEqual([]);
  });
});

describe("file version history", () => {
  it("matches the exact original filename, excludes directories and symlinks, and sorts collision counters numerically", () => {
    const entry = (name: string, extra = {}) => ({ name, path: `/etc/${name}`, size: 1, is_dir: false, ...extra });
    const entries = [
      entry("app.conf.20260920_100000.2.bak"),
      entry("other.conf.20260920_100000.bak"),
      entry("app.conf.20260920_100000.10.bak"),
      entry("app.conf.20260920_100000.bak"),
      entry("app.conf.20260921_100000.bak", { is_dir: true }),
      entry("app.conf.20260922_100000.bak", { is_symlink: true }),
      entry("app.conf.20260919_100000.bak"),
    ];
    expect(fileVersions(entries, "app.conf").map((item) => item.name)).toEqual([
      "app.conf.20260920_100000.10.bak", "app.conf.20260920_100000.2.bak",
      "app.conf.20260920_100000.bak", "app.conf.20260919_100000.bak",
    ]);
    expect(versionDate(entries[0].name)).toBe("2026-09-20 10:00:00 (#2)");
    expect(fileVersions(entries, "app")).toEqual([]);
  });
});
