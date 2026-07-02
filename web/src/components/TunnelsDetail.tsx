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
import { useEffect, useMemo, useRef, useState } from "react";

import { closeTunnel, createTunnel, getCombinedConfigs, listTunnels } from "../api";
import type { TunnelInfo } from "../types";

interface Props {
  devMode: boolean;
}

interface PortRow {
  id: number;
  remoteHost: string;
  remotePort: string;
  localBind: string;
  localPort: string;
}

interface FormState {
  site: string;
  vm: string;
}

const EMPTY_FORM: FormState = {
  site: "",
  vm: "",
};

function newPortRow(id: number): PortRow {
  return { id, remoteHost: "127.0.0.1", remotePort: "", localBind: "127.0.0.1", localPort: "" };
}

export function TunnelsDetail({ devMode }: Props) {
  const [siteVms, setSiteVms] = useState<Record<string, string[]>>({});
  const [tunnels, setTunnels] = useState<TunnelInfo[]>([]);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const rowIdRef = useRef(1);
  const [rows, setRows] = useState<PortRow[]>(() => [newPortRow(0)]);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [loading, setLoading] = useState(false);

  const siteNames = useMemo(() => Object.keys(siteVms).sort(), [siteVms]);
  const vmNames = useMemo(() => (form.site ? siteVms[form.site] ?? [] : []), [siteVms, form.site]);

  async function refreshTunnels() {
    if (!devMode) return;
    try {
      setTunnels(await listTunnels());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function loadSites() {
    try {
      const combined = await getCombinedConfigs();
      const map: Record<string, string[]> = {};
      Object.entries(combined.configs).forEach(([site, config]) => {
        map[site] = Object.keys(config.vms).sort();
      });
      setSiteVms(map);
      setForm((current) => {
        if (current.site && map[current.site]) return current;
        const firstSite = Object.keys(map).sort()[0] ?? "";
        const firstVm = firstSite ? (map[firstSite][0] ?? "") : "";
        return { ...current, site: firstSite, vm: firstVm };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (!devMode) return;
    setLoading(true);
    void Promise.all([loadSites(), refreshTunnels()]).finally(() => setLoading(false));
    const timer = window.setInterval(() => void refreshTunnels(), 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devMode]);

  function updateForm(patch: Partial<FormState>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function updateRow(id: number, patch: Partial<PortRow>) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function addRow() {
    const id = rowIdRef.current;
    rowIdRef.current += 1;
    setRows((current) => [...current, newPortRow(id)]);
  }

  function removeRow(id: number) {
    setRows((current) => (current.length <= 1 ? current : current.filter((row) => row.id !== id)));
  }

  async function submit() {
    setError("");
    if (!form.site || !form.vm) {
      setError("Select a site and VM first.");
      return;
    }

    const activeRows = rows.filter((row) => row.remotePort.trim() !== "");
    if (activeRows.length === 0) {
      setError("Add at least one port forward with a remote port.");
      return;
    }

    const payloads = [];
    for (let index = 0; index < activeRows.length; index += 1) {
      const row = activeRows[index];
      const remotePort = Number(row.remotePort);
      if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
        setError(`Row ${index + 1}: remote port must be between 1 and 65535.`);
        return;
      }
      const localPort = row.localPort.trim() === "" ? 0 : Number(row.localPort);
      if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535) {
        setError(`Row ${index + 1}: local port must be between 0 and 65535 (0 = auto).`);
        return;
      }
      payloads.push({
        site: form.site,
        vm: form.vm,
        remote_host: row.remoteHost.trim() || "127.0.0.1",
        remote_port: remotePort,
        local_port: localPort,
        local_bind: row.localBind.trim() || "127.0.0.1",
      });
    }

    setCreating(true);
    const failures: string[] = [];
    try {
      for (let index = 0; index < payloads.length; index += 1) {
        try {
          await createTunnel(payloads[index]);
        } catch (err) {
          failures.push(`Row ${index + 1}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (failures.length > 0) {
        setError(failures.join(" | "));
      } else {
        setRows([newPortRow(rowIdRef.current++)]);
      }
      await refreshTunnels();
    } finally {
      setCreating(false);
    }
  }

  async function close(id: string) {
    setError("");
    try {
      await closeTunnel(id);
      await refreshTunnels();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (!devMode) {
    return (
      <section className="panel">
        <div className="panel-title">SSH Tunnels</div>
        <p className="muted">SSH tunnels are only available in dev mode.</p>
      </section>
    );
  }

  return (
    <section className="panel tunnels-panel">
      <div className="panel-title">
        SSH Tunnels
        <div className="title-actions">
          <button type="button" className="small-button" onClick={() => void refreshTunnels()}>
            Refresh
          </button>
        </div>
      </div>

      {error ? <div className="error-banner compact">{error}</div> : null}

      <div className="tunnel-form">
        <div className="form-grid">
          <label>
            Site
            <select
              value={form.site}
              onChange={(event) => {
                const site = event.target.value;
                updateForm({ site, vm: (siteVms[site] ?? [])[0] ?? "" });
              }}
            >
              {siteNames.length === 0 ? <option value="">No sites</option> : null}
              {siteNames.map((site) => (
                <option key={site} value={site}>
                  {site}
                </option>
              ))}
            </select>
          </label>
          <label>
            VM
            <select value={form.vm} onChange={(event) => updateForm({ vm: event.target.value })}>
              {vmNames.length === 0 ? <option value="">No VMs</option> : null}
              {vmNames.map((vm) => (
                <option key={vm} value={vm}>
                  {vm}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="subsection-title tunnel-ports-title">
          Port Forwards
          <button type="button" className="small-button" onClick={addRow}>
            + Port
          </button>
        </div>
        <div className="tunnel-port-rows">
          <div className="tunnel-port-row tunnel-port-head">
            <span>Remote Host</span>
            <span>Remote Port</span>
            <span>Local Bind</span>
            <span>Local Port</span>
            <span />
          </div>
          {rows.map((row) => (
            <div className="tunnel-port-row" key={row.id}>
              <input
                value={row.remoteHost}
                placeholder="127.0.0.1"
                onChange={(event) => updateRow(row.id, { remoteHost: event.target.value })}
              />
              <input
                value={row.remotePort}
                inputMode="numeric"
                placeholder="5432"
                onChange={(event) => updateRow(row.id, { remotePort: event.target.value })}
              />
              <input
                value={row.localBind}
                placeholder="127.0.0.1"
                onChange={(event) => updateRow(row.id, { localBind: event.target.value })}
              />
              <input
                value={row.localPort}
                inputMode="numeric"
                placeholder="auto"
                onChange={(event) => updateRow(row.id, { localPort: event.target.value })}
              />
              <button
                type="button"
                className="small-button danger"
                onClick={() => removeRow(row.id)}
                disabled={rows.length <= 1}
                title="Remove this port forward"
              >
                Remove
              </button>
            </div>
          ))}
        </div>

        <div className="button-row">
          <button type="button" className="primary" onClick={() => void submit()} disabled={creating}>
            {creating ? "Creating..." : "Create Tunnel(s)"}
          </button>
        </div>
      </div>

      <div className="subsection-title">Active Tunnels</div>
      {loading && tunnels.length === 0 ? <p className="muted">Loading...</p> : null}
      {!loading && tunnels.length === 0 ? <p className="muted">No active tunnels.</p> : null}
      {tunnels.length > 0 ? (
        <div className="tunnel-table-wrap">
          <table className="tunnel-table">
            <thead>
              <tr>
                <th>State</th>
                <th>Local</th>
                <th>Via (site / VM)</th>
                <th>Remote</th>
                <th>Conns</th>
                <th>Message</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tunnels.map((tunnel) => (
                <tr key={tunnel.id}>
                  <td>
                    <span className={`status${tunnel.state === "active" ? "" : " dirty"}`}>{tunnel.state}</span>
                  </td>
                  <td>
                    <code>
                      {tunnel.local_bind}:{tunnel.local_port}
                    </code>
                  </td>
                  <td>
                    {tunnel.site} / {tunnel.vm}
                    <div className="muted small-caption">
                      {tunnel.user}@{tunnel.host}:{tunnel.port}
                    </div>
                  </td>
                  <td>
                    <code>
                      {tunnel.remote_host}:{tunnel.remote_port}
                    </code>
                  </td>
                  <td>{tunnel.active_connections}</td>
                  <td className="muted">{tunnel.message}</td>
                  <td>
                    <button type="button" className="small-button danger" onClick={() => void close(tunnel.id)}>
                      Close
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
