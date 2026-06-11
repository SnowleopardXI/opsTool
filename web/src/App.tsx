import { useEffect, useState } from "react";

import { createConfig, deleteConfig, getConfig, getVersion, listConfigs, saveConfig } from "./api";
import { ActionRunner } from "./components/ActionRunner";
import { HomeOverview } from "./components/HomeOverview";
import { RemoteFileEditor } from "./components/RemoteFileEditor";
import { ServiceDetail } from "./components/ServiceDetail";
import { SiteDetail } from "./components/SiteDetail";
import { VmDetail } from "./components/VmDetail";
import type { ConfigSummary, Selection, SiteConfig, VersionInfo } from "./types";

type AppTabKind = "site" | "vm" | "service";
type ThemeMode = "light" | "dark";

const TABS_STORAGE_KEY = "maintainTool.tabs";
const ACTIVE_TAB_STORAGE_KEY = "maintainTool.activeTabKey";
const THEME_STORAGE_KEY = "maintainTool.theme";
const FRONTEND_HASH = import.meta.env.VITE_FRONTEND_HASH || "";
const FRONTEND_BUILD_TIME = import.meta.env.VITE_BUILD_TIME || "";

interface AppTab {
  key: string;
  label: string;
  kind: AppTabKind;
  selection: Selection;
}

function newSiteConfig(site: string): SiteConfig {
  return {
    site,
    vms: {},
  };
}

function loadStoredTabs(): AppTab[] {
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((tab): tab is AppTab => {
      return (
        tab &&
        typeof tab.key === "string" &&
        typeof tab.label === "string" &&
        (tab.kind === "site" || tab.kind === "vm" || tab.kind === "service") &&
        tab.selection &&
        typeof tab.selection === "object"
      );
    });
  } catch {
    return [];
  }
}

function loadStoredActiveTabKey() {
  try {
    return window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY) || "home";
  } catch {
    return "home";
  }
}

function loadStoredTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // Ignore storage failures in private browsing or locked-down environments.
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
  const [summaries, setSummaries] = useState<ConfigSummary[]>([]);
  const [config, setConfig] = useState<SiteConfig>();
  const [selection, setSelection] = useState<Selection>({});
  const [tabs, setTabs] = useState<AppTab[]>(loadStoredTabs);
  const [homeExpanded, setHomeExpanded] = useState<Record<string, boolean>>({});
  const [activeTabKey, setActiveTabKey] = useState(loadStoredActiveTabKey);
  const [theme, setTheme] = useState<ThemeMode>(loadStoredTheme);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [versionInfo, setVersionInfo] = useState<VersionInfo>();
  const [versionOpen, setVersionOpen] = useState(false);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState("");

  const activeTab = tabs.find((tab) => tab.key === activeTabKey);
  const activeSelection: Selection = activeTab?.selection ?? selection;
  const displayedFrontendHash = FRONTEND_HASH || versionInfo?.frontend_hash || "dev";
  const displayedBuildTime = FRONTEND_BUILD_TIME || versionInfo?.build_time || "unknown";

  useEffect(() => {
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(tabs));
    } catch {
      // Ignore storage failures in private browsing or locked-down environments.
    }
  }, [tabs]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, activeTabKey);
    } catch {
      // Ignore storage failures in private browsing or locked-down environments.
    }
  }, [activeTabKey]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures in private browsing or locked-down environments.
    }
  }, [theme]);

  async function refreshSummaries() {
    const result = await listConfigs();
    setSummaries(result);
    return result;
  }

  async function loadSite(site: string) {
    setError("");
    try {
      const next = await getConfig(site);
      setConfig(next);
      setSelection({ site: next.site });
      setDirty(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function expandSiteOnHome(site: string) {
    setError("");
    const siteKey = `site:${site}`;
    try {
      if (config?.site !== site) {
        const next = await getConfig(site);
        setConfig(next);
        setSelection({ site: next.site });
        setDirty(false);
      }
      setHomeExpanded((current) => ({ ...current, [siteKey]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveCurrentConfig(): Promise<SiteConfig | undefined> {
    if (!config) return undefined;
    setError("");
    try {
      const saved = await saveConfig(config);
      setConfig(saved);
      setDirty(false);
      refreshSummaries().catch((err) => setError(err instanceof Error ? err.message : String(err)));
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  }

  async function reloadCurrentConfig() {
    if (!config?.site) return;
    if (dirty && !confirm("You have unsaved changes. Reload from JSON and discard them?")) {
      return;
    }
    await loadSite(config.site);
  }

  async function openVersionDialog() {
    setVersionOpen(true);
    if (versionInfo || versionLoading) return;
    setVersionLoading(true);
    setVersionError("");
    try {
      const next = await getVersion();
      setVersionInfo(next);
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : String(err));
    } finally {
      setVersionLoading(false);
    }
  }

  async function createSite() {
    const site = prompt("Site name");
    if (!site) return;
    setError("");
    try {
      const saved = await createConfig(newSiteConfig(site));
      setConfig(saved);
      setSelection({ site: saved.site });
      openSiteTab(saved.site, saved);
      setDirty(false);
      await refreshSummaries();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function changeConfig(next: SiteConfig) {
    setConfig(next);
    setDirty(true);
  }

  function toggleHomeExpanded(key: string, defaultOpen: boolean) {
    setHomeExpanded((current) => ({ ...current, [key]: !(current[key] ?? defaultOpen) }));
  }

  function getTabKey(kind: AppTabKind, nextSelection: Selection) {
    if (kind === "site") return `site:${nextSelection.site}`;
    if (kind === "vm") return `vm:${nextSelection.site}/${nextSelection.vm}`;
    return `service:${nextSelection.site}/${nextSelection.vm}/${nextSelection.service}`;
  }

  function getTabLabel(kind: AppTabKind, nextSelection: Selection) {
    if (kind === "site") return `Site: ${nextSelection.site}`;
    if (kind === "vm") return `${nextSelection.site} / ${nextSelection.vm}`;
    return `${nextSelection.site} / ${nextSelection.vm} / ${nextSelection.service}`;
  }

  function withTabIdentity(tab: AppTab, nextSelection: Selection): AppTab {
    return {
      ...tab,
      key: getTabKey(tab.kind, nextSelection),
      label: getTabLabel(tab.kind, nextSelection),
      selection: nextSelection,
    };
  }

  function upsertTab(kind: AppTabKind, nextSelection: Selection, label: string) {
    const key = getTabKey(kind, nextSelection);
    setTabs((current) => {
      const existing = current.find((tab) => tab.key === key);
      if (existing) {
        return current.map((tab) =>
          tab.key === key ? { ...tab, label, kind, selection: { ...tab.selection, ...nextSelection } } : tab,
        );
      }
      return [...current, { key, label, kind, selection: nextSelection }];
    });
    setSelection(nextSelection);
    setActiveTabKey(key);
  }

  async function ensureSiteLoaded(site: string, loadedConfig?: SiteConfig) {
    if (loadedConfig) return loadedConfig;
    if (config?.site === site) return config;
    const next = await getConfig(site);
    setConfig(next);
    return next;
  }

  async function openSiteTab(site: string, loadedConfig?: SiteConfig) {
    const next = await ensureSiteLoaded(site, loadedConfig).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    });
    if (!next) return;
    upsertTab("site", { site: next.site }, `Site: ${next.site}`);
  }

  function openVmTab(nextSelection: Required<Pick<Selection, "site" | "vm">>) {
    upsertTab("vm", nextSelection, `${nextSelection.site} / ${nextSelection.vm}`);
  }

  function openServiceTab(nextSelection: Required<Pick<Selection, "site" | "vm" | "service">> & Pick<Selection, "action">) {
    upsertTab("service", nextSelection, `${nextSelection.site} / ${nextSelection.vm} / ${nextSelection.service}`);
  }

  function selectAction(nextSelection: Selection) {
    if (!nextSelection.site || !nextSelection.vm || !nextSelection.service) return;
    const key = getTabKey("service", nextSelection);
    const tabExists = tabs.some((tab) => tab.key === key);
    if (!tabExists) {
      setSelection(nextSelection);
      return;
    }
    setTabs((current) =>
      current.map((tab) => {
        if (tab.key === key) return { ...tab, selection: { ...tab.selection, ...nextSelection } };
        if (tab.kind === "service") return { ...tab, selection: { ...tab.selection, action: undefined } };
        return tab;
      }),
    );
    setSelection(nextSelection);
  }

  async function renameCurrentSite(newSite: string) {
    if (!config || !newSite || newSite === config.site) return;
    if (summaries.some((summary) => summary.site === newSite)) {
      alert(`Site "${newSite}" already exists.`);
      return;
    }
    const oldSite = config.site;
    setError("");
    try {
      const saved = await saveConfig({ ...config, site: newSite });
      await deleteConfig(oldSite);
      setConfig(saved);
      setDirty(false);
      setSelection((current) => (current.site === oldSite ? { ...current, site: newSite } : current));
      let nextActiveTabKey = activeTabKey;
      setTabs((current) =>
        current.map((tab) => {
          if (tab.selection.site !== oldSite) return tab;
          const nextTab = withTabIdentity(tab, { ...tab.selection, site: newSite });
          if (tab.key === activeTabKey) nextActiveTabKey = nextTab.key;
          return nextTab;
        }),
      );
      setActiveTabKey(nextActiveTabKey);
      await refreshSummaries();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function deleteCurrentSite() {
    if (!config || !confirm(`Delete site "${config.site}"?`)) return;
    const siteToDelete = config.site;
    setError("");
    try {
      await deleteConfig(siteToDelete);
      const nextSummaries = await refreshSummaries();
      setTabs((current) => current.filter((tab) => tab.selection.site !== siteToDelete));
      setActiveTabKey("home");
      setSelection({});
      setDirty(false);
      if (nextSummaries.length > 0) {
        await loadSite(nextSummaries[0].site);
      } else {
        setConfig(undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function renameVm(oldName: string, newName: string) {
    if (!config || !newName || newName === oldName) return;
    if (config.vms[newName]) {
      alert(`VM "${newName}" already exists.`);
      return;
    }
    const { [oldName]: vmToRename, ...remainingVms } = config.vms;
    changeConfig({ ...config, vms: { ...remainingVms, [newName]: vmToRename } });
    setSelection((current) => (current.site === config.site && current.vm === oldName ? { ...current, vm: newName } : current));
    let nextActiveTabKey = activeTabKey;
    setTabs((current) =>
      current.map((tab) => {
        if (tab.selection.site !== config.site || tab.selection.vm !== oldName) return tab;
        const nextTab = withTabIdentity(tab, { ...tab.selection, vm: newName });
        if (tab.key === activeTabKey) nextActiveTabKey = nextTab.key;
        return nextTab;
      }),
    );
    setActiveTabKey(nextActiveTabKey);
  }

  function deleteVm(vmName: string) {
    if (!config || !confirm(`Delete VM "${vmName}"?`)) return;
    const { [vmName]: _deleted, ...nextVms } = config.vms;
    changeConfig({ ...config, vms: nextVms });
    setTabs((current) => current.filter((tab) => !(tab.selection.site === config.site && tab.selection.vm === vmName)));
    if (activeSelection.site === config.site && activeSelection.vm === vmName) {
      setActiveTabKey("home");
      setSelection({ site: config.site });
    }
  }

  function renameService(vmName: string, oldName: string, newName: string) {
    const vm = config?.vms[vmName];
    if (!config || !vm || !newName || newName === oldName) return;
    if (vm.services[newName]) {
      alert(`Service "${newName}" already exists.`);
      return;
    }
    const { [oldName]: serviceToRename, ...remainingServices } = vm.services;
    changeConfig({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: { ...vm, services: { ...remainingServices, [newName]: serviceToRename } },
      },
    });
    setSelection((current) =>
      current.site === config.site && current.vm === vmName && current.service === oldName
        ? { ...current, service: newName }
        : current,
    );
    let nextActiveTabKey = activeTabKey;
    setTabs((current) =>
      current.map((tab) => {
        if (tab.selection.site !== config.site || tab.selection.vm !== vmName || tab.selection.service !== oldName) return tab;
        const nextTab = withTabIdentity(tab, { ...tab.selection, service: newName });
        if (tab.key === activeTabKey) nextActiveTabKey = nextTab.key;
        return nextTab;
      }),
    );
    setActiveTabKey(nextActiveTabKey);
  }

  function deleteService(vmName: string, serviceName: string) {
    const vm = config?.vms[vmName];
    if (!config || !vm || !confirm(`Delete service "${serviceName}"?`)) return;
    const { [serviceName]: _deleted, ...nextServices } = vm.services;
    changeConfig({
      ...config,
      vms: {
        ...config.vms,
        [vmName]: { ...vm, services: nextServices },
      },
    });
    setTabs((current) =>
      current.filter(
        (tab) => !(tab.selection.site === config.site && tab.selection.vm === vmName && tab.selection.service === serviceName),
      ),
    );
    if (activeSelection.site === config.site && activeSelection.vm === vmName && activeSelection.service === serviceName) {
      setActiveTabKey("home");
      setSelection({ site: config.site, vm: vmName });
    }
  }

  function closeTab(key: string) {
    setTabs((current) => current.filter((tab) => tab.key !== key));
    if (activeTabKey === key) {
      setActiveTabKey("home");
      setSelection(config ? { site: config.site } : {});
    }
  }

  async function activateTab(key: string) {
    if (key === "home") {
      setActiveTabKey("home");
      setSelection(config ? { site: config.site } : {});
      return;
    }
    const tab = tabs.find((item) => item.key === key);
    if (!tab) return;
    if (tab.selection.site && config?.site !== tab.selection.site) {
      const next = await ensureSiteLoaded(tab.selection.site).catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
        return undefined;
      });
      if (!next) return;
    }
    setActiveTabKey(key);
    setSelection(tab.selection);
  }

  function renderActiveTab() {
    if (activeTabKey === "home") {
      return (
        <HomeOverview
          summaries={summaries}
          config={config}
          selection={selection}
          expanded={homeExpanded}
          onCreateSite={createSite}
          onExpandSite={expandSiteOnHome}
          onToggleExpanded={toggleHomeExpanded}
          onOpenSite={openSiteTab}
          onOpenVm={openVmTab}
          onOpenService={openServiceTab}
        />
      );
    }

    if (activeTab?.kind === "site") {
      return (
        <SiteDetail
          config={config}
          onChange={changeConfig}
          onOpenVm={openVmTab}
          onRenameSite={renameCurrentSite}
          onDeleteSite={deleteCurrentSite}
          onRenameVm={renameVm}
          onDeleteVm={deleteVm}
        />
      );
    }

    if (activeTab?.kind === "vm") {
      return (
        <>
          <VmDetail
            config={config}
            selection={activeSelection}
            onChange={changeConfig}
            onOpenService={openServiceTab}
            onRenameVm={renameVm}
            onDeleteVm={deleteVm}
            onRenameService={renameService}
            onDeleteService={deleteService}
          />
        </>
      );
    }

    return (
      <>
        <ServiceDetail
          config={config}
          selection={activeSelection}
          onChange={changeConfig}
          onSelectAction={selectAction}
          onRenameService={renameService}
          onDeleteService={deleteService}
        />
        <RemoteFileEditor config={config} selection={activeSelection} onChange={changeConfig} theme={theme} />
      </>
    );
  }

  useEffect(() => {
    refreshSummaries()
      .then((items) => {
        const restoredTab = activeTabKey === "home" ? undefined : tabs.find((tab) => tab.key === activeTabKey);
        if (restoredTab?.selection.site) {
          return ensureSiteLoaded(restoredTab.selection.site).then(() => {
            setSelection(restoredTab.selection);
            return undefined;
          });
        }
        if (activeTabKey !== "home") {
          setActiveTabKey("home");
        }
        if (items.length > 0) {
          return loadSite(items[0].site);
        }
        return undefined;
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1>Ops Tool</h1>
          <p>Maintain JSON configs, run SSH actions, and manage remote files.</p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="theme-toggle"
            onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <button type="button" onClick={() => void openVersionDialog()}>
            Version
          </button>
          <button onClick={reloadCurrentConfig} disabled={!config}>
            Reload JSON
          </button>
          <button className="primary" onClick={saveCurrentConfig} disabled={!config || !dirty}>
            Save JSON
          </button>
          <button onClick={createSite}>New Site</button>
        </div>
      </header>

      {error ? <div className="error-banner">{error}</div> : null}

      <div className="workspace">
        <div className="content-grid">
          <div className="tab-strip">
            <button className={activeTabKey === "home" ? "tab-button active" : "tab-button"} onClick={() => void activateTab("home")}>
              Home
            </button>
            {tabs.map((tab) => (
              <div className={activeTabKey === tab.key ? "tab-button service-tab active" : "tab-button service-tab"} key={tab.key}>
                <button onClick={() => void activateTab(tab.key)}>{tab.label}</button>
                <button className="tab-close" onClick={() => closeTab(tab.key)} title="Close tab">
                  x
                </button>
              </div>
            ))}
          </div>

          {renderActiveTab()}
          <div className={activeTabKey === "home" ? "hidden-runner" : ""}>
            <ActionRunner config={config} selection={activeSelection} onSaveConfig={saveCurrentConfig} />
          </div>
        </div>
      </div>

      {versionOpen ? (
        <div className="modal-backdrop" onClick={() => setVersionOpen(false)} role="presentation">
          <section className="version-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-title">
              <h2>Version</h2>
              <button type="button" onClick={() => setVersionOpen(false)} aria-label="Close version dialog">
                x
              </button>
            </div>
            {versionLoading ? <p className="muted">Loading version info...</p> : null}
            {versionError ? <div className="error-banner compact">{versionError}</div> : null}
            <dl className="version-list">
              <div>
                <dt>Version</dt>
                <dd>{versionInfo?.version ?? displayedFrontendHash}</dd>
              </div>
              <div>
                <dt>Frontend hash</dt>
                <dd>{displayedFrontendHash}</dd>
              </div>
              <div>
                <dt>Backend hash</dt>
                <dd>{versionInfo?.backend_hash ?? "unknown"}</dd>
              </div>
              <div>
                <dt>Build time</dt>
                <dd>{displayedBuildTime}</dd>
              </div>
            </dl>
          </section>
        </div>
      ) : null}
    </main>
  );
}
