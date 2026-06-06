import { useEffect, useState } from "react";

import { createConfig, getConfig, listConfigs, saveConfig } from "./api";
import { ActionRunner } from "./components/ActionRunner";
import { ConfigEditor } from "./components/ConfigEditor";
import { ConfigTree } from "./components/ConfigTree";
import { RemoteFileEditor } from "./components/RemoteFileEditor";
import type { ConfigSummary, Selection, SiteConfig } from "./types";

function newSiteConfig(site: string): SiteConfig {
  return {
    site,
    vms: {},
  };
}

export function App() {
  const [summaries, setSummaries] = useState<ConfigSummary[]>([]);
  const [config, setConfig] = useState<SiteConfig>();
  const [selection, setSelection] = useState<Selection>({});
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [menuCollapsed, setMenuCollapsed] = useState(false);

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

  async function createSite() {
    const site = prompt("Site name");
    if (!site) return;
    setError("");
    try {
      const saved = await createConfig(newSiteConfig(site));
      setConfig(saved);
      setSelection({ site: saved.site });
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

  useEffect(() => {
    refreshSummaries()
      .then((items) => {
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
          <button onClick={() => setMenuCollapsed((value) => !value)}>
            {menuCollapsed ? "Expand Menu" : "Collapse Menu"}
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

      <div className={menuCollapsed ? "workspace menu-collapsed" : "workspace"}>
        <ConfigTree
          summaries={summaries}
          config={config}
          selection={selection}
          collapsed={menuCollapsed}
          onToggleCollapsed={() => setMenuCollapsed((value) => !value)}
          onLoadSite={loadSite}
          onSelect={setSelection}
          onChange={changeConfig}
        />
        <div className="content-grid">
          <ConfigEditor
            config={config}
            selection={selection}
            dirty={dirty}
            onCreateSite={createSite}
            onChange={changeConfig}
            onSave={saveCurrentConfig}
            onReload={reloadCurrentConfig}
          />
          <ActionRunner config={config} selection={selection} onSaveConfig={saveCurrentConfig} />
          <RemoteFileEditor config={config} selection={selection} />
        </div>
      </div>
    </main>
  );
}
