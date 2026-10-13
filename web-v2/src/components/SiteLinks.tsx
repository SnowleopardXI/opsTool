import { useEffect, useRef, useState } from "react";
import type { SiteLinkGroup } from "../shared/types";

export function SiteLinks({ site, groups, editable, onSave }: {
  site: string; groups: SiteLinkGroup[]; editable: boolean;
  onSave: (groups: SiteLinkGroup[]) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<SiteLinkGroup[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => { dialog.current?.close(); }, [site]);
  function changeGroup(index: number, group: SiteLinkGroup) {
    setDraft(draft.map((value, i) => i === index ? group : value));
  }
  function moveGroup(index: number, direction: -1 | 1) {
    setDraft((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  async function save() {
    setSaving(true); setError("");
    try { await onSave(draft); setEditing(false); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSaving(false); }
  }
  return <>
    <button className="button" type="button" onClick={() => { setDraft(structuredClone(groups)); setEditing(false); setError(""); dialog.current?.showModal(); }}>常用链接</button>
    <dialog ref={dialog} className="site-links-dialog" aria-labelledby="site-links-title" onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <div className="vm-editor-heading"><h2 id="site-links-title">{site} · 常用链接</h2><div className="button-row">
        {editable && !editing && <button className="button" onClick={() => setEditing(true)}>管理链接</button>}
        <button className="button" disabled={saving} onClick={() => dialog.current?.close()}>关闭</button>
      </div></div>
      {error && <p role="alert" className="danger-copy">{error}</p>}
      <fieldset disabled={saving} className="site-links-content">
        {(editing ? draft : groups).map((group, index) => <section className="panel site-link-group" key={index}>
          {editing ? <div className="button-row">
            <label>分组名称 <input aria-label="分组名称" maxLength={100} required value={group.name} placeholder="分组名称" onChange={(e) => changeGroup(index, { ...group, name: e.target.value })} /></label>
            <button className="button" type="button" disabled={index === 0} aria-label={`上移分组 ${group.name}`} onClick={() => moveGroup(index, -1)}>上移</button>
            <button className="button" type="button" disabled={index === draft.length - 1} aria-label={`下移分组 ${group.name}`} onClick={() => moveGroup(index, 1)}>下移</button>
            <button className="button danger-text" onClick={() => setDraft(draft.filter((_, i) => i !== index))}>删除分组及链接</button>
          </div> : <h3>{group.name}</h3>}
          {group.links.map((link, linkIndex) => editing ? <div className="site-link-row" key={linkIndex}>
            <input aria-label="链接名称" maxLength={100} value={link.name} placeholder="链接名称" onChange={(e) => changeGroup(index, { ...group, links: group.links.map((l, i) => i === linkIndex ? { ...l, name: e.target.value } : l) })} />
            <input aria-label="链接 URL" maxLength={2048} type="url" value={link.url} placeholder="https://example.com" onChange={(e) => changeGroup(index, { ...group, links: group.links.map((l, i) => i === linkIndex ? { ...l, url: e.target.value } : l) })} />
            <button className="button danger-text" onClick={() => changeGroup(index, { ...group, links: group.links.filter((_, i) => i !== linkIndex) })}>删除</button>
          </div> : <div className="site-link-row" key={linkIndex}>{/^https?:\/\//i.test(link.url) && <a href={link.url} target="_blank" rel="noopener noreferrer">{link.name} ↗</a>}<small>{link.url}</small></div>)}
          {editing && <button className="button site-link-add" onClick={() => changeGroup(index, { ...group, links: [...group.links, { name: "", url: "" }] })}>添加链接</button>}
          {!editing && group.links.length === 0 && <p>暂无链接</p>}
        </section>)}
        {(editing ? draft : groups).length === 0 && <p>暂无链接分组{editable ? "，点击管理链接开始添加。" : "。"}</p>}
        {editing && <div className="button-row"><button className="button" onClick={() => setDraft([...draft, { name: "新分组", links: [] }])}>添加分组</button><button className="button primary" onClick={() => void save()}>{saving ? "保存中…" : "保存"}</button><button className="button" onClick={() => { setDraft(structuredClone(groups)); setEditing(false); setError(""); }}>取消</button></div>}
      </fieldset>
    </dialog>
  </>;
}
