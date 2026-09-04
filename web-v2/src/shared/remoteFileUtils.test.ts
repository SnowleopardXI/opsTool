import { describe, expect, it } from "vitest";

import {
  collectTextMatches,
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
