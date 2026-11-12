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
import { useEffect, useRef, useState } from "react";

import {
  closeAllDebugConnections,
  closeDebugConnection,
  getDebugConnections,
  type DebugConnection,
  type DebugConnectionsResponse,
} from "../shared/api";
import { showEnglishUiConfirm } from "../dialogs";
import { englishFixedContext as fixedContext, englishResourceContext as resourceContext } from "../resourceContext";

const EMPTY_CONNECTIONS: DebugConnectionsResponse = { ssh: [], sftp: [], oss: [] };
type ConnectionSource = "ssh" | "sftp" | "oss";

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
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s`;
}

function targetLabel(connection: DebugConnection, siteTags: Record<string, string>) {
  if (!connection.site) return "—";
  const target = resourceContext(
    { site: connection.site, tag: siteTags[connection.site] || "" },
    {
      vm: connection.vm || undefined,
      service: connection.service || undefined,
      action: connection.action || undefined,
    },
  );
  return connection.instance ? `${target} / ${connection.instance}` : target;
}

function remoteLabel(connection: DebugConnection) {
  return connection.endpoint || `${connection.user}@${connection.host}:${connection.port}`;
}

function connectionContext(
  source: ConnectionSource,
  connection: DebugConnection,
  siteTags: Record<string, string>,
) {
  const target = targetLabel(connection, siteTags);
  return target === "—"
    ? fixedContext("Connection Debug", `Connection: ${source.toUpperCase()}`)
    : `${target} / Connection: ${source.toUpperCase()}`;
}

function ConnectionTable({
  source,
  connections,
  siteTags,
  closingId,
  onClose,
}: {
  source: ConnectionSource;
  connections: DebugConnection[];
  siteTags: Record<string, string>;
  closingId: string;
  onClose: (source: ConnectionSource, connection: DebugConnection) => void;
}) {
  return (
    <section className="panel debug-table-panel">
      <div className="panel-heading">
        <div>
          <h3>{source === "ssh" ? "SSH / Action Connections" : source === "oss" ? "MinIO / OSS Client Pool" : "SFTP Connection Pool"}</h3>
          <p>{source === "ssh" ? "Includes action execution, VM shells, and service shells." : source === "oss" ? "Session-scoped S3 clients. Idle clients may reconnect on the next request." : "SFTP clients reused for file browsing and remote editing."}</p>
        </div>
        <span>{connections.length} connections</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>State</th>
              <th>Type</th>
              <th>Target</th>
              <th>Signed-in User</th>
              <th>Remote</th>
              <th>Started / Duration</th>
              <th>Details</th>
              <th>Updated</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {connections.length === 0 ? (
              <tr><td colSpan={9} className="empty-cell">No active {source.toUpperCase()} connections</td></tr>
            ) : connections.map((connection) => (
              <tr key={connection.id}>
                <td><span className={`debug-state state-${connection.state}`}>{connection.state}</span></td>
                <td>{connection.kind || "—"}</td>
                <td><strong>{targetLabel(connection, siteTags)}</strong><small className="monospace">{connection.id}</small></td>
                <td><strong>{connection.owner_display_name || connection.owner_username || "—"}</strong><small>{connection.owner_username || (connection.owner_user_id != null ? `User #${connection.owner_user_id}` : "System connection")}</small></td>
                <td className="monospace">{remoteLabel(connection)}</td>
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
                    {closingId === connection.id ? "Terminating..." : "Force Terminate"}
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

  async function forceClose(source: ConnectionSource, connection: DebugConnection) {
    if (!(await showEnglishUiConfirm(
      `Force terminate this connection?\n\n${targetLabel(connection, siteTags)}\n${remoteLabel(connection)}`,
      { danger: true, context: connectionContext(source, connection, siteTags) },
    ))) return;
    setClosingId(connection.id);
    setMessage("");
    setError("");
    try {
      const result = await closeDebugConnection(source, connection.id);
      setMessage(result.closed ? "Connection terminated." : "The connection is already closed or cannot be terminated again.");
      await loadConnections();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setClosingId("");
    }
  }

  async function forceCloseAll() {
    const total = connections.ssh.length + connections.sftp.length + connections.oss.length;
    if (
      total === 0
      || !(await showEnglishUiConfirm(
        `Force terminate all ${total} visible connections?\n\nThis will interrupt running actions, shells, file and MinIO / OSS clients.`,
        { danger: true, context: fixedContext("Connection Debug", "Connections: All visible connections") },
      ))
    ) return;
    setClosingAll(true);
    setMessage("");
    setError("");
    try {
      const result = await closeAllDebugConnections();
      setMessage(`Terminated ${result.closed_ssh} SSH/action connections${result.closed_sftp_pool ? " and cleared the SFTP connection pool" : ""}; closed ${result.closed_oss} MinIO / OSS clients.`);
      await loadConnections();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setClosingAll(false);
    }
  }

  const total = connections.ssh.length + connections.sftp.length + connections.oss.length;
  const running = [...connections.ssh, ...connections.sftp, ...connections.oss].filter((connection) =>
    connection.state === "running" || connection.state === "connected",
  ).length;

  return (
    <div className="debug-workspace">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Dev Tools</span>
          <h1>Connection Debug</h1>
          <p>Live SSH, action, SFTP and MinIO / OSS clients visible to you. Refreshes automatically every 2 seconds.</p>
        </div>
        <div className="button-row">
          <button className="button" type="button" onClick={() => void loadConnections()} disabled={loading}>Refresh</button>
          <button className="button danger-text" type="button" onClick={() => void forceCloseAll()} disabled={closingAll || total === 0}>
            {closingAll ? "Terminating all..." : "Force Terminate All"}
          </button>
        </div>
      </div>

      {message && <div className="notice">{message}</div>}
      {error && <div className="error-banner">{error}</div>}

      <div className="debug-summary">
        <div><span>Total Connections</span><strong>{total}</strong></div>
        <div><span>Running</span><strong className="success-text">{running}</strong></div>
        <div><span>SSH / Actions</span><strong>{connections.ssh.length}</strong></div>
        <div><span>SFTP Connection Pool</span><strong>{connections.sftp.length}</strong></div>
        <div><span>MinIO / OSS Clients</span><strong>{connections.oss.length}</strong></div>
      </div>

      <ConnectionTable source="ssh" connections={connections.ssh} siteTags={siteTags} closingId={closingId} onClose={(source, connection) => void forceClose(source, connection)} />
      <ConnectionTable source="sftp" connections={connections.sftp} siteTags={siteTags} closingId={closingId} onClose={(source, connection) => void forceClose(source, connection)} />
      <ConnectionTable source="oss" connections={connections.oss} siteTags={siteTags} closingId={closingId} onClose={(source, connection) => void forceClose(source, connection)} />
    </div>
  );
}
