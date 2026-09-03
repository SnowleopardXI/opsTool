import type { ConfigSummary } from "./types";

export const UNTAGGED_SITE_LABEL = "Untagged";

export interface SiteSummaryGroup {
  tag: string;
  summaries: ConfigSummary[];
}

export interface SiteTagGroup<T> {
  tag: string;
  sites: T[];
}

export function siteTagLabel(tag: string | undefined) {
  return tag?.trim() || UNTAGGED_SITE_LABEL;
}

export function groupSitesByTag<T extends { site: string; tag?: string }>(sites: T[]): SiteTagGroup<T>[] {
  const groups = new Map<string, T[]>();

  sites.forEach((site) => {
    const tag = siteTagLabel(site.tag);
    const group = groups.get(tag) ?? [];
    group.push(site);
    groups.set(tag, group);
  });

  return [...groups.entries()]
    .sort(([left], [right]) => {
      if (left === UNTAGGED_SITE_LABEL) return 1;
      if (right === UNTAGGED_SITE_LABEL) return -1;
      return left.localeCompare(right);
    })
    .map(([tag, group]) => ({
      tag,
      sites: [...group].sort((left, right) => left.site.localeCompare(right.site)),
    }));
}

export function groupSiteSummariesByTag(summaries: ConfigSummary[]): SiteSummaryGroup[] {
  return groupSitesByTag(summaries).map((group) => ({ tag: group.tag, summaries: group.sites }));
}
