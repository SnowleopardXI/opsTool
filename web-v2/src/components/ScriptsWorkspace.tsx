import { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";

import { saveScripts } from "../shared/api";
import type { ScriptsConfig, SharedScript } from "../shared/types";
import { showUiConfirm, showUiPrompt } from "../dialogs";
import { fixedContext } from "../resourceContext";

const SCRIPTS_CONTEXT = fixedContext("开发配置", "工作区：共享脚本");

interface ScriptsWorkspaceProps {
  scriptsConfig: ScriptsConfig;
  onChange: (scripts: ScriptsConfig) => void;
  onDirtyChange: (dirty: boolean) => void;
  theme: "light" | "dark";
}

export function ScriptsWorkspace({ scriptsConfig, onChange, onDirtyChange, theme }: ScriptsWorkspaceProps) {
  const [draft, setDraft] = useState(scriptsConfig);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState(scriptsConfig.scripts[0]?.id ?? "");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = useMemo(
    () => draft.scripts.find((script) => script.id === selectedId),
    [draft.scripts, selectedId],
  );

  useEffect(() => {
    if (dirty) return;
    setDraft(scriptsConfig);
    if (!scriptsConfig.scripts.some((script) => script.id === selectedId)) {
      setSelectedId(scriptsConfig.scripts[0]?.id ?? "");
    }
  }, [dirty, scriptsConfig, selectedId]);

  function changeDraft(next: ScriptsConfig) {
    if (saving) return;
    setDraft(next);
    setDirty(true);
    onDirtyChange(true);
  }

  function update(patch: Partial<SharedScript>) {
    changeDraft({
      scripts: draft.scripts.map((script) => script.id === selectedId ? { ...script, ...patch } : script),
    });
  }

  async function create() {
    if (saving) return;
    const id = await showUiPrompt("共享脚本 ID", "", {
      placeholder: "请输入唯一脚本 ID",
      context: SCRIPTS_CONTEXT,
    });
    if (!id?.trim()) return;
    if (draft.scripts.some((script) => script.id === id.trim())) {
      setMessage("该脚本 ID 已存在。");
      return;
    }
    const script = { id: id.trim(), name: id.trim(), body: "#!/usr/bin/env bash\n" };
    changeDraft({ scripts: [...draft.scripts, script] });
    setSelectedId(script.id);
  }

  async function remove() {
    if (saving) return;
    if (!selected || !(await showUiConfirm(`确认删除共享脚本 ${selected.name}？`, {
      danger: true,
      context: fixedContext("开发配置", `共享脚本：${selected.name}`),
    }))) return;
    const next = draft.scripts.filter((script) => script.id !== selected.id);
    changeDraft({ scripts: next });
    setSelectedId(next[0]?.id ?? "");
  }

  async function save() {
    setSaving(true);
    setMessage("");
    try {
      const saved = await saveScripts(draft);
      setDraft(saved);
      setDirty(false);
      onChange(saved);
      onDirtyChange(false);
      setMessage("共享脚本已保存。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="scripts-workspace">
      <div className="page-heading">
        <div><span className="eyebrow">Developer Configuration</span><h1>共享脚本</h1><p>维护现有动作可引用的共享 Shell 脚本。</p></div>
        <div className="button-row"><button className="button" type="button" onClick={() => void create()} disabled={saving}>新建脚本</button><button className="button primary" type="button" onClick={() => void save()} disabled={saving || !dirty}>{saving ? "保存中..." : "保存全部"}</button></div>
      </div>
      {message && <div className="notice">{message}</div>}
      <section className="panel scripts-grid">
        <aside className="script-list">
          {draft.scripts.map((script) => <button className={script.id === selectedId ? "active" : ""} type="button" key={script.id} onClick={() => setSelectedId(script.id)} disabled={saving}><strong>{script.name || script.id}</strong><small>{script.id}</small></button>)}
          {draft.scripts.length === 0 && <div className="empty-cell">暂无共享脚本</div>}
        </aside>
        <div className="script-editor">
          {selected ? <>
            <div className="form-grid two-columns"><label>脚本 ID<input value={selected.id} readOnly /></label><label>显示名称<input value={selected.name} disabled={saving} onChange={(event) => update({ name: event.target.value })} /></label></div>
            <CodeMirror value={selected.body} height="520px" theme={theme} editable={!saving} extensions={[StreamLanguage.define(shell)]} onChange={(body) => update({ body })} />
            <button className="button danger-text" type="button" onClick={() => void remove()} disabled={saving}>删除脚本</button>
          </> : <div className="empty-state">选择或新建一个共享脚本。</div>}
        </div>
      </section>
    </div>
  );
}
