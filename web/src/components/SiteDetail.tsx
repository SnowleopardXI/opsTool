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
import { summarizeVmHealth, type ServiceHealthDisplay } from "../health";
import { showAlert, showPrompt } from "./Dialog";
import type { Selection, ServiceHealthStatus, SiteConfig, VMHealthResult } from "../types";

type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

interface Props {
  config?: SiteConfig;
  devMode: boolean;
  healthByVm: Record<string, VMHealthDisplay>;
  healthByService: Record<string, ServiceHealthDisplay>;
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
  healthByService,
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

  async function addVm() {
    const name = await showPrompt("VM name");
    if (!name) return;
    if (currentConfig.vms[name]) {
      void showAlert(`VM "${name}" already exists.`);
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

  async function renameSite() {
    const name = await showPrompt("New site name", currentConfig.site);
    if (!name || name === currentConfig.site) return;
    onRenameSite(name);
  }

  async function renameVm(vmName: string) {
    const name = await showPrompt("New VM name", vmName);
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
            const healthSummary = summarizeVmHealth(currentConfig.site, vmName, vm, health, healthByService);
            return (
              <div className="summary-row" key={vmName}>
                <button className="summary-main" onClick={() => onOpenVm({ site: currentConfig.site, vm: vmName })}>
                  <span className="summary-label-with-health">
                    <span
                      className={`service-health-dot inline ${healthSummary.status}`}
                      title={healthSummary.title}
                      aria-label={healthSummary.title}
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
