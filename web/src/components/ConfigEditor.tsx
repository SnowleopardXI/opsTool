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
import { useState } from "react";

import {
  getActionScript,
  getActionScriptId,
  getActionVariables,
  isSharedAction,
  withActionScript,
  withActionScriptId,
  withActionVariables,
} from "../actionConfig";
import { showAlert, showPrompt } from "./Dialog";
import { Pill } from "./Pill";
import { ShellScriptEditor } from "./ShellScriptEditor";
import type { Selection, SharedScript, SiteConfig, VMConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  scripts?: SharedScript[];
  dirty: boolean;
  onCreateSite: () => void;
  onChange: (config: SiteConfig) => void;
  onSave: () => void;
  onReload: () => void;
  theme?: "light" | "dark";
}

export function ConfigEditor({
  config,
  selection,
  scripts = [],
  dirty,
  onCreateSite,
  onChange,
  onSave,
  onReload,
  theme = "light",
}: Props) {
  const [keyUploading, setKeyUploading] = useState(false);

  if (!config) {
    return (
      <section className="panel">
        <div className="panel-title">Config</div>
        <p className="muted">Select a site or create a new one.</p>
        <button onClick={onCreateSite}>New Site</button>
      </section>
    );
  }

  const currentConfig: SiteConfig = config;
  const selectedVm = selection.vm ? currentConfig.vms[selection.vm] : undefined;
  const selectedService =
    selectedVm && selection.service ? selectedVm.services[selection.service] : undefined;
  const selectedAction =
    selectedService && selection.action ? selectedService.actions[selection.action] : undefined;

  function update(next: SiteConfig) {
    onChange({ ...next, vms: { ...next.vms } });
  }

  function updateVm(field: keyof VMConfig, value: string | number) {
    if (!selection.vm || !selectedVm) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: { ...selectedVm, [field]: value },
      },
    });
  }

  async function uploadVmKey(file: File | undefined) {
    if (!file) return;
    setKeyUploading(true);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const chunkSize = 0x8000;
      for (let index = 0; index < bytes.length; index += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
      }
      updateVm("key", btoa(binary));
    } finally {
      setKeyUploading(false);
    }
  }

  function updateServiceLocation(value: string) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: { ...selectedService, location: value },
          },
        },
      },
    });
  }

  function updateServiceUseSudo(value: boolean) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: { ...selectedService, use_sudo: value },
          },
        },
      },
    });
  }

  function updateAction(value: string) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService || !selection.action) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: {
                ...selectedService.actions,
                [selection.action]: withActionScript(selectedAction, value),
              },
            },
          },
        },
      },
    });
  }

  function updateActionSource(mode: "inline" | "shared") {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService || !selection.action) return;
    const nextAction =
      mode === "shared"
        ? withActionScriptId(selectedAction, getActionScriptId(selectedAction) || scripts[0]?.id || "")
        : withActionScript(selectedAction, getActionScript(selectedAction));
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: {
                ...selectedService.actions,
                [selection.action]: nextAction,
              },
            },
          },
        },
      },
    });
  }

  function updateActionScriptRef(scriptId: string) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService || !selection.action) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: {
                ...selectedService.actions,
                [selection.action]: withActionScriptId(selectedAction, scriptId),
              },
            },
          },
        },
      },
    });
  }

  function updateActionVariables(variables: Record<string, string>) {
    if (!selection.vm || !selectedVm || !selection.service || !selectedService || !selection.action) return;
    update({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: {
                ...selectedService.actions,
                [selection.action]: withActionVariables(selectedAction, variables),
              },
            },
          },
        },
      },
    });
  }

  async function addActionVariable() {
    const name = await showPrompt("Variable name");
    if (!name) return;
    const variables = getActionVariables(selectedAction);
    if (variables[name] !== undefined) {
      void showAlert(`Variable "${name}" already exists.`);
      return;
    }
    updateActionVariables({ ...variables, [name]: "" });
  }

  async function renameActionVariable(oldName: string) {
    const newName = await showPrompt("New variable name", oldName);
    if (!newName || newName === oldName) return;
    const variables = getActionVariables(selectedAction);
    if (variables[newName] !== undefined) {
      void showAlert(`Variable "${newName}" already exists.`);
      return;
    }
    const { [oldName]: value, ...remaining } = variables;
    updateActionVariables({ ...remaining, [newName]: value });
  }

  function updateActionVariableDefault(name: string, value: string) {
    updateActionVariables({ ...getActionVariables(selectedAction), [name]: value });
  }

  function deleteActionVariable(name: string) {
    const variables = getActionVariables(selectedAction);
    const { [name]: _deleted, ...remaining } = variables;
    updateActionVariables(remaining);
  }

  return (
    <section className="panel">
      <div className="panel-title">
        Config
        <Pill announce tone={dirty ? "warning" : "success"}>
          {dirty ? "Unsaved" : "Saved"}
        </Pill>
      </div>
      <div className="button-row">
        <button onClick={onCreateSite}>New Site</button>
        <button className="primary" onClick={onSave} disabled={!dirty}>
          Save JSON
        </button>
        <button onClick={onReload}>Reload JSON</button>
      </div>

      <div className="form-grid">
        <label>
          Site
          <input value={currentConfig.site} readOnly />
        </label>
        {selectedVm ? (
          <>
            <label>
              VM IP
              <input value={selectedVm.ip} onChange={(event) => updateVm("ip", event.target.value)} />
            </label>
            <label>
              SSH Port
              <input
                type="number"
                value={selectedVm.port}
                onChange={(event) => updateVm("port", Number(event.target.value))}
              />
            </label>
            <label>
              SSH User
              <input value={selectedVm.user} onChange={(event) => updateVm("user", event.target.value)} />
            </label>
            <label>
              Password
              <input
                type="password"
                value={selectedVm.password ?? ""}
                onChange={(event) => updateVm("password", event.target.value)}
              />
            </label>
            <label className="full-width">
              SSH Key
              <div className="key-upload-row">
                <Pill announce loading={keyUploading} tone={keyUploading ? "info" : selectedVm.key ? "success" : "neutral"}>
                  {keyUploading ? "Reading key…" : selectedVm.key ? "Configured" : "Not Configured"}
                </Pill>
                <input
                  disabled={keyUploading}
                  type="file"
                  onChange={(event) => {
                    void uploadVmKey(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
                <button type="button" onClick={() => updateVm("key", "")} disabled={!selectedVm.key || keyUploading}>
                  Clear Key
                </button>
              </div>
            </label>
          </>
        ) : null}
        {selectedService ? (
          <>
            <label className="full-width">
              Service Location
              <input value={selectedService.location} onChange={(event) => updateServiceLocation(event.target.value)} />
            </label>
            <label className="checkbox-label full-width">
              <input
                type="checkbox"
                checked={Boolean(selectedService.use_sudo)}
                onChange={(event) => updateServiceUseSudo(event.target.checked)}
              />
              Use sudo for remote file saves
            </label>
          </>
        ) : null}
        {selectedService && selection.action ? (
          <>
            <label>
              Script Source
              <select
                value={isSharedAction(selectedAction) ? "shared" : "inline"}
                onChange={(event) => updateActionSource(event.target.value === "shared" ? "shared" : "inline")}
              >
                <option value="inline">Inline</option>
                <option value="shared">Shared Script</option>
              </select>
            </label>
            {isSharedAction(selectedAction) ? (
              <label className="full-width">
                Shared Script
                <select value={getActionScriptId(selectedAction)} onChange={(event) => updateActionScriptRef(event.target.value)}>
                  <option value="">Select shared script...</option>
                  {scripts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.id})
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="full-width">
                Bash Action
                <ShellScriptEditor
                  value={getActionScript(selectedAction)}
                  onChange={updateAction}
                  placeholder="Use {{variableName}} placeholders to inject action variables."
                  minHeight="190px"
                  theme={theme}
                />
              </label>
            )}
          </>
        ) : null}
        {selectedService && selection.action ? (
          <div className="full-width variable-editor">
            <div className="subsection-title">
              Action Variables
              <button type="button" className="small-button" onClick={addActionVariable}>
                + Variable
              </button>
            </div>
            <p className="muted">Use variables in scripts with placeholders like {"{{version}}"}.</p>
            <div className="variable-list">
              {Object.entries(getActionVariables(selectedAction)).map(([name, value]) => (
                <div className="variable-row" key={name}>
                  <button type="button" className="variable-name" onClick={() => renameActionVariable(name)}>
                    {name}
                  </button>
                  <input
                    value={value}
                    onChange={(event) => updateActionVariableDefault(name, event.target.value)}
                    placeholder="Default value"
                  />
                  <button type="button" className="small-button danger" onClick={() => deleteActionVariable(name)}>
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
