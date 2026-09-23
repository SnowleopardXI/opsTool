import type { ServiceConfig, SiteConfig, VMConfig } from "./shared/types";
import { matchesFuzzySearch } from "./fuzzySearch";

export const UNTAGGED_SIDEBAR_GROUP = "未分类";

export function isSidebarNodeExpanded(expanded: Record<string, boolean>, key: string, search: string): boolean {
  return Boolean(search.trim()) || expanded[key] === true;
}

export interface SidebarServiceNode {
  name: string;
  service: ServiceConfig;
  actions: string[];
}

export interface SidebarVmNode {
  name: string;
  vm: VMConfig;
  services: SidebarServiceNode[];
}

export interface SidebarSiteNode {
  config: SiteConfig;
  vms: SidebarVmNode[];
}

export interface SidebarTagGroup {
  tag: string;
  sites: SidebarSiteNode[];
}

export function buildSidebarTree(configs: Record<string, SiteConfig>, search = ""): SidebarTagGroup[] {
  const query = search.trim();
  const groups = new Map<string, SidebarSiteNode[]>();

  Object.values(configs).forEach((config) => {
    const tag = config.tag.trim() || UNTAGGED_SIDEBAR_GROUP;
    const siteValues = [tag, config.site];
    const siteMatches = !query || matchesFuzzySearch(siteValues, query);
    const vms = Object.entries(config.vms)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([vmName, vm]) => {
        const vmValues = [...siteValues, vmName, vm.ip];
        const vmMatches = siteMatches || matchesFuzzySearch(vmValues, query);
        const services = Object.entries(vm.services)
          .sort(([left], [right]) => left.localeCompare(right))
          .flatMap(([serviceName, service]) => {
            const serviceValues = [...vmValues, serviceName, service.location];
            const serviceMatches = vmMatches || matchesFuzzySearch(serviceValues, query);
            const actions = Object.keys(service.actions)
              .sort((left, right) => left.localeCompare(right));
            return serviceMatches ? [{ name: serviceName, service, actions }] : [];
          });
        return vmMatches || services.length > 0 ? [{ name: vmName, vm, services }] : [];
      });

    if (!siteMatches && vms.length === 0) return;
    const sites = groups.get(tag) ?? [];
    sites.push({ config, vms });
    groups.set(tag, sites);
  });

  return [...groups.entries()]
    .sort(([left], [right]) => {
      if (left === UNTAGGED_SIDEBAR_GROUP) return 1;
      if (right === UNTAGGED_SIDEBAR_GROUP) return -1;
      return left.localeCompare(right);
    })
    .map(([tag, sites]) => ({
      tag,
      sites: sites.sort((left, right) => left.config.site.localeCompare(right.config.site)),
    }));
}
