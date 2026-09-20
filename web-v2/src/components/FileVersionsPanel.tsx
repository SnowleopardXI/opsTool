import type { SftpEntry } from "../shared/types";
import { formatFileSize, versionDate } from "../shared/remoteFileUtils";

interface Props {
  file: SftpEntry;
  versions: SftpEntry[];
  busy: boolean;
  diff: string;
  compareLabel: string;
  onClose: () => void;
  onRefresh: () => void;
  onAction: (version: SftpEntry, action: "load" | "diff" | "delete") => void;
}

export function FileVersionsPanel({ file, versions, busy, diff, compareLabel, onClose, onRefresh, onAction }: Props) {
  return <section className="file-versions" aria-label="版本管理">
    <div className="panel-heading">
      <div><h3>版本管理</h3><p>{file.path}</p></div>
      <div className="button-row">
        <button className="button" disabled={busy} onClick={onRefresh}>刷新</button>
        <button className="button" disabled={busy} onClick={onClose}>关闭</button>
      </div>
    </div>
    <p>保存前的自动备份，按新到旧排列。日期为备份文件名中的服务器时间。加载后需点击保存才会写回原文件。对比目标：{compareLabel}。</p>
    {versions.length === 0 && <p role="status">暂无历史版本，修改并保存已有文件后会自动生成备份。</p>}
    {versions.map((version) => <div className="file-version-row" key={version.path}>
      <div title={version.path}><strong>{versionDate(version.name)}</strong><small>{version.name} · {formatFileSize(version.size)}</small></div>
      <div className="button-row">
        <button className="button" disabled={busy} onClick={() => onAction(version, "load")}>加载</button>
        <button className="button" disabled={busy} onClick={() => onAction(version, "diff")}>对比</button>
        <button className="button danger-text" disabled={busy} onClick={() => onAction(version, "delete")}>删除</button>
      </div>
    </div>)}
    {diff && <pre className="diff-preview" aria-label="版本差异">{diff}</pre>}
  </section>;
}
