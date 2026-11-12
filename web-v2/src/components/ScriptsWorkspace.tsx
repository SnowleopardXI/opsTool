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
import { useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";

import { saveScripts } from "../shared/api";
import type { ScriptsConfig, SharedScript } from "../shared/types";
import { showEnglishUiConfirm, showEnglishUiPrompt } from "../dialogs";
import { englishFixedContext as fixedContext } from "../resourceContext";

const SCRIPTS_CONTEXT = fixedContext("Developer Configuration", "Workspace: Shared Scripts");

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
    const id = await showEnglishUiPrompt("Shared Script ID", "", {
      placeholder: "Enter a unique script ID",
      context: SCRIPTS_CONTEXT,
    });
    if (!id?.trim()) return;
    if (draft.scripts.some((script) => script.id === id.trim())) {
      setMessage("This script ID already exists.");
      return;
    }
    const script = { id: id.trim(), name: id.trim(), body: "#!/usr/bin/env bash\n" };
    changeDraft({ scripts: [...draft.scripts, script] });
    setSelectedId(script.id);
  }

  async function remove() {
    if (saving) return;
    if (!selected || !(await showEnglishUiConfirm(`Delete shared script ${selected.name}?`, {
      danger: true,
      context: fixedContext("Developer Configuration", `Shared script: ${selected.name}`),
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
      setMessage("Shared scripts saved.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="scripts-workspace">
      <div className="page-heading">
        <div><span className="eyebrow">Developer Configuration</span><h1>Shared Scripts</h1><p>Manage shared shell scripts referenced by actions.</p></div>
        <div className="button-row"><button className="button" type="button" onClick={() => void create()} disabled={saving}>New Script</button><button className="button primary" type="button" onClick={() => void save()} disabled={saving || !dirty}>{saving ? "Saving..." : "Save All"}</button></div>
      </div>
      {message && <div className="notice">{message}</div>}
      <section className="panel scripts-grid">
        <aside className="script-list">
          {draft.scripts.map((script) => <button className={script.id === selectedId ? "active" : ""} type="button" key={script.id} onClick={() => setSelectedId(script.id)} disabled={saving}><strong>{script.name || script.id}</strong><small>{script.id}</small></button>)}
          {draft.scripts.length === 0 && <div className="empty-cell">No shared scripts yet</div>}
        </aside>
        <div className="script-editor">
          {selected ? <>
            <div className="form-grid two-columns"><label>Script ID<input value={selected.id} readOnly /></label><label>Display Name<input value={selected.name} disabled={saving} onChange={(event) => update({ name: event.target.value })} /></label></div>
            <CodeMirror value={selected.body} height="520px" theme={theme} editable={!saving} extensions={[StreamLanguage.define(shell)]} onChange={(body) => update({ body })} />
            <button className="button danger-text" type="button" onClick={() => void remove()} disabled={saving}>Delete Script</button>
          </> : <div className="empty-state">Select or create a shared script.</div>}
        </div>
      </section>
    </div>
  );
}
