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
import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { SftpEntry } from "../shared/types";
import { formatFileSize, versionDate } from "../shared/remoteFileUtils";

interface Props {
  readOnly?: boolean;
  file: SftpEntry;
  versions: SftpEntry[];
  busy: boolean;
  status: string;
  diff: string;
  compareLabel: string;
  onClose: () => void;
  onRefresh: () => void;
  onAction: (version: SftpEntry, action: "load" | "diff" | "delete") => void;
}

export function FileVersionsPanel({ readOnly = false, file, versions, busy, status, diff, compareLabel, onClose, onRefresh, onAction }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, []);

  return createPortal(<div className="file-versions-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
  <section className="file-versions" role="dialog" aria-modal="true" aria-labelledby={titleId}
    aria-busy={busy} tabIndex={-1} ref={dialogRef} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        if (!busy) onClose();
      }
      if (event.key === "Tab") {
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]'));
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) {
          event.preventDefault(); first.focus();
        }
      }
    }}>

    <div className="panel-heading">
      <div><h2 id={titleId}>版本管理</h2><p>{file.path}</p></div>
      <div className="button-row">
        <button className="button" disabled={busy} onClick={onRefresh}>刷新</button>
        <button className="button" disabled={busy} onClick={onClose}>关闭</button>
      </div>
    </div>
    <p>保存前的自动备份，按新到旧排列。日期为备份文件名中的服务器时间。加载后需点击保存才会写回原文件。对比目标：{compareLabel}。</p>
    {status && <div className="inline-message" role="status">{status}</div>}
    <div className="file-versions-body">
    {versions.length === 0 && <p role="status">暂无历史版本，修改并保存已有文件后会自动生成备份。</p>}
    {versions.map((version) => <div className="file-version-row" key={version.path}>
      <div title={version.path}><strong>{versionDate(version.name)}</strong><small>{version.name} · {formatFileSize(version.size)}</small></div>
      <div className="button-row">
        <button className="button" disabled={busy} onClick={() => onAction(version, "load")}>加载</button>
        <button className="button" disabled={busy} onClick={() => onAction(version, "diff")}>对比</button>
        <button className="button danger-text" disabled={busy || readOnly} onClick={() => onAction(version, "delete")}>删除</button>
      </div>
    </div>)}
    {diff && <pre className="diff-preview" aria-label="版本差异">{diff}</pre>}
    </div>
  </section>
  </div>, document.body);
}
