import type { Selection, ServiceHealthStatus, SiteConfig, VMHealthResult } from "../types";

type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

interface Props {
  config?: SiteConfig;
  devMode: boolean;
  healthByVm: Record<string, VMHealthDisplay>;
  healthChecking: boolean;
  onChange: (config: SiteConfig) => void;
  onOpenVm: (selection: Required<Pick<Selection, "site" | "vm">>) => void;
  onRefreshHealth: () => void;
  onRenameSite: (newSite: string) => void;
  onDeleteSite: () => void;
  onRenameVm: (oldName: string, newName: string) => void;
  onDeleteVm: (vmName: string) => void;
}

export function SiteDetail({
  config,
  devMode,
  healthByVm,
  healthChecking,
  onChange,
  onOpenVm,
  onRefreshHealth,
  onRenameSite,
  onDeleteSite,
  onRenameVm,
  onDeleteVm,
}: Props) {
  if (!config) {
    return (
      <section className="panel detail-panel">
        <div className="panel-title">Site</div>
        <p className="muted">Create or select a site from Home.</p>
      </section>
    );
  }

  const currentConfig = config;

  function vmHealthKey(site: string, vm: string) {
    return `${site}/${vm}`;
  }

  function healthTitle(health: VMHealthDisplay | undefined, hasHealthCheck: boolean) {
    if (!hasHealthCheck) return "No health check configured";
    if (!health || health.status === "checking") return "Checking health";
    if (health.status === "healthy") return `Healthy${health.duration_seconds !== undefined ? ` in ${health.duration_seconds}s` : ""}`;
    if (health.status === "unhealthy") return health.error || health.output || "Health check failed";
    return "Health unknown";
  }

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
        <div className="title-actions">
          <button type="button" className="small-button" onClick={onRefreshHealth} disabled={healthChecking}>
            {healthChecking ? "Checking..." : "Health Check"}
          </button>
          {devMode ? (
            <>
            <button type="button" className="small-button" onClick={renameSite}>
              Rename
            </button>
            <button type="button" className="small-button danger" onClick={onDeleteSite}>
              Delete
            </button>
            <button type="button" className="small-button" onClick={addVm}>
              + VM
            </button>
            </>
          ) : null}
        </div>
      </div>
      <div className="summary-list">
        {Object.entries(currentConfig.vms).length > 0 ? (
          Object.entries(currentConfig.vms).map(([vmName, vm]) => {
            const health = healthByVm[vmHealthKey(currentConfig.site, vmName)];
            const status = health?.status ?? "unknown";
            const hasHealthCheck = Boolean(vm.health_check);
            return (
              <div className="summary-row" key={vmName}>
                <button className="summary-main" onClick={() => onOpenVm({ site: currentConfig.site, vm: vmName })}>
                  <span className="summary-label-with-health">
                    <span
                      className={`service-health-dot inline ${hasHealthCheck ? status : "unknown"}`}
                      title={healthTitle(health, hasHealthCheck)}
                      aria-label={healthTitle(health, hasHealthCheck)}
                    />
                    <span>VM: {vmName}</span>
                  </span>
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
            );
          })
        ) : (
          <p className="muted">No VMs configured.</p>
        )}
      </div>
    </section>
  );
}
