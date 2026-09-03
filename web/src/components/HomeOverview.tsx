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
import type { ConfigSummary, Selection, ServiceHealthResult, ServiceHealthStatus, SiteConfig, VMHealthResult } from "../types";
import { healthTitle, summarizeVmHealth } from "../health";
import { groupSiteSummariesByTag } from "../siteTags";

type ServiceHealthDisplay = Omit<ServiceHealthResult, "status"> & { status: ServiceHealthStatus };
type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

interface Props {
  summaries: ConfigSummary[];
  config?: SiteConfig;
  selection: Selection;
  expanded: Record<string, boolean>;
  devMode: boolean;
  canCreateSite: boolean;
  healthByVm: Record<string, VMHealthDisplay>;
  healthByService: Record<string, ServiceHealthDisplay>;
  healthChecking: boolean;
  onCreateSite: () => void;
  onExpandSite: (site: string) => void;
  onToggleExpanded: (key: string, defaultOpen: boolean) => void;
  onOpenSite: (site: string) => void;
  onOpenVm: (selection: Required<Pick<Selection, "site" | "vm">>) => void;
  onOpenService: (selection: Required<Pick<Selection, "site" | "vm" | "service">>) => void;
  onRefreshHealth: () => void;
}

export function HomeOverview({
  summaries,
  config,
  selection,
  expanded,
  devMode,
  canCreateSite,
  healthByVm,
  healthByService,
  healthChecking,
  onCreateSite,
  onExpandSite,
  onToggleExpanded,
  onOpenSite,
  onOpenVm,
  onOpenService,
  onRefreshHealth,
}: Props) {
  function isOpen(key: string, defaultOpen: boolean) {
    return expanded[key] ?? defaultOpen;
  }

  function healthKey(site: string, vm: string, service: string) {
    return `${site}/${vm}/${service}`;
  }

  function vmHealthKey(site: string, vm: string) {
    return `${site}/${vm}`;
  }

  if (summaries.length === 0) {
    return (
      <section className="panel home-overview">
        <div className="panel-title">
          Sites
          {canCreateSite ? (
            <button type="button" className="small-button" onClick={onCreateSite}>
              + Site
            </button>
          ) : null}
        </div>
        <p className="muted">No site config has been created yet.</p>
      </section>
    );
  }

  return (
    <section className="panel home-overview">
      <div className="panel-title">
        Sites / VMs / Services
        <div className="title-actions">
          <button type="button" className="small-button" onClick={onRefreshHealth} disabled={!config || healthChecking}>
            {healthChecking ? "Checking..." : "Check Health"}
          </button>
          {canCreateSite ? (
            <button type="button" className="small-button" onClick={onCreateSite}>
              + Site
            </button>
          ) : null}
        </div>
      </div>
      <div className="overview-tree">
        {groupSiteSummariesByTag(summaries).map((group) => (
          <section className="overview-tag-group" key={group.tag} aria-label={`${group.tag} sites`}>
            <div className="overview-tag-heading">
              <span>{group.tag}</span>
              <small>{group.summaries.length} {group.summaries.length === 1 ? "site" : "sites"}</small>
            </div>
            <div className="overview-tag-sites">
              {group.summaries.map((summary) => {
          const loaded = config?.site === summary.site;
          const siteKey = `site:${summary.site}`;
          const siteOpen = loaded && isOpen(siteKey, true);
          return (
            <div className="overview-tree-group" key={summary.site}>
              <div className={loaded ? "overview-tree-row site active" : "overview-tree-row site"}>
                <button
                  type="button"
                  className="overview-disclosure-button"
                  onClick={() => {
                    if (loaded) {
                      onToggleExpanded(siteKey, true);
                      return;
                    }
                    onExpandSite(summary.site);
                  }}
                  title={siteOpen ? "Collapse site" : "Expand site"}
                >
                  {siteOpen ? "▾" : "▸"}
                </button>
                <button type="button" className="overview-row-main" onClick={() => onOpenSite(summary.site)}>
                  <span className="overview-main-label">Site: {summary.site}</span>
                  <span className="overview-meta">
                    {summary.vm_count} VM / {summary.service_count} services / {summary.action_count} actions
                  </span>
                </button>
              </div>

              {siteOpen ? (
                <div className="overview-tree-children">
                  {Object.entries(config.vms).map(([vmName, vm]) => {
                    const vmKey = `${siteKey}:vm:${vmName}`;
                    const vmOpen = isOpen(vmKey, false);
                    const vmHealth = healthByVm[vmHealthKey(config.site, vmName)];
                    const vmHealthSummary = summarizeVmHealth(config.site, vmName, vm, vmHealth, healthByService);
                    return (
                      <div className="overview-tree-group" key={vmName}>
                        <div
                          className={
                            selection.vm === vmName && !selection.service
                              ? "overview-tree-row vm active"
                              : "overview-tree-row vm"
                          }
                        >
                          <button
                            type="button"
                            className="overview-disclosure-button"
                            onClick={() => onToggleExpanded(vmKey, false)}
                            title={vmOpen ? "Collapse VM" : "Expand VM"}
                          >
                            {vmOpen ? "▾" : "▸"}
                          </button>
                          <span
                            className={`service-health-dot ${vmHealthSummary.status}`}
                            title={vmHealthSummary.title}
                            aria-label={vmHealthSummary.title}
                          />
                          <button type="button" className="overview-row-main" onClick={() => onOpenVm({ site: config.site, vm: vmName })}>
                            <span className="overview-main-label">VM: {vmName}</span>
                            {devMode ? <span className="overview-meta">{vm.ip}</span> : null}
                          </button>
                        </div>
                        {vmOpen ? (
                          <div className="overview-tree-children service-level">
                            {Object.keys(vm.services).length > 0 ? (
                              Object.entries(vm.services).map(([serviceName, service]) => {
                                const health = healthByService[healthKey(config.site, vmName, serviceName)];
                                const status = health?.status ?? "unknown";
                                const hasHealthCheck = Boolean(service.health_check);
                                return (
                                  <div
                                    className={
                                      selection.vm === vmName && selection.service === serviceName
                                        ? "overview-tree-row service active"
                                        : "overview-tree-row service"
                                    }
                                    key={serviceName}
                                  >
                                    <span
                                      className={`service-health-dot ${hasHealthCheck ? status : "unknown"}`}
                                      title={healthTitle(health, hasHealthCheck)}
                                      aria-label={healthTitle(health, hasHealthCheck)}
                                    />
                                    <button
                                      type="button"
                                      className="overview-row-main"
                                      onClick={() => onOpenService({ site: config.site, vm: vmName, service: serviceName })}
                                    >
                                      <span className="overview-main-label">Service: {serviceName}</span>
                                      {devMode ? <span className="overview-meta">{service.location}</span> : null}
                                    </button>
                                  </div>
                                );
                              })
                            ) : (
                              <span className="muted empty-services">No services</span>
                            )}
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
          </section>
        ))}
      </div>
    </section>
  );
}
