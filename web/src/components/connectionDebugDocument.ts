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
import type { DebugConnection, DebugConnectionsResponse } from "../api";

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function connectionTitle(connection: DebugConnection) {
  const service = connection.service ? ` / ${connection.service}` : "";
  const action = connection.action ? ` / ${connection.action}` : "";
  return `${connection.site || "-"} / ${connection.vm || "-"}${service}${action}`;
}

function renderConnectionRows(source: "ssh" | "sftp", connections: DebugConnection[]) {
  if (connections.length === 0) {
    return `<tr><td colspan="7" class="empty">No ${source.toUpperCase()} connections</td></tr>`;
  }
  return connections
    .map(
      (connection) => `
        <tr>
          <td><span class="state ${escapeHtml(connection.state)}" role="status" title="${escapeHtml(connection.state)}">${escapeHtml(connection.state)}</span></td>
          <td>${escapeHtml(connection.kind)}</td>
          <td>${escapeHtml(connectionTitle(connection))}</td>
          <td>${escapeHtml(connection.user)}@${escapeHtml(connection.host)}:${escapeHtml(connection.port)}</td>
          <td>${escapeHtml(connection.message)}</td>
          <td>${escapeHtml(connection.updated_at || connection.started_at || "-")}</td>
          <td><button type="button" data-source="${source}" data-id="${escapeHtml(connection.id)}">Close</button></td>
        </tr>`,
    )
    .join("");
}

export function buildConnectionDebugDocument(data?: DebugConnectionsResponse, message = "") {
  return `
    <style>
      :root { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --focus-ring: #0d6efd; }
      body { margin: 0; background: #f8f9fa; color: #212529; }
      @media (prefers-color-scheme: dark) { :root { --focus-ring: #6ea8fe; } body { background: #212529; color: #f8f9fa; } table, th, td { border-color: #495057; } button { background: #2b3035; border-color: #495057; color: #f8f9fa; } }
      header { align-items: center; border-bottom: 1px solid #dee2e6; display: flex; gap: 8px; justify-content: space-between; padding: 12px 14px; }
      h1 { font-size: 18px; margin: 0; }
      main { display: grid; gap: 16px; padding: 14px; }
      section { display: grid; gap: 8px; }
      .actions { display: flex; flex-wrap: wrap; gap: 8px; }
      button { border: 1px solid #dee2e6; border-radius: 6px; cursor: pointer; padding: 5px 10px; }
      button:focus { outline: none; }
      button:focus-visible:not(:disabled) { outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent); outline-offset: 2px; }
      button:disabled { cursor: not-allowed; opacity: 0.5; }
      table { border-collapse: collapse; font-size: 13px; width: 100%; }
      th, td { border: 1px solid #dee2e6; padding: 6px 8px; text-align: left; vertical-align: top; }
      th { font-weight: 700; }
      .state { border: 1px solid currentColor; border-radius: 999px; display: inline-block; font-weight: 700; max-width: min(100%, 16rem); overflow: hidden; padding: 3px 8px; text-overflow: ellipsis; white-space: nowrap; }
      .connecting, .opening, .closing { background: #fff3cd; color: #664d03; }
      .running, .connected { background: #d1e7dd; color: #0f5132; }
      .error { background: #f8d7da; color: #842029; }
      .empty, .message { color: #6c757d; }
    </style>
    <header>
      <div>
        <h1>Connection Debug</h1>
        <div class="message">Auto refresh every 2s. Close can stop active shell/action sessions and clear pooled SFTP clients.</div>
      </div>
      <div class="actions">
        <button type="button" id="refresh-connections">Refresh</button>
        <button type="button" id="close-all-connections">Close All</button>
      </div>
    </header>
    <main>
      ${message ? `<div class="message">${escapeHtml(message)}</div>` : ""}
      <section>
        <h2>SSH / Action</h2>
        <table>
          <thead><tr><th>State</th><th>Kind</th><th>Target</th><th>Host</th><th>Message</th><th>Updated</th><th></th></tr></thead>
          <tbody>${renderConnectionRows("ssh", data?.ssh ?? [])}</tbody>
        </table>
      </section>
      <section>
        <h2>SFTP Pool</h2>
        <table>
          <thead><tr><th>State</th><th>Kind</th><th>Target</th><th>Host</th><th>Message</th><th>Updated</th><th></th></tr></thead>
          <tbody>${renderConnectionRows("sftp", data?.sftp ?? [])}</tbody>
        </table>
      </section>
    </main>
  `;
}
