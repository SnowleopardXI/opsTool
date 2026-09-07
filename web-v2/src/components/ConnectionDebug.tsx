import { useEffect, useRef, useState } from "react";

import {
  closeAllDebugConnections,
  closeDebugConnection,
  getDebugConnections,
  type DebugConnection,
  type DebugConnectionsResponse,
} from "../shared/api";
import { showUiConfirm } from "../dialogs";
import { fixedContext, resourceContext } from "../resourceContext";

const EMPTY_CONNECTIONS: DebugConnectionsResponse = { ssh: [], sftp: [] };

interface ConnectionDebugProps {
  siteTags: Record<string, string>;
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function duration(value?: string | null) {
  if (!value) return "—";
  const start = new Date(value).getTime();
  if (!Number.isFinite(start)) return "—";
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return `${Math.floor(seconds / 3600)}小时 ${Math.floor(seconds % 3600 / 60)}分 ${seconds % 60}秒`;
}

function targetLabel(connection: DebugConnection, siteTags: Record<string, string>) {
  if (!connection.site) return "—";
  return resourceContext(
    { site: connection.site, tag: siteTags[connection.site] || "" },
    {
      vm: connection.vm || undefined,
      service: connection.service || undefined,
      action: connection.action || undefined,
    },
  );
}

function connectionContext(
  source: "ssh" | "sftp",
  connection: DebugConnection,
  siteTags: Record<string, string>,
) {
  const target = targetLabel(connection, siteTags);
  return target === "—"
    ? fixedContext("连接调试", `连接：${source.toUpperCase()}`)
    : `${target} / 连接：${source.toUpperCase()}`;
}

function ConnectionTable({
  source,
  connections,
  siteTags,
  closingId,
  onClose,
}: {
  source: "ssh" | "sftp";
  connections: DebugConnection[];
  siteTags: Record<string, string>;
  closingId: string;
  onClose: (source: "ssh" | "sftp", connection: DebugConnection) => void;
}) {
  return (
    <section className="panel debug-table-panel">
      <div className="panel-heading">
        <div>
          <h3>{source === "ssh" ? "SSH / 动作连接" : "SFTP 连接池"}</h3>
          <p>{source === "ssh" ? "包含动作执行、VM Shell 与服务 Shell。" : "文件浏览和远程编辑复用的 SFTP 客户端。"}</p>
        </div>
        <span>{connections.length} 个连接</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>状态</th>
              <th>类型</th>
              <th>目标</th>
              <th>登录用户</th>
              <th>远端</th>
              <th>连接开始 / 持续时长</th>
              <th>连接信息</th>
              <th>更新时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {connections.length === 0 ? (
              <tr><td colSpan={9} className="empty-cell">当前没有 {source.toUpperCase()} 连接</td></tr>
            ) : connections.map((connection) => (
              <tr key={connection.id}>
                <td><span className={`debug-state state-${connection.state}`}>{connection.state}</span></td>
                <td>{connection.kind || "—"}</td>
                <td><strong>{targetLabel(connection, siteTags)}</strong><small className="monospace">{connection.id}</small></td>
                <td><strong>{connection.owner_display_name || connection.owner_username || "—"}</strong><small>{connection.owner_username || (connection.owner_user_id != null ? `用户 #${connection.owner_user_id}` : "系统连接")}</small></td>
                <td className="monospace">{connection.user}@{connection.host}:{connection.port}</td>
                <td>{formatDate(connection.started_at)}<small>{duration(connection.started_at)}</small></td>
                <td>{connection.message || "—"}</td>
                <td>{formatDate(connection.updated_at || connection.started_at)}</td>
                <td>
                  <button
                    className="button danger-text"
                    type="button"
                    disabled={closingId === connection.id}
                    onClick={() => onClose(source, connection)}
                  >
                    {closingId === connection.id ? "终止中..." : "强制终止"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function ConnectionDebug({ siteTags }: ConnectionDebugProps) {
  const requestSerialRef = useRef(0);
  const [connections, setConnections] = useState<DebugConnectionsResponse>(EMPTY_CONNECTIONS);
  const [loading, setLoading] = useState(true);
  const [closingId, setClosingId] = useState("");
  const [closingAll, setClosingAll] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void loadConnections(active);
    const timer = window.setInterval(() => void loadConnections(active, true), 2000);
    return () => {
      active = false;
      requestSerialRef.current += 1;
      window.clearInterval(timer);
    };
  }, []);

  async function loadConnections(active = true, quiet = false) {
    const requestSerial = ++requestSerialRef.current;
    if (!quiet) setLoading(true);
    try {
      const next = await getDebugConnections();
      if (!active || requestSerial !== requestSerialRef.current) return;
      setConnections(next);
      setError("");
    } catch (reason) {
      if (!active || requestSerial !== requestSerialRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (active && requestSerial === requestSerialRef.current) setLoading(false);
    }
  }

  async function forceClose(source: "ssh" | "sftp", connection: DebugConnection) {
    if (!(await showUiConfirm(
      `确认强制终止该连接？\n\n${targetLabel(connection, siteTags)}\n${connection.user}@${connection.host}:${connection.port}`,
      { danger: true, context: connectionContext(source, connection, siteTags) },
    ))) return;
    setClosingId(connection.id);
    setMessage("");
    setError("");
    try {
      const result = await closeDebugConnection(source, connection.id);
      setMessage(result.closed ? "连接已终止。" : "连接已经关闭或无法再次终止。");
      await loadConnections();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setClosingId("");
    }
  }

  async function forceCloseAll() {
    const total = connections.ssh.length + connections.sftp.length;
    if (
      total === 0
      || !(await showUiConfirm(
        `确认强制终止当前可见的 ${total} 个连接？\n\n这会中断正在执行的动作、Shell 和文件连接。`,
        { danger: true, context: fixedContext("连接调试", "连接：当前可见的全部连接") },
      ))
    ) return;
    setClosingAll(true);
    setMessage("");
    setError("");
    try {
      const result = await closeAllDebugConnections();
      setMessage(`已终止 ${result.closed_ssh} 个 SSH/动作连接${result.closed_sftp_pool ? "，并清空 SFTP 连接池" : ""}。`);
      await loadConnections();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setClosingAll(false);
    }
  }

  const total = connections.ssh.length + connections.sftp.length;
  const running = [...connections.ssh, ...connections.sftp].filter((connection) =>
    connection.state === "running" || connection.state === "connected",
  ).length;

  return (
    <div className="debug-workspace">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Dev Tools</span>
          <h1>连接调试</h1>
          <p>实时显示后端当前可见的 SSH、动作与 SFTP 连接，每 2 秒自动刷新。</p>
        </div>
        <div className="button-row">
          <button className="button" type="button" onClick={() => void loadConnections()} disabled={loading}>刷新</button>
          <button className="button danger-text" type="button" onClick={() => void forceCloseAll()} disabled={closingAll || total === 0}>
            {closingAll ? "全部终止中..." : "强制终止全部"}
          </button>
        </div>
      </div>

      {message && <div className="notice">{message}</div>}
      {error && <div className="error-banner">{error}</div>}

      <div className="debug-summary">
        <div><span>连接总数</span><strong>{total}</strong></div>
        <div><span>运行中</span><strong className="success-text">{running}</strong></div>
        <div><span>SSH / 动作</span><strong>{connections.ssh.length}</strong></div>
        <div><span>SFTP 连接池</span><strong>{connections.sftp.length}</strong></div>
      </div>

      <ConnectionTable source="ssh" connections={connections.ssh} siteTags={siteTags} closingId={closingId} onClose={(source, connection) => void forceClose(source, connection)} />
      <ConnectionTable source="sftp" connections={connections.sftp} siteTags={siteTags} closingId={closingId} onClose={(source, connection) => void forceClose(source, connection)} />
    </div>
  );
}
