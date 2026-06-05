import { useState } from "react";

import { downloadSftp, listSftp } from "../api";
import type { Selection, SftpEntry, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
}

export function SftpPanel({ config, selection }: Props) {
  const [path, setPath] = useState(".");
  const [entries, setEntries] = useState<SftpEntry[]>([]);
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const vm = selection.vm ?? Object.keys(config?.vms ?? {})[0];
  const canUse = Boolean(config && vm);

  async function browse(nextPath = path) {
    if (!config || !vm) return;
    setLoading(true);
    setMessage("");
    try {
      const result = await listSftp(config.site, vm, nextPath);
      setEntries(result);
      setPath(nextPath);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  async function download(entry: SftpEntry) {
    if (!config || !vm) return;
    setMessage("");
    try {
      const result = await downloadSftp(config.site, vm, entry.path);
      setMessage(`Downloaded to ${result.local_path} (${result.size} bytes)`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <section className="panel">
      <div className="panel-title">SFTP Download</div>
      <p className="muted">{canUse ? `VM: ${vm}` : "Select or create a VM first."}</p>
      <div className="path-row">
        <input value={path} onChange={(event) => setPath(event.target.value)} placeholder="/remote/path" />
        <button disabled={!canUse || loading} onClick={() => browse()}>
          Browse
        </button>
      </div>
      {message ? <p className="message">{message}</p> : null}
      <div className="file-list">
        {entries.map((entry) => (
          <div className="file-row" key={entry.path}>
            <button
              className="file-name"
              onClick={() => (entry.is_dir ? browse(entry.path) : undefined)}
              disabled={!entry.is_dir}
            >
              {entry.is_dir ? "[dir]" : "[file]"} {entry.name}
            </button>
            <span>{entry.size} bytes</span>
            <button disabled={entry.is_dir} onClick={() => download(entry)}>
              Download
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
