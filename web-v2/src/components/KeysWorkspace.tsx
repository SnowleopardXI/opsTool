import { useEffect, useState, type FormEvent } from "react";
import {
  deleteGlobalKey,
  getGlobalKeyDetails,
  getGlobalKeys,
  renameGlobalKey,
  uploadGlobalKey,
  type GlobalKey,
} from "../shared/api";
import { showUiAlert, showUiConfirm, showUiPrompt } from "../dialogs";
import { fixedContext } from "../resourceContext";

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
      if (file.size > 131072) throw new Error("密钥文件不能超过 128 KB。");
      const saved = await uploadGlobalKey(alias.trim(), await file.text(), passphrase);
      setKeys((current) => [...current, saved]);
      setNotice(`密钥“${saved.alias}”已转换并保存，现在可在 VM 中选择。`);
      setAlias(""); setFile(null); setPassphrase(""); setGeneration((value) => value + 1);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function editAlias(key: GlobalKey) {
    if (busy) return;
    const nextAlias = await showUiPrompt("请输入新的密钥别名。重命名后，所有 VM 中的密钥引用会同步更新。", key.alias, {
      context: fixedContext("全局密钥", `密钥：${key.alias}`),
      title: "编辑密钥别名",
      confirmLabel: "保存",
    });
    if (nextAlias === null) return;
    const normalized = nextAlias.trim();
    if (!normalized) {
      setError("密钥别名不能为空。");
      return;
    }
    if (normalized.length > 100 || /[\/\\\x00-\x1f]/.test(normalized)) {
      setError("密钥别名不能超过 100 个字符，且不能包含斜杠或控制字符。");
      return;
    }
    if (normalized === key.alias) return;
    setError(""); setNotice(""); setBusyAction(`rename:${key.alias}`);
    try {
      const saved = await renameGlobalKey(key.alias, normalized);
      setKeys((current) => current.map((item) => item.alias === key.alias ? saved : item));
      setNotice(`密钥别名已从“${key.alias}”更新为“${saved.alias}”，VM 引用已同步。`);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function showDetails(key: GlobalKey) {
    if (busy) return;
    setError(""); setNotice(""); setBusyAction(`details:${key.alias}`);
    try {
      const details = await getGlobalKeyDetails(key.alias);
      const message = details.usages.length === 0
        ? "当前没有 VM 使用该密钥。"
        : `共有 ${details.usages.length} 个引用：\n\n${details.usages.map((usage) =>
          `${usage.site} / ${usage.vm}（${usage.field === "key_ref" ? "OpenSSH 密钥" : "PuTTY 密钥"}）`
        ).join("\n")}`;
      await showUiAlert(message, {
        adaptiveSize: true,
        context: fixedContext("全局密钥", `密钥：${key.alias}`),
        title: "密钥使用详情",
      });
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
  }

  async function remove(key: GlobalKey) {
    if (busy || !(await showUiConfirm("确认删除该密钥？此操作无法撤销；仍被 VM 使用的密钥不会被删除。", {
      adaptiveSize: true,
      context: fixedContext("全局密钥", `密钥：${key.alias}`),
      title: "删除全局密钥",
      confirmLabel: "删除密钥",
      danger: true,
    }))) return;
    setError(""); setNotice(""); setBusyAction(`delete:${key.alias}`);
    try {
      await deleteGlobalKey(key.alias);
      setKeys((current) => current.filter((item) => item.alias !== key.alias));
      setNotice(`密钥“${key.alias}”已删除。`);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusyAction(""); }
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
    <table className="data-table"><thead><tr><th>别名</th><th>格式</th><th className="actions-column">操作</th></tr></thead><tbody>
      {keys.map((key) => <tr key={key.alias}>
        <td>{key.alias}</td>
        <td>{key.format === "openssh" ? "OpenSSH" : "PuTTY"}</td>
        <td><div className="row-actions">
          <button className="button table-action-button" type="button" disabled={busy} onClick={() => void showDetails(key)}>{busyAction === `details:${key.alias}` ? "加载中…" : "详情"}</button>
          <button className="button table-action-button" type="button" disabled={busy} onClick={() => void editAlias(key)}>{busyAction === `rename:${key.alias}` ? "保存中…" : "编辑别名"}</button>
          <button className="button table-action-button danger-text" type="button" disabled={busy} onClick={() => void remove(key)}>{busyAction === `delete:${key.alias}` ? "删除中…" : "删除"}</button>
        </div></td>
      </tr>)}
      {keys.length === 0 && <tr><td colSpan={3}>暂无全局密钥，请先上传。</td></tr>}
    </tbody></table>
  </section>;
}
