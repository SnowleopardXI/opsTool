import { useEffect, useState, type FormEvent } from "react";
import { getGlobalKeys, uploadGlobalKey, type GlobalKey } from "../shared/api";

export function KeysWorkspace({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [keys, setKeys] = useState<GlobalKey[]>([]);
  const [alias, setAlias] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [generation, setGeneration] = useState(0);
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
    setError(""); setNotice(""); setBusy(true);
    try {
      if (file.size > 131072) throw new Error("密钥文件不能超过 128 KB。");
      const saved = await uploadGlobalKey(alias.trim(), await file.text(), passphrase);
      setKeys((current) => [...current, saved]);
      setNotice(`密钥“${saved.alias}”已转换并保存，现在可在 VM 中选择。`);
      setAlias(""); setFile(null); setPassphrase(""); setGeneration((value) => value + 1);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  return <section className="panel keys-workspace">
    <div className="panel-heading"><div><h2>全局密钥</h2><p>上传私钥并设置唯一别名，供 VM 统一选择。</p></div></div>
    <form className="form-grid two-columns vm-editor-fields" onSubmit={(event) => void submit(event)}>
      <label>密钥别名<input required maxLength={100} value={alias} disabled={busy} onChange={(event) => setAlias(event.target.value)} placeholder="例如：生产环境运维" /></label>
      <label>私钥文件<input key={generation} required type="file" disabled={busy} onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></label>
      <label>私钥口令（加密文件必填）<input type="password" autoComplete="new-password" value={passphrase} disabled={busy} onChange={(event) => setPassphrase(event.target.value)} /></label>
      <p className="full-width muted-text">支持 OpenSSH、PEM 和 Base64 私钥，验证后转换为 OpenSSH，并以 Base64 存入全局 JSON。加密私钥保持加密；使用时在 VM 密码栏输入相同口令。</p>
      <button className="button primary full-width" disabled={busy || !file || !alias.trim()}>{busy ? "正在转换…" : "上传、转换并保存"}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <table className="data-table"><thead><tr><th>别名</th><th>格式</th></tr></thead><tbody>
      {keys.map((key) => <tr key={key.alias}><td>{key.alias}</td><td>{key.format === "openssh" ? "OpenSSH" : "PuTTY"}</td></tr>)}
      {keys.length === 0 && <tr><td colSpan={2}>暂无全局密钥，请先上传。</td></tr>}
    </tbody></table>
  </section>;
}
