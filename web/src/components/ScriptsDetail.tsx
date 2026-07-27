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
import { useMemo, useState } from "react";

import { showAlert, showConfirm, showPrompt } from "./Dialog";
import { ShellScriptEditor } from "./ShellScriptEditor";
import { Pill } from "./Pill";
import type { SharedScript } from "../types";

interface Props {
  scripts: SharedScript[];
  devMode: boolean;
  dirty: boolean;
  onChange: (scripts: SharedScript[]) => void;
  onSave: () => void;
  theme?: "light" | "dark";
}

export function ScriptsDetail({ scripts, devMode, dirty, onChange, onSave, theme = "light" }: Props) {
  const [selectedId, setSelectedId] = useState<string>(scripts[0]?.id ?? "");

  const selectedScript = useMemo(() => scripts.find((item) => item.id === selectedId), [scripts, selectedId]);

  async function createScript() {
    if (!devMode) return;
    const id = await showPrompt("Script id");
    if (!id) return;
    if (scripts.some((item) => item.id === id)) {
      void showAlert(`Script id "${id}" already exists.`);
      return;
    }
    const name = (await showPrompt("Script name", id)) || id;
    const next = [...scripts, { id, name, body: "echo hello" }];
    onChange(next);
    setSelectedId(id);
  }

  async function renameScriptId() {
    if (!devMode || !selectedScript) return;
    const nextId = await showPrompt("New script id", selectedScript.id);
    if (!nextId || nextId === selectedScript.id) return;
    if (scripts.some((item) => item.id === nextId)) {
      void showAlert(`Script id "${nextId}" already exists.`);
      return;
    }
    onChange(scripts.map((item) => (item.id === selectedScript.id ? { ...item, id: nextId } : item)));
    setSelectedId(nextId);
  }

  async function deleteScript() {
    if (!devMode || !selectedScript) return;
    if (!(await showConfirm(`Delete shared script "${selectedScript.name}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    const next = scripts.filter((item) => item.id !== selectedScript.id);
    onChange(next);
    setSelectedId(next[0]?.id ?? "");
  }

  function updateSelected(patch: Partial<SharedScript>) {
    if (!selectedScript) return;
    onChange(scripts.map((item) => (item.id === selectedScript.id ? { ...item, ...patch } : item)));
  }

  return (
    <section className="panel scripts-detail-panel">
      <div className="panel-title">
        Shared Scripts
        <div className="title-actions">
          <Pill announce tone={dirty ? "warning" : "success"}>
            {dirty ? "Unsaved" : "Saved"}
          </Pill>
          {devMode ? (
            <>
              <button type="button" className="small-button" onClick={createScript}>
                + Script
              </button>
              <button type="button" className="small-button primary-lite" onClick={onSave} disabled={!dirty}>
                Save Scripts
              </button>
            </>
          ) : null}
        </div>
      </div>

      <div className="scripts-layout">
        <aside className="scripts-list" role="listbox" aria-label="Shared scripts">
          {scripts.length > 0 ? (
            scripts.map((script) => (
              <button
                type="button"
                key={script.id}
                className={script.id === selectedId ? "script-item active" : "script-item"}
                onClick={() => setSelectedId(script.id)}
              >
                <strong>{script.name || script.id}</strong>
                <small>{script.id}</small>
              </button>
            ))
          ) : (
            <p className="muted">No shared scripts yet.</p>
          )}
        </aside>

        <div className="scripts-editor">
          {selectedScript ? (
            <>
              <div className="form-grid">
                <label>
                  Script ID
                  <div className="inline-editor-row">
                    <input value={selectedScript.id} readOnly />
                    {devMode ? (
                      <button type="button" className="small-button" onClick={renameScriptId}>
                        Rename ID
                      </button>
                    ) : null}
                  </div>
                </label>
                <label>
                  Script Name
                  <input
                    value={selectedScript.name}
                    onChange={(event) => updateSelected({ name: event.target.value })}
                    readOnly={!devMode}
                  />
                </label>
              </div>

              <label>
                Shell Script Body
                <ShellScriptEditor
                  value={selectedScript.body}
                  onChange={(body) => updateSelected({ body })}
                  readOnly={!devMode}
                  placeholder="#!/usr/bin/env bash"
                  minHeight="420px"
                  theme={theme}
                />
              </label>

              {devMode ? (
                <div className="button-row">
                  <button type="button" className="small-button danger" onClick={deleteScript}>
                    Delete Script
                  </button>
                </div>
              ) : null}
            </>
          ) : (
            <p className="muted">Select a script from the list.</p>
          )}
        </div>
      </div>
    </section>
  );
}
