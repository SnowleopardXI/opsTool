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

import { showAlert, showConfirm, showPrompt } from "./Dialog";
import type { ConfigSummary, Selection, SiteConfig } from "../types";

interface Props {
  summaries: ConfigSummary[];
  config?: SiteConfig;
  selection: Selection;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onLoadSite: (site: string) => void;
  onSelect: (selection: Selection) => void;
  onChange: (config: SiteConfig) => void;
}

export function ConfigTree({
  summaries,
  config,
  selection,
  collapsed,
  onToggleCollapsed,
  onLoadSite,
  onSelect,
  onChange,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  function isExpanded(key: string) {
    return expanded[key] ?? false;
  }

  function toggle(key: string) {
    setExpanded((current) => ({ ...current, [key]: !isExpanded(key) }));
  }

  async function addVm() {
    if (!config) return;
    const name = await showPrompt("VM name");
    if (!name) return;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [name]: {
          ip: "127.0.0.1",
          user: "root",
          port: 22,
          password: "",
          key: "",
          services: {},
        },
      },
    });
    onSelect({ site: config.site, vm: name });
  }

  async function renameVm(vmName: string) {
    if (!config) return;
    const name = await showPrompt("New VM name", vmName);
    if (!name || name === vmName) return;
    if (config.vms[name]) {
      void showAlert(`VM "${name}" already exists.`);
      return;
    }
    const { [vmName]: vmToRename, ...remainingVms } = config.vms;
    onChange({
      ...config,
      vms: {
        ...remainingVms,
        [name]: vmToRename,
      },
    });
    onSelect({ site: config.site, vm: name });
  }

  async function addService(vmName: string) {
    if (!config) return;
    const vm = config.vms[vmName];
    if (!vm) return;
    const name = await showPrompt("Service name");
    if (!name) return;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: {
          ...vm,
          services: {
            ...vm.services,
            [name]: { location: ".", use_sudo: false, actions: {} },
          },
        },
      },
    });
    onSelect({ site: config.site, vm: vmName, service: name });
  }

  async function renameService(vmName: string, serviceName: string) {
    if (!config) return;
    const vm = config.vms[vmName];
    if (!vm) return;
    const name = await showPrompt("New service name", serviceName);
    if (!name || name === serviceName) return;
    if (vm.services[name]) {
      void showAlert(`Service "${name}" already exists under VM "${vmName}".`);
      return;
    }
    const { [serviceName]: serviceToRename, ...remainingServices } = vm.services;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: {
          ...vm,
          services: {
            ...remainingServices,
            [name]: serviceToRename,
          },
        },
      },
    });
    onSelect({ site: config.site, vm: vmName, service: name });
  }

  async function addAction(vmName: string, serviceName: string) {
    if (!config) return;
    const vm = config.vms[vmName];
    const service = vm?.services[serviceName];
    if (!vm || !service) return;
    const name = await showPrompt("Action name");
    if (!name) return;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: {
          ...vm,
          services: {
            ...vm.services,
            [serviceName]: {
              ...service,
              actions: {
                ...service.actions,
                [name]: { script: "echo hello", variables: {} },
              },
            },
          },
        },
      },
    });
    onSelect({ site: config.site, vm: vmName, service: serviceName, action: name });
  }

  async function renameAction(vmName: string, serviceName: string, actionName: string) {
    if (!config) return;
    const vm = config.vms[vmName];
    const service = vm?.services[serviceName];
    if (!vm || !service) return;
    const name = await showPrompt("New action name", actionName);
    if (!name || name === actionName) return;
    if (service.actions[name]) {
      void showAlert(`Action "${name}" already exists under service "${serviceName}".`);
      return;
    }
    const { [actionName]: actionToRename, ...remainingActions } = service.actions;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: {
          ...vm,
          services: {
            ...vm.services,
            [serviceName]: {
              ...service,
              actions: {
                ...remainingActions,
                [name]: actionToRename,
              },
            },
          },
        },
      },
    });
    onSelect({ site: config.site, vm: vmName, service: serviceName, action: name });
  }

  async function deleteVm(vmName: string) {
    if (!config || !(await showConfirm(`Delete VM "${vmName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    const { [vmName]: _deleted, ...nextVms } = config.vms;
    onChange({ ...config, vms: nextVms });
    onSelect({ site: config.site });
  }

  async function deleteService(vmName: string, serviceName: string) {
    if (!config || !(await showConfirm(`Delete service "${serviceName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    const vm = config.vms[vmName];
    if (!vm) return;
    const { [serviceName]: _deleted, ...nextServices } = vm.services;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: { ...vm, services: nextServices },
      },
    });
    onSelect({ site: config.site, vm: vmName });
  }

  async function deleteAction(vmName: string, serviceName: string, actionName: string) {
    if (!config || !(await showConfirm(`Delete action "${actionName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    const vm = config.vms[vmName];
    const service = vm?.services[serviceName];
    if (!vm || !service) return;
    const { [actionName]: _deleted, ...nextActions } = service.actions;
    onChange({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: {
          ...vm,
          services: {
            ...vm.services,
            [serviceName]: { ...service, actions: nextActions },
          },
        },
      },
    });
    onSelect({ site: config.site, vm: vmName, service: serviceName });
  }

  if (collapsed) {
    return (
      <aside className="panel tree-panel collapsed-tree-panel">
        <button className="collapse-button" onClick={onToggleCollapsed} title="Expand menu">
          ≡
        </button>
      </aside>
    );
  }

  return (
    <aside className="panel tree-panel">
      <div className="panel-title">
        Menu
        {onToggleCollapsed ? (
          <button className="small-button" onClick={onToggleCollapsed}>
            Collapse
          </button>
        ) : null}
      </div>
      <div className="tree">
        {summaries.map((summary) => {
          const siteKey = `site:${summary.site}`;
          const siteLoaded = config?.site === summary.site;
          const siteOpen = siteLoaded && isExpanded(siteKey);
          return (
            <div key={summary.site} className="tree-group">
              <div
                className={selection.site === summary.site && !selection.vm ? "tree-row active" : "tree-row"}
                onDoubleClick={() => {
                  if (siteLoaded) toggle(siteKey);
                }}
              >
                <button className="disclosure" onClick={() => toggle(siteKey)} disabled={!siteLoaded}>
                  {siteOpen ? "▾" : "▸"}
                </button>
                <button className="tree-label" onClick={() => onLoadSite(summary.site)}>
                  Site: {summary.site}
                  <small>
                    {summary.vm_count} VM / {summary.service_count} services
                  </small>
                </button>
                {siteLoaded ? (
                  <button className="small-button" onClick={addVm}>
                    + VM
                  </button>
                ) : null}
              </div>

              {siteOpen ? (
                <div className="tree-children">
                  {Object.entries(config.vms).map(([vmName, vm]) => {
                    const vmKey = `${siteKey}:vm:${vmName}`;
                    const vmOpen = isExpanded(vmKey);
                    return (
                      <div key={vmName} className="tree-group">
                        <div
                          className={selection.vm === vmName && !selection.service ? "tree-row active" : "tree-row"}
                          onDoubleClick={() => toggle(vmKey)}
                        >
                          <button className="disclosure" onClick={() => toggle(vmKey)}>
                            {vmOpen ? "▾" : "▸"}
                          </button>
                          <button className="tree-label" onClick={() => onSelect({ site: config.site, vm: vmName })}>
                            VM: {vmName}
                          </button>
                          <button className="small-button" onClick={() => addService(vmName)}>
                            + Service
                          </button>
                          <button className="small-button" onClick={() => renameVm(vmName)}>
                            Rename
                          </button>
                          <button className="small-button danger" onClick={() => deleteVm(vmName)}>
                            Delete
                          </button>
                        </div>

                        {vmOpen ? (
                          <div className="tree-children">
                            {Object.entries(vm.services).map(([serviceName, service]) => {
                              const serviceKey = `${vmKey}:service:${serviceName}`;
                              const serviceOpen = isExpanded(serviceKey);
                              return (
                                <div key={serviceName} className="tree-group">
                                  <div
                                    className={
                                      selection.vm === vmName &&
                                      selection.service === serviceName &&
                                      !selection.action
                                        ? "tree-row active"
                                        : "tree-row"
                                    }
                                    onDoubleClick={() => toggle(serviceKey)}
                                  >
                                    <button className="disclosure" onClick={() => toggle(serviceKey)}>
                                      {serviceOpen ? "▾" : "▸"}
                                    </button>
                                    <button
                                      className="tree-label"
                                      onClick={() =>
                                        onSelect({ site: config.site, vm: vmName, service: serviceName })
                                      }
                                    >
                                      Service: {serviceName}
                                    </button>
                                    <button className="small-button" onClick={() => addAction(vmName, serviceName)}>
                                      + Action
                                    </button>
                                    <button
                                      className="small-button"
                                      onClick={() => renameService(vmName, serviceName)}
                                    >
                                      Rename
                                    </button>
                                    <button
                                      className="small-button danger"
                                      onClick={() => deleteService(vmName, serviceName)}
                                    >
                                      Delete
                                    </button>
                                  </div>

                                  {serviceOpen ? (
                                    <div className="tree-children">
                                      {Object.keys(service.actions).map((actionName) => (
                                        <div
                                          className={
                                            selection.vm === vmName &&
                                            selection.service === serviceName &&
                                            selection.action === actionName
                                              ? "tree-row active"
                                              : "tree-row"
                                          }
                                          key={actionName}
                                        >
                                          <span className="tree-leaf-spacer" />
                                          <button
                                            className="tree-label"
                                            onClick={() =>
                                              onSelect({
                                                site: config.site,
                                                vm: vmName,
                                                service: serviceName,
                                                action: actionName,
                                              })
                                            }
                                          >
                                            Action: {actionName}
                                          </button>
                                          <button
                                            className="small-button"
                                            onClick={() => renameAction(vmName, serviceName, actionName)}
                                          >
                                            Rename
                                          </button>
                                          <button
                                            className="small-button danger"
                                            onClick={() => deleteAction(vmName, serviceName, actionName)}
                                          >
                                            Delete
                                          </button>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
