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
import { Command } from "cmdk";

import { groupSitesByTag } from "../siteTags";
import type { Selection, SiteConfig } from "../types";

interface Props {
  configs: Record<string, SiteConfig>;
  error: string;
  loading: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (selection: Required<Pick<Selection, "site">> & Pick<Selection, "vm" | "service">) => void;
  open: boolean;
}

export function CommandPalette({ configs, error, loading, onOpenChange, onSelect, open }: Props) {
  const sites = Object.values(configs).sort((left, right) => left.site.localeCompare(right.site));
  const siteGroups = groupSitesByTag(sites);
  const vms = sites.flatMap((site) =>
    Object.keys(site.vms)
      .sort((left, right) => left.localeCompare(right))
      .map((vm) => ({ site: site.site, vm })),
  );
  const services = sites.flatMap((site) =>
    Object.entries(site.vms).flatMap(([vm, vmConfig]) =>
      Object.keys(vmConfig.services)
        .sort((left, right) => left.localeCompare(right))
        .map((service) => ({ site: site.site, vm, service })),
    ),
  );

  return (
    <Command.Dialog
      className="command-dialog"
      label="Navigate to a site, VM, or service"
      loop
      onOpenChange={onOpenChange}
      open={open}
    >
      <div className="command-input-row">
        <span aria-hidden="true" className="command-search-icon">
          /
        </span>
        <Command.Input autoFocus placeholder="Search sites, VMs, and services..." />
        <kbd>Esc</kbd>
      </div>
      <Command.List className="command-list" label="Navigation commands">
        {loading ? (
          <Command.Item disabled value="loading">
            <span className="command-kind">Status</span>
            <span className="command-item-copy">Loading commands...</span>
          </Command.Item>
        ) : null}
        {!loading && error ? (
          <Command.Item disabled value="load-error">
            <span className="command-kind">Error</span>
            <span className="command-item-copy">{error}</span>
          </Command.Item>
        ) : null}
        {!loading && !error ? <Command.Empty>No matching site, VM, or service.</Command.Empty> : null}

        {!loading && !error && sites.length > 0
          ? siteGroups.map((group) => (
              <Command.Group heading={`Sites · ${group.tag}`} key={group.tag}>
                {group.sites.map((site) => (
                  <Command.Item
                    key={`site:${site.site}`}
                    keywords={["site", site.site, group.tag]}
                    onSelect={() => onSelect({ site: site.site })}
                    value={`site ${site.site}`}
                  >
                    <span className="command-kind">Site</span>
                    <span className="command-item-copy">
                      <span className="command-item-label">{site.site}</span>
                      <span className="command-item-path">{Object.keys(site.vms).length} VMs</span>
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            ))
          : null}

        {!loading && !error && vms.length > 0 ? (
          <Command.Group heading="VMs">
            {vms.map((item) => (
              <Command.Item
                key={`vm:${item.site}:${item.vm}`}
                keywords={["vm", item.site, item.vm, `${item.site} ${item.vm}`]}
                onSelect={() => onSelect(item)}
                value={`vm ${item.site} ${item.vm}`}
              >
                <span className="command-kind">VM</span>
                <span className="command-item-copy">
                  <span className="command-item-label">{item.vm}</span>
                  <span className="command-item-path">{item.site}</span>
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}

        {!loading && !error && services.length > 0 ? (
          <Command.Group heading="Services">
            {services.map((item) => (
              <Command.Item
                key={`service:${item.site}:${item.vm}:${item.service}`}
                keywords={["service", item.site, item.vm, item.service, `${item.site} ${item.vm} ${item.service}`]}
                onSelect={() => onSelect(item)}
                value={`service ${item.site} ${item.vm} ${item.service}`}
              >
                <span className="command-kind">Service</span>
                <span className="command-item-copy">
                  <span className="command-item-label">{item.service}</span>
                  <span className="command-item-path">
                    {item.site} / {item.vm}
                  </span>
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        ) : null}
      </Command.List>
      <div className="command-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
        <span><kbd>Enter</kbd> Open</span>
      </div>
    </Command.Dialog>
  );
}
