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
import { useEffect, useRef, useState, type PointerEvent } from "react";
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
  const drag = useRef<{ group: number; from: number; to: number; active: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [dragPosition, setDragPosition] = useState<{ group: number; from: number; to: number } | null>(null);
  useEffect(() => () => { if (drag.current) clearTimeout(drag.current.timer); }, []);
  function startDrag(event: PointerEvent<HTMLButtonElement>, group: number, from: number) {
    if (event.button !== 0 || saving) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const session = { group, from, to: from, active: false, timer: setTimeout(() => {
      session.active = true;
      setDragPosition({ group, from, to: from });
    }, 300) };
    drag.current = session;
  }
  function trackDrag(event: PointerEvent<HTMLButtonElement>) {
    const session = drag.current;
    if (!session?.active) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-link-index]");
    if (row && Number(row.dataset.linkGroup) === session.group) {
      session.to = Number(row.dataset.linkIndex);
      setDragPosition({ group: session.group, from: session.from, to: session.to });
    }
    const panel = dialog.current;
    if (panel) {
      const bounds = panel.getBoundingClientRect();
      if (event.clientY < bounds.top + 60) panel.scrollTop -= 16;
      if (event.clientY > bounds.bottom - 60) panel.scrollTop += 16;
    }
  }
  function moveLink(groupIndex: number, from: number, to: number) {
    setDraft((current) => current.map((group, index) => {
      if (index !== groupIndex || to < 0 || to >= group.links.length || from === to) return group;
      const links = [...group.links];
      links.splice(to, 0, links.splice(from, 1)[0]);
      return { ...group, links };
    }));
  }
  function finishDrag(commit: boolean) {
    const session = drag.current;
    if (!session) return;
    clearTimeout(session.timer);
    if (commit && session.active) moveLink(session.group, session.from, session.to);
    drag.current = null;
    setDragPosition(null);
  }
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
          {group.links.map((link, linkIndex) => editing ? <div className={`site-link-row${dragPosition?.group === index && dragPosition.from === linkIndex ? " site-link-dragging" : ""}${dragPosition?.group === index && dragPosition.to === linkIndex && dragPosition.from !== linkIndex ? " site-link-drop-target" : ""}`} key={linkIndex} data-link-group={index} data-link-index={linkIndex}>
            <input aria-label="链接名称" maxLength={100} value={link.name} placeholder="链接名称" onChange={(e) => changeGroup(index, { ...group, links: group.links.map((l, i) => i === linkIndex ? { ...l, name: e.target.value } : l) })} />
            <input aria-label="链接 URL" maxLength={2048} type="url" value={link.url} placeholder="https://example.com" onChange={(e) => changeGroup(index, { ...group, links: group.links.map((l, i) => i === linkIndex ? { ...l, url: e.target.value } : l) })} />
            <button className="button danger-text" onClick={() => changeGroup(index, { ...group, links: group.links.filter((_, i) => i !== linkIndex) })}>删除</button>
            <button className="button site-link-drag-handle" type="button" aria-label={`调整链接 ${link.name || linkIndex + 1} 的顺序`} title="长按拖动排序，也可使用上下方向键"
              onPointerDown={(event) => startDrag(event, index, linkIndex)} onPointerMove={trackDrag}
              onPointerUp={() => finishDrag(true)} onPointerCancel={() => finishDrag(false)} onLostPointerCapture={() => finishDrag(false)}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                  event.preventDefault();
                  moveLink(index, linkIndex, linkIndex + (event.key === "ArrowUp" ? -1 : 1));
                }
              }}>⠿</button>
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
