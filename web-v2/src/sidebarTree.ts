import type { ServiceConfig, SiteConfig, VMConfig } from "../../web/src/types";

export const UNTAGGED_SIDEBAR_GROUP = "未分类";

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

function includesKeyword(values: Array<string | undefined>, keyword: string) {
  return values.some((value) => value?.toLocaleLowerCase().includes(keyword));
}

export function buildSidebarTree(configs: Record<string, SiteConfig>, search = ""): SidebarTagGroup[] {
  const keyword = search.trim().toLocaleLowerCase();
  const groups = new Map<string, SidebarSiteNode[]>();

  Object.values(configs).forEach((config) => {
    const tag = config.tag.trim() || UNTAGGED_SIDEBAR_GROUP;
    const siteMatches = !keyword || includesKeyword([config.site, tag], keyword);
    const vms = Object.entries(config.vms)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([vmName, vm]) => {
        const vmMatches = siteMatches || includesKeyword([vmName, vm.ip], keyword);
        const services = Object.entries(vm.services)
          .sort(([left], [right]) => left.localeCompare(right))
          .flatMap(([serviceName, service]) => {
            const serviceMatches = vmMatches || includesKeyword([serviceName, service.location], keyword);
            const actions = Object.keys(service.actions)
              .sort((left, right) => left.localeCompare(right))
              .filter((actionName) => serviceMatches || includesKeyword([actionName], keyword));
            return serviceMatches || actions.length > 0 ? [{ name: serviceName, service, actions }] : [];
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
