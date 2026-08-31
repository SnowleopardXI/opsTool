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
import type { RemoteFileDiffResult } from "../api";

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

export function RemoteFileDiffViewer({ diff }: { diff: RemoteFileDiffResult }) {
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

