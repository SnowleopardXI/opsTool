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
import { useEffect, useState } from "react";

import {
  actionVariableValuesKey,
  getActionScript,
  getActionScriptId,
  getActionVariables,
  isSharedAction,
  resolveActionVariableValues,
  withActionScript,
  withActionScriptId,
  withActionVariables,
} from "../actionConfig";
import { showAlert, showConfirm, showPrompt } from "./Dialog";
import { ShellScriptEditor } from "./ShellScriptEditor";
import type { HealthCheckConfig, Selection, SharedScript, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  selection: Selection;
  scripts: SharedScript[];
  devMode: boolean;
  actionVariableValues: Record<string, Record<string, string>>;
  onChange: (config: SiteConfig) => void;
  onChangeActionVariableValue: (selection: Selection, name: string, value: string) => void;
  onInitializeActionVariableValues: (selection: Selection, defaults: Record<string, string>) => void;
  onSelectAction: (selection: Selection) => void;
  onRenameService: (vmName: string, oldName: string, newName: string) => void;
  onDeleteService: (vmName: string, serviceName: string) => void;
  theme?: "light" | "dark";
}

export function ServiceDetail({
  config,
  selection,
  scripts,
  devMode,
  actionVariableValues,
  onChange,
  onChangeActionVariableValue,
  onInitializeActionVariableValues,
  onSelectAction,
  onRenameService,
  onDeleteService,
  theme = "light",
}: Props) {
  const [expandedActions, setExpandedActions] = useState<Record<string, boolean>>({});
  const [healthCheckExpanded, setHealthCheckExpanded] = useState(false);
  const selectedVm = selection.vm ? config?.vms[selection.vm] : undefined;
  const selectedService = selectedVm && selection.service ? selectedVm.services[selection.service] : undefined;

  const serviceKey = `${config?.site ?? ""}/${selection.vm ?? ""}/${selection.service ?? ""}`;

  useEffect(() => {
    setExpandedActions({});
    setHealthCheckExpanded(false);
  }, [serviceKey]);

  useEffect(() => {
    if (!config || !selection.vm || !selection.service || !selectedService) return;
    Object.entries(selectedService.actions).forEach(([actionName, action]) => {
      const defaults = getActionVariables(action);
      if (Object.keys(defaults).length === 0) return;
      onInitializeActionVariableValues(
        {
          site: config.site,
          vm: selection.vm,
          service: selection.service,
          action: actionName,
        },
        defaults,
      );
    });
  }, [serviceKey, selectedService]);

  if (!config || !selection.vm || !selection.service || !selectedVm || !selectedService) {
    return (
      <section className="panel service-detail-panel">
        <div className="panel-title">Service</div>
        <p className="muted">Select a service from the home page.</p>
      </section>
    );
  }

  const currentConfig = config;
  const currentVmName = selection.vm;
  const currentServiceName = selection.service;
  const currentVm = selectedVm;
  const currentService = selectedService;

  function updateServiceLocation(value: string) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: { ...currentService, location: value },
          },
        },
      },
    });
  }

  function updateServiceUseSudo(value: boolean) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: { ...currentService, use_sudo: value },
          },
        },
      },
    });
  }

  function updateHealthCheck(healthCheck: HealthCheckConfig | null) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: { ...currentService, health_check: healthCheck },
          },
        },
      },
    });
  }

  function enableHealthCheck() {
    updateHealthCheck(currentService.health_check ?? { script: "true", variables: {}, timeout_seconds: 10 });
    setHealthCheckExpanded(true);
  }

  function disableHealthCheck() {
    updateHealthCheck(null);
    setHealthCheckExpanded(false);
  }

  function updateHealthCheckScript(value: string) {
    const currentHealthCheck = currentService.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
    updateHealthCheck({ ...currentHealthCheck, script: value });
  }

  function updateHealthCheckTimeout(value: number) {
    const currentHealthCheck = currentService.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
    updateHealthCheck({ ...currentHealthCheck, timeout_seconds: Math.max(1, Math.min(300, value || 1)) });
  }

  function updateHealthCheckVariables(variables: Record<string, string>) {
    const currentHealthCheck = currentService.health_check ?? { script: "", variables: {}, timeout_seconds: 10 };
    updateHealthCheck({ ...currentHealthCheck, variables });
  }

  async function addHealthCheckVariable() {
    const name = await showPrompt("Variable name");
    if (!name) return;
    const variables = currentService.health_check?.variables ?? {};
    if (variables[name] !== undefined) {
      void showAlert(`Variable "${name}" already exists.`);
      return;
    }
    updateHealthCheckVariables({ ...variables, [name]: "" });
  }

  async function renameHealthCheckVariable(oldName: string) {
    const newName = await showPrompt("New variable name", oldName);
    if (!newName || newName === oldName) return;
    const variables = currentService.health_check?.variables ?? {};
    if (variables[newName] !== undefined) {
      void showAlert(`Variable "${newName}" already exists.`);
      return;
    }
    const { [oldName]: value, ...remaining } = variables;
    updateHealthCheckVariables({ ...remaining, [newName]: value });
  }

  function updateHealthCheckVariableDefault(name: string, value: string) {
    updateHealthCheckVariables({ ...(currentService.health_check?.variables ?? {}), [name]: value });
  }

  function deleteHealthCheckVariable(name: string) {
    const { [name]: _deleted, ...remaining } = currentService.health_check?.variables ?? {};
    updateHealthCheckVariables(remaining);
  }

  function updateActionScript(actionName: string, value: string) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: {
              ...currentService,
              actions: {
                ...currentService.actions,
                [actionName]: withActionScript(currentService.actions[actionName], value),
              },
            },
          },
        },
      },
    });
  }

  function updateActionVariables(actionName: string, variables: Record<string, string>) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: {
              ...currentService,
              actions: {
                ...currentService.actions,
                [actionName]: withActionVariables(currentService.actions[actionName], variables),
              },
            },
          },
        },
      },
    });
  }

  function updateActionScriptMode(actionName: string, mode: "inline" | "shared") {
    const current = currentService.actions[actionName];
    const nextAction =
      mode === "shared"
        ? withActionScriptId(current, getActionScriptId(current) || scripts[0]?.id || "")
        : withActionScript(current, getActionScript(current));

    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: {
              ...currentService,
              actions: {
                ...currentService.actions,
                [actionName]: nextAction,
              },
            },
          },
        },
      },
    });
  }

  function updateActionScriptRef(actionName: string, scriptId: string) {
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: {
              ...currentService,
              actions: {
                ...currentService.actions,
                [actionName]: withActionScriptId(currentService.actions[actionName], scriptId),
              },
            },
          },
        },
      },
    });
  }

  async function addActionVariable(actionName: string) {
    const name = await showPrompt("Variable name");
    if (!name) return;
    const variables = getActionVariables(currentService.actions[actionName]);
    if (variables[name] !== undefined) {
      void showAlert(`Variable "${name}" already exists.`);
      return;
    }
    updateActionVariables(actionName, { ...variables, [name]: "" });
  }

  async function renameActionVariable(actionName: string, oldName: string) {
    const newName = await showPrompt("New variable name", oldName);
    if (!newName || newName === oldName) return;
    const variables = getActionVariables(currentService.actions[actionName]);
    if (variables[newName] !== undefined) {
      void showAlert(`Variable "${newName}" already exists.`);
      return;
    }
    const { [oldName]: value, ...remaining } = variables;
    updateActionVariables(actionName, { ...remaining, [newName]: value });
  }

  function updateActionVariableDefault(actionName: string, name: string, value: string) {
    updateActionVariables(actionName, { ...getActionVariables(currentService.actions[actionName]), [name]: value });
  }

  function deleteActionVariable(actionName: string, name: string) {
    const variables = getActionVariables(currentService.actions[actionName]);
    const { [name]: _deleted, ...remaining } = variables;
    updateActionVariables(actionName, remaining);
  }

  async function addAction() {
    if (!config || !selection.vm || !selection.service || !selectedVm || !selectedService) return;
    const name = await showPrompt("Action name");
    if (!name) return;
    if (selectedService.actions[name] !== undefined) {
      void showAlert(`Action "${name}" already exists.`);
      return;
    }
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: {
              ...selectedService,
              actions: {
                ...selectedService.actions,
                [name]: { script: "echo hello", variables: {} },
              },
            },
          },
        },
      },
    });
    setExpandedActions({ [name]: true });
    onSelectAction({ site: config.site, vm: selection.vm, service: selection.service, action: name });
  }

  async function deleteAction(actionName: string) {
    if (!config || !selection.vm || !selection.service || !selectedVm || !selectedService) return;
    if (!(await showConfirm(`Delete action "${actionName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    const { [actionName]: _deleted, ...nextActions } = selectedService.actions;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [selection.vm]: {
          ...selectedVm,
          services: {
            ...selectedVm.services,
            [selection.service]: { ...selectedService, actions: nextActions },
          },
        },
      },
    });
    if (selection.action === actionName) {
      onSelectAction({ site: currentConfig.site, vm: currentVmName, service: currentServiceName, action: undefined });
    }
  }

  async function renameService() {
    const name = await showPrompt("New service name", currentServiceName);
    if (!name || name === currentServiceName) return;
    onRenameService(currentVmName, currentServiceName, name);
  }

  function deleteService() {
    onDeleteService(currentVmName, currentServiceName);
  }

  async function renameAction(actionName: string) {
    const name = await showPrompt("New action name", actionName);
    if (!name || name === actionName) return;
    if (currentService.actions[name] !== undefined) {
      void showAlert(`Action "${name}" already exists.`);
      return;
    }
    const { [actionName]: actionToRename, ...remainingActions } = currentService.actions;
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
        [currentVmName]: {
          ...currentVm,
          services: {
            ...currentVm.services,
            [currentServiceName]: {
              ...currentService,
              actions: { ...remainingActions, [name]: actionToRename },
            },
          },
        },
      },
    });
    setExpandedActions((current) => {
      const { [actionName]: wasExpanded, ...remaining } = current;
      return { ...remaining, [name]: wasExpanded ?? false };
    });
    if (selection.action === actionName) {
      onSelectAction({ site: currentConfig.site, vm: currentVmName, service: currentServiceName, action: name });
    }
  }

  function toggleAction(actionName: string) {
    setExpandedActions((current) => {
      const expanded = !current[actionName];
      onSelectAction({
        site: currentConfig.site,
        vm: currentVmName,
        service: currentServiceName,
        action: expanded ? actionName : undefined,
      });
      return expanded ? { [actionName]: true } : {};
    });
  }

  return (
    <section className="panel service-detail-panel">
      <div className="panel-title">
        Service: {selection.service}
        <div className="title-actions">
          <span className="service-context">{config.site} / {selection.vm}</span>
          {devMode ? (
            <>
              <button type="button" className="small-button" onClick={renameService}>
                Rename
              </button>
              <button type="button" className="small-button danger" onClick={deleteService}>
                Delete
              </button>
            </>
          ) : null}
        </div>
      </div>

      {devMode ? (
        <>
          <div className="service-summary-grid">
            <label>
              Site
              <input value={config.site} readOnly />
            </label>
            <label>
              VM IP
              <input value={selectedVm.ip} readOnly />
            </label>
            <label>
              Service Location
              <input value={selectedService.location} onChange={(event) => updateServiceLocation(event.target.value)} />
            </label>
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={Boolean(selectedService.use_sudo)}
                onChange={(event) => updateServiceUseSudo(event.target.checked)}
              />
              Use sudo for remote file saves
            </label>
          </div>

          <div className={healthCheckExpanded ? "health-check-editor action-content active" : "health-check-editor action-content"}>
            <div className="action-content-heading">
              <button
                type="button"
                className="action-summary-button"
                onClick={() => setHealthCheckExpanded((expanded) => !expanded)}
              >
                <span className="action-disclosure">{healthCheckExpanded ? "▾" : "▸"}</span>
                <span className="action-title">Health Check</span>
                <small>{selectedService.health_check ? "Enabled" : "Not configured"}</small>
              </button>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={Boolean(selectedService.health_check)}
                  onChange={(event) => (event.target.checked ? enableHealthCheck() : disableHealthCheck())}
                />
                Enabled
              </label>
            </div>
            {healthCheckExpanded ? (
              selectedService.health_check ? (
                <div className="health-check-body action-content-body">
                  <label>
                    Check Script
                    <ShellScriptEditor
                      value={selectedService.health_check.script}
                      onChange={updateHealthCheckScript}
                      placeholder="curl -fsS http://127.0.0.1:8080/health"
                      minHeight="150px"
                      theme={theme}
                    />
                  </label>
                  <label>
                    Timeout Seconds
                    <input
                      type="number"
                      min={1}
                      max={300}
                      value={selectedService.health_check.timeout_seconds}
                      onChange={(event) => updateHealthCheckTimeout(Number(event.target.value))}
                    />
                  </label>
                  <div className="variable-editor action-variable-editor">
                    <div className="subsection-title">
                      Health Variables
                      <button type="button" className="small-button" onClick={addHealthCheckVariable}>
                        + Variable
                      </button>
                    </div>
                    <p className="muted">Use variables in scripts with placeholders like {"{{port}}"}.</p>
                    <div className="variable-list">
                      {Object.entries(selectedService.health_check.variables).length > 0 ? (
                        Object.entries(selectedService.health_check.variables).map(([name, value]) => (
                          <div className="variable-row" key={name}>
                            <button type="button" className="variable-name" onClick={() => renameHealthCheckVariable(name)}>
                              {name}
                            </button>
                            <input
                              value={value}
                              onChange={(event) => updateHealthCheckVariableDefault(name, event.target.value)}
                              placeholder="Default value"
                            />
                            <button type="button" className="small-button danger" onClick={() => deleteHealthCheckVariable(name)}>
                              Delete
                            </button>
                          </div>
                        ))
                      ) : (
                        <p className="muted">No variables defined.</p>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="health-check-body action-content-body">
                  <p className="muted">No health check configured.</p>
                </div>
              )
            ) : null}
          </div>
        </>
      ) : null}

      <div className="action-content-list">
        <div className="subsection-title">
          Actions
          {devMode ? (
            <button type="button" className="small-button" onClick={addAction}>
              + Action
            </button>
          ) : null}
        </div>
        {Object.keys(selectedService.actions).length > 0 ? (
          Object.entries(selectedService.actions).map(([actionName, action]) => {
            const variables = getActionVariables(action);
            const variableValuesKey = actionVariableValuesKey(
              currentConfig.site,
              currentVmName,
              currentServiceName,
              actionName,
            );
            const runVariables = resolveActionVariableValues(action, actionVariableValues[variableValuesKey]);
            const expanded = Boolean(expandedActions[actionName]);
            return (
              <article className={expanded ? "action-content active" : "action-content"} key={actionName}>
                <div className="action-content-heading">
                  <button
                    type="button"
                    className="action-summary-button"
                    onClick={() => toggleAction(actionName)}
                  >
                    <span className="action-disclosure">{expanded ? "▾" : "▸"}</span>
                    <span className="action-title">Action: {actionName}</span>
                    {Object.keys(variables).length > 0 ? <small>{Object.keys(variables).join(", ")}</small> : null}
                  </button>
                  {devMode ? (
                    <>
                      <button type="button" className="small-button" onClick={() => renameAction(actionName)}>
                        Rename
                      </button>
                      <button type="button" className="small-button danger" onClick={() => deleteAction(actionName)}>
                        Delete
                      </button>
                    </>
                  ) : null}
                </div>
                {expanded && devMode ? (
                  <div className="action-content-body">
                    <label>
                      Script Source
                      <select
                        value={isSharedAction(action) ? "shared" : "inline"}
                        onChange={(event) =>
                          updateActionScriptMode(actionName, event.target.value === "shared" ? "shared" : "inline")
                        }
                      >
                        <option value="inline">Inline</option>
                        <option value="shared">Shared Script</option>
                      </select>
                    </label>
                    {isSharedAction(action) ? (
                      <label>
                        Shared Script
                        <select
                          value={getActionScriptId(action)}
                          onChange={(event) => updateActionScriptRef(actionName, event.target.value)}
                        >
                          <option value="">Select shared script...</option>
                          {scripts.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name} ({item.id})
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <ShellScriptEditor
                        value={getActionScript(action)}
                        onChange={(value) => updateActionScript(actionName, value)}
                        placeholder="Action script"
                        minHeight="180px"
                        theme={theme}
                      />
                    )}
                    <div className="variable-editor action-variable-editor">
                      <div className="subsection-title">
                        Action Variables
                        <button type="button" className="small-button" onClick={() => addActionVariable(actionName)}>
                          + Variable
                        </button>
                      </div>
                      <p className="muted">Use variables in scripts with placeholders like {"{{version}}"}.</p>
                      <div className="variable-list">
                        {Object.entries(variables).length > 0 ? (
                          Object.entries(variables).map(([name, value]) => (
                            <div className="variable-row" key={name}>
                              <button type="button" className="variable-name" onClick={() => renameActionVariable(actionName, name)}>
                                {name}
                              </button>
                              <input
                                value={value}
                                onChange={(event) => updateActionVariableDefault(actionName, name, event.target.value)}
                                placeholder="Default value"
                              />
                              <button type="button" className="small-button danger" onClick={() => deleteActionVariable(actionName, name)}>
                                Delete
                              </button>
                            </div>
                          ))
                        ) : (
                          <p className="muted">No variables defined.</p>
                        )}
                      </div>
                    </div>
                    <div className="variable-editor action-variable-editor">
                      <div className="subsection-title">My Run Values</div>
                      <p className="muted">Copied once from global defaults, then kept separate for your user.</p>
                      <div className="variable-list">
                        {Object.entries(runVariables).length > 0 ? (
                          Object.entries(runVariables).map(([name, value]) => (
                            <div className="variable-row" key={name}>
                              <span className="variable-name">{name}</span>
                              <input
                                value={value}
                                onChange={(event) =>
                                  onChangeActionVariableValue(
                                    {
                                      site: currentConfig.site,
                                      vm: currentVmName,
                                      service: currentServiceName,
                                      action: actionName,
                                    },
                                    name,
                                    event.target.value,
                                  )
                                }
                              />
                            </div>
                          ))
                        ) : (
                          <p className="muted">No variables defined.</p>
                        )}
                      </div>
                    </div>
                  </div>
                ) : expanded ? (
                  <div className="action-content-body">
                    <div className="variable-editor action-variable-editor">
                      <div className="subsection-title">My Run Values</div>
                      <p className="muted">Copied once from global defaults, then kept separate for your user.</p>
                      <div className="variable-list">
                        {Object.entries(runVariables).length > 0 ? (
                          Object.entries(runVariables).map(([name, value]) => (
                            <div className="variable-row" key={name}>
                              <span className="variable-name">{name}</span>
                              <input
                                value={value}
                                onChange={(event) =>
                                  onChangeActionVariableValue(
                                    {
                                      site: currentConfig.site,
                                      vm: currentVmName,
                                      service: currentServiceName,
                                      action: actionName,
                                    },
                                    name,
                                    event.target.value,
                                  )
                                }
                              />
                            </div>
                          ))
                        ) : (
                          <p className="muted">No variables defined.</p>
                        )}
                      </div>
                    </div>
                  </div>
                ) : null}
              </article>
            );
          })
        ) : (
          <p className="muted">No actions configured for this service.</p>
        )}
      </div>
    </section>
  );
}
