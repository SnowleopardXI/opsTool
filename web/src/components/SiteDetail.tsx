import type { Selection, SiteConfig } from "../types";

interface Props {
  config?: SiteConfig;
  devMode: boolean;
  onChange: (config: SiteConfig) => void;
  onOpenVm: (selection: Required<Pick<Selection, "site" | "vm">>) => void;
  onRenameSite: (newSite: string) => void;
  onDeleteSite: () => void;
  onRenameVm: (oldName: string, newName: string) => void;
  onDeleteVm: (vmName: string) => void;
}

export function SiteDetail({ config, devMode, onChange, onOpenVm, onRenameSite, onDeleteSite, onRenameVm, onDeleteVm }: Props) {
  if (!config) {
    return (
      <section className="panel detail-panel">
        <div className="panel-title">Site</div>
        <p className="muted">Create or select a site from Home.</p>
      </section>
    );
  }

  const currentConfig = config;

  function addVm() {
    const name = prompt("VM name");
    if (!name) return;
    if (currentConfig.vms[name]) {
      alert(`VM "${name}" already exists.`);
      return;
    }
    onChange({
      ...currentConfig,
      vms: {
        ...currentConfig.vms,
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
    onOpenVm({ site: currentConfig.site, vm: name });
  }

  function deleteVm(vmName: string) {
    onDeleteVm(vmName);
  }

  function renameSite() {
    const name = prompt("New site name", currentConfig.site);
    if (!name || name === currentConfig.site) return;
    onRenameSite(name);
  }

  function renameVm(vmName: string) {
    const name = prompt("New VM name", vmName);
    if (!name || name === vmName) return;
    onRenameVm(vmName, name);
  }

  return (
    <section className="panel detail-panel">
      <div className="panel-title">
        Site: {currentConfig.site}
        {devMode ? (
          <div className="title-actions">
            <button type="button" className="small-button" onClick={renameSite}>
              Rename
            </button>
            <button type="button" className="small-button danger" onClick={onDeleteSite}>
              Delete
            </button>
            <button type="button" className="small-button" onClick={addVm}>
              + VM
            </button>
          </div>
        ) : null}
      </div>
      <div className="summary-list">
        {Object.entries(currentConfig.vms).length > 0 ? (
          Object.entries(currentConfig.vms).map(([vmName, vm]) => (
            <div className="summary-row" key={vmName}>
              <button className="summary-main" onClick={() => onOpenVm({ site: currentConfig.site, vm: vmName })}>
                <span>VM: {vmName}</span>
                {devMode ? <small>{vm.ip}</small> : null}
              </button>
              {devMode ? (
                <>
                  <button type="button" className="small-button" onClick={() => renameVm(vmName)}>
                    Rename
                  </button>
                  <button type="button" className="small-button danger" onClick={() => deleteVm(vmName)}>
                    Delete
                  </button>
                </>
              ) : null}
            </div>
          ))
        ) : (
          <p className="muted">No VMs configured.</p>
        )}
      </div>
    </section>
  );
}
