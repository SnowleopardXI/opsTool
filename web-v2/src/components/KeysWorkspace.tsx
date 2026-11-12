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
import { useEffect, useState, type FormEvent } from "react";
import {
  deleteGlobalKey,
  getGlobalKeyDetails,
  getGlobalKeys,
  renameGlobalKey,
  uploadGlobalKey,
  type GlobalKey,
} from "../shared/api";
import { showEnglishUiAlert, showEnglishUiConfirm, showEnglishUiPrompt } from "../dialogs";
import { englishFixedContext as fixedContext } from "../resourceContext";

export function KeysWorkspace({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [keys, setKeys] = useState<GlobalKey[]>([]);
  const [alias, setAlias] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [generation, setGeneration] = useState(0);
  const busy = Boolean(busyAction);
  useEffect(() => {
    let active = true;
    getGlobalKeys().then((value) => { if (active) setKeys(value); }).catch((err) => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, []);
  useEffect(() => { onDirtyChange(Boolean(alias || file || passphrase)); }, [alias, file, passphrase, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || !alias.trim() || busy) return;
    setError(""); setNotice(""); setBusyAction("upload");
    try {
      if (file.size > 131072) throw new Error("Key files must not exceed 128 KB.");
      const saved = await uploadGlobalKey(alias.trim(), await file.text(), passphrase);
      setKeys((current) => [...current, saved]);
      setNotice(`Key "${saved.alias}" converted and saved. It is now available for VMs.`);
      setAlias(""); setFile(null); setPassphrase(""); setGeneration((value) => value + 1);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function editAlias(key: GlobalKey) {
    if (busy) return;
    const nextAlias = await showEnglishUiPrompt("Enter a new key alias. All VM references will be updated.", key.alias, {
      context: fixedContext("Global Keys", `Key: ${key.alias}`),
      title: "Edit Key Alias",
      confirmLabel: "Save",
    });
    if (nextAlias === null) return;
    const normalized = nextAlias.trim();
    if (!normalized) {
      setError("Key alias must not be empty.");
      return;
    }
    if (normalized.length > 100 || /[\/\\\x00-\x1f]/.test(normalized)) {
      setError("Key alias must be at most 100 characters and cannot contain slashes or control characters.");
      return;
    }
    if (normalized === key.alias) return;
    setError(""); setNotice(""); setBusyAction(`rename:${key.alias}`);
    try {
      const saved = await renameGlobalKey(key.alias, normalized);
      setKeys((current) => current.map((item) => item.alias === key.alias ? saved : item));
      setNotice(`Key alias changed from "${key.alias}" to "${saved.alias}". VM references updated.`);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function showDetails(key: GlobalKey) {
    if (busy) return;
    setError(""); setNotice(""); setBusyAction(`details:${key.alias}`);
    try {
      const details = await getGlobalKeyDetails(key.alias);
      const message = details.usages.length === 0
        ? "No VMs use this key."
        : `${details.usages.length} references:\n\n${details.usages.map((usage) =>
          `${usage.site} / ${usage.vm} (${usage.field === "key_ref" ? "OpenSSH key" : "PuTTY key"})`
        ).join("\n")}`;
      await showEnglishUiAlert(message, {
        adaptiveSize: true,
        context: fixedContext("Global Keys", `Key: ${key.alias}`),
        title: "Key Usage Details",
      });
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function remove(key: GlobalKey) {
    if (busy || !(await showEnglishUiConfirm("Delete this key? This cannot be undone. Keys still used by VMs cannot be deleted.", {
      adaptiveSize: true,
      context: fixedContext("Global Keys", `Key: ${key.alias}`),
      title: "Delete Global Key",
      confirmLabel: "Delete Key",
      danger: true,
    }))) return;
    setError(""); setNotice(""); setBusyAction(`delete:${key.alias}`);
    try {
      await deleteGlobalKey(key.alias);
      setKeys((current) => current.filter((item) => item.alias !== key.alias));
      setNotice(`Key "${key.alias}" deleted.`);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  return <section className="panel keys-workspace">
    <div className="panel-heading"><div><h2>Global Keys</h2><p>Upload private keys with unique aliases for use by VMs.</p></div></div>
    <form className="form-grid two-columns vm-editor-fields" onSubmit={(event) => void submit(event)}>
      <label>Key Alias<input required maxLength={100} value={alias} disabled={busy} onChange={(event) => setAlias(event.target.value)} placeholder="e.g. production-ops" /></label>
      <label>Private Key File<input key={generation} required type="file" disabled={busy} onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      <label>Passphrase (required for encrypted keys)<input type="password" autoComplete="new-password" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} /></label>
      <p className="full-width muted-text">Supports OpenSSH, PEM, and Base64 private keys. Keys are validated, converted to OpenSSH, and stored as Base64 in the global JSON file. Encrypted keys remain encrypted; enter the same passphrase in the VM password field.</p>
      <button className="button primary full-width" disabled={busy || !file || !alias.trim()}>{busy ? "Converting…" : "Upload, Convert and Save"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <table className="data-table"><thead><tr><th>Alias</th><th>Format</th><th className="actions-column">Actions</th></tr></thead><tbody>
      {keys.map((key) => <tr key={key.alias}>
        <td>{key.alias}</td>
        <td>{key.format === "openssh" ? "OpenSSH" : "PuTTY"}</td>
        <td><div className="row-actions">
          <button className="button table-action-button" type="button" disabled={busy} onClick={() => void showDetails(key)}>{busyAction === `details:${key.alias}` ? "Loading…" : "Details"}</button>
          <button className="button table-action-button" type="button" disabled={busy} onClick={() => void editAlias(key)}>{busyAction === `rename:${key.alias}` ? "Saving…" : "Edit Alias"}</button>
          <button className="button table-action-button danger-text" type="button" disabled={busy} onClick={() => void remove(key)}>{busyAction === `delete:${key.alias}` ? "Deleting…" : "Delete"}</button>
        </div></td>
      </tr>)}
      {keys.length === 0 && <tr><td colSpan={3}>No global keys yet. Upload a key to get started.</td></tr>}
    </tbody></table>
  </section>;
}
