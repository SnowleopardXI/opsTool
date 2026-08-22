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
import { type FormEvent, Suspense, lazy, useEffect, useRef, useState } from "react";

import {
  AUTH_REQUIRED_EVENT,
  closeAllDebugConnections,
  closeDebugConnection,
  createConfig,
  deleteConfig,
  getCombinedConfigs,
  getConfig,
  getCurrentUser,
  getDebugConnections,
  getScripts,
  getUserActionVariableValues,
  getVersion,
  login as authenticate,
  listConfigs,
  logout as endSession,
  runHealthChecks,
  runVmHealthChecks,
  saveConfig,
  saveScripts,
} from "./api";
import { actionVariableValuesKey } from "./actionConfig";
import { CommandPalette } from "./components/CommandPalette";
import { showAlert, showConfirm, showPrompt } from "./components/Dialog";
import { HomeOverview } from "./components/HomeOverview";
import { ScriptsDetail } from "./components/ScriptsDetail";
import { ServiceDetail } from "./components/ServiceDetail";
import { SiteDetail } from "./components/SiteDetail";
import { UserManagement } from "./components/UserManagement";
import { VmDetail } from "./components/VmDetail";
import type { DebugConnection, DebugConnectionsResponse } from "./api";
import type {
  AuthUser,
  ConfigSummary,
  ScriptsConfig,
  Selection,
  ServiceHealthResult,
  ServiceHealthStatus,
  SiteConfig,
  VersionInfo,
  VMHealthResult,
} from "./types";

type AppTabKind = "site" | "vm" | "service" | "scripts";
type ThemeMode = "light" | "dark";

const LazyActionRunner = lazy(() => import("./components/ActionRunner").then((module) => ({ default: module.ActionRunner })));
const LazyRemoteFileEditor = lazy(() => import("./components/RemoteFileEditor").then((module) => ({ default: module.RemoteFileEditor })));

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

type ServiceHealthDisplay = Omit<ServiceHealthResult, "status"> & { status: ServiceHealthStatus };
type VMHealthDisplay = Omit<VMHealthResult, "status"> & { status: ServiceHealthStatus };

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
        (tab.kind === "site" ||
          tab.kind === "vm" ||
          tab.kind === "service" ||
          tab.kind === "scripts") &&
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

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function serviceHealthKey(site: string, vm: string, service: string) {
  return `${site}/${vm}/${service}`;
}

function vmHealthKey(site: string, vm: string) {
  return `${site}/${vm}`;
}

function connectionTitle(connection: DebugConnection) {
  const service = connection.service ? ` / ${connection.service}` : "";
  const action = connection.action ? ` / ${connection.action}` : "";
  return `${connection.site || "-"} / ${connection.vm || "-"}${service}${action}`;
}

function renderConnectionRows(source: "ssh" | "sftp", connections: DebugConnection[]) {
  if (connections.length === 0) {
    return `<tr><td colspan="7" class="empty">No ${source.toUpperCase()} connections</td></tr>`;
  }
  return connections
    .map(
      (connection) => `
        <tr>
          <td><span class="state ${escapeHtml(connection.state)}" role="status" title="${escapeHtml(connection.state)}">${escapeHtml(connection.state)}</span></td>
          <td>${escapeHtml(connection.kind)}</td>
          <td>${escapeHtml(connectionTitle(connection))}</td>
          <td>${escapeHtml(connection.user)}@${escapeHtml(connection.host)}:${escapeHtml(connection.port)}</td>
          <td>${escapeHtml(connection.message)}</td>
          <td>${escapeHtml(connection.updated_at || connection.started_at || "-")}</td>
          <td><button type="button" data-source="${source}" data-id="${escapeHtml(connection.id)}">Close</button></td>
        </tr>`,
    )
    .join("");
}

export function App() {
  const [authUser, setAuthUser] = useState<AuthUser | null>();
  const [loginDc, setLoginDc] = useState("local");
  const [loginName, setLoginName] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [appLoading, setAppLoading] = useState(true);
  const [summaries, setSummaries] = useState<ConfigSummary[]>([]);
  const [config, setConfig] = useState<SiteConfig>();
  const [selection, setSelection] = useState<Selection>({});
  const [tabs, setTabs] = useState<AppTab[]>(loadStoredTabs);
  const [homeExpanded, setHomeExpanded] = useState<Record<string, boolean>>({});
  const [activeTabKey, setActiveTabKey] = useState(loadStoredActiveTabKey);
  const [theme, setTheme] = useState<ThemeMode>(loadStoredTheme);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [healthByVm, setHealthByVm] = useState<Record<string, VMHealthDisplay>>({});
  const [healthByService, setHealthByService] = useState<Record<string, ServiceHealthDisplay>>({});
  const [healthCheckingSite, setHealthCheckingSite] = useState<string | null>(null);
  const [scriptsConfig, setScriptsConfig] = useState<ScriptsConfig>({ scripts: [] });
  const [actionVariableValues, setActionVariableValues] = useState<Record<string, Record<string, string>>>({});
  const [scriptsDirty, setScriptsDirty] = useState(false);
  const [versionInfo, setVersionInfo] = useState<VersionInfo>();
  const [versionOpen, setVersionOpen] = useState(false);
  const [versionLoading, setVersionLoading] = useState(false);
  const [versionError, setVersionError] = useState("");
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandConfigs, setCommandConfigs] = useState<Record<string, SiteConfig>>({});
  const [commandLoading, setCommandLoading] = useState(false);
  const [commandError, setCommandError] = useState("");
  const connectionDebugWindowRef = useRef<Window | null>(null);
  const connectionDebugTimerRef = useRef<number | null>(null);
  const navigationButtonRef = useRef<HTMLButtonElement | null>(null);
  const navigationDrawerRef = useRef<HTMLElement | null>(null);
  const commandReturnFocusRef = useRef<HTMLElement | null>(null);

  const activeTab = tabs.find((tab) => tab.key === activeTabKey);
  const activeSelection: Selection = activeTab?.selection ?? selection;
  const devMode = authUser?.is_dev ?? false;
  const activeSite = activeSelection.site ?? config?.site;
  const canRemoteAccess = Boolean(
    authUser &&
      activeSite &&
      (authUser.is_local_admin ||
        authUser.remote_access_all_sites ||
        authUser.remote_access_sites.some((site) => site.toLocaleLowerCase() === activeSite.toLocaleLowerCase())),
  );
  const canCreateSite = Boolean(devMode && authUser && (authUser.is_local_admin || authUser.all_sites));
  const displayedFrontendHash = FRONTEND_HASH || versionInfo?.frontend_hash || "dev";
  const displayedBuildTime = FRONTEND_BUILD_TIME || versionInfo?.build_time || "unknown";
  const workspaceTabs = [
    { key: "home", label: "Home" },
    ...(authUser?.is_local_admin ? [{ key: "users", label: "Users" }] : []),
    ...(devMode ? [{ key: "scripts", label: "Scripts" }] : []),
    ...tabs
      .filter((tab) => tab.kind !== "scripts")
      .map((tab) => ({ key: tab.key, label: tab.label })),
  ];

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

  useEffect(() => {
    if (!navigationOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusDrawer = window.requestAnimationFrame(() => {
      navigationDrawerRef.current?.querySelector<HTMLElement>("a[href], button:not(:disabled)")?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setNavigationOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.cancelAnimationFrame(focusDrawer);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      navigationButtonRef.current?.focus();
    };
  }, [navigationOpen]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        void openCommandPalette();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [commandOpen]);

  useEffect(() => {
    return () => {
      if (connectionDebugTimerRef.current !== null) {
        window.clearInterval(connectionDebugTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    function handleAuthenticationRequired() {
      setAuthUser(null);
      setAppLoading(false);
      setLoginPassword("");
      setLoginError("Your session has expired. Sign in again.");
    }

    window.addEventListener(AUTH_REQUIRED_EVENT, handleAuthenticationRequired);
    void getCurrentUser()
      .then((user) => setAuthUser(user))
      .catch(() => {
        setAuthUser(null);
        setAppLoading(false);
      });

    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, handleAuthenticationRequired);
  }, []);

  async function submitLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoginLoading(true);
    setLoginError("");
    try {
      const user = await authenticate(loginDc.trim(), loginName.trim(), loginPassword);
      setLoginPassword("");
      setAppLoading(true);
      setAuthUser(user);
    } catch (err) {
      setLoginPassword("");
      setLoginError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoginLoading(false);
    }
  }

  async function logout() {
    setError("");
    try {
      await endSession();
      setAuthUser(null);
      setAppLoading(false);
      setLoginPassword("");
      setLoginError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function refreshSummaries() {
    const result = await listConfigs();
    setSummaries(result);
    return result;
  }

  async function refreshScripts() {
    const result = await getScripts();
    setScriptsConfig(result);
    setScriptsDirty(false);
    return result;
  }

  function changeScripts(next: ScriptsConfig) {
    setScriptsConfig(next);
    setScriptsDirty(true);
  }

  async function saveCurrentScripts(): Promise<ScriptsConfig | undefined> {
    if (!devMode) return scriptsConfig;
    setError("");
    try {
      const saved = await saveScripts(scriptsConfig);
      setScriptsConfig(saved);
      setScriptsDirty(false);
      return saved;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  }

  async function refreshServiceHealth(targetConfig = config, targetVmName?: string) {
    if (!targetConfig) return;
    const site = targetConfig.site;
    const targetVms = Object.entries(targetConfig.vms).filter(([vmName]) => !targetVmName || vmName === targetVmName);
    if (targetVmName && targetVms.length === 0) return;
    setHealthCheckingSite(site);
    setHealthByVm((current) => {
      const next = { ...current };
      targetVms.forEach(([vmName, vm]) => {
        const key = vmHealthKey(site, vmName);
        if (vm.health_check) {
          next[key] = {
            site,
            vm: vmName,
            status: "checking",
            checked_at: new Date().toISOString(),
            output: "",
            error: "",
          };
        } else if (!next[key]) {
          next[key] = {
            site,
            vm: vmName,
            status: "unknown",
            checked_at: "",
            output: "",
            error: "",
          };
        }
      });
      return next;
    });
    setHealthByService((current) => {
      const next = { ...current };
      targetVms.forEach(([vmName, vm]) => {
        Object.entries(vm.services).forEach(([serviceName, service]) => {
          const key = serviceHealthKey(site, vmName, serviceName);
          if (service.health_check) {
            next[key] = {
              site,
              vm: vmName,
              service: serviceName,
              status: "checking",
              checked_at: new Date().toISOString(),
              output: "",
              error: "",
            };
          } else if (!next[key]) {
            next[key] = {
              site,
              vm: vmName,
              service: serviceName,
              status: "unknown",
              checked_at: "",
              output: "",
              error: "",
            };
          }
        });
      });
      return next;
    });
    try {
      const response = targetVmName ? await runVmHealthChecks(site, targetVmName) : await runHealthChecks(site);
      setHealthByVm((current) => {
        const next = { ...current };
        response.vms.forEach((result) => {
          next[vmHealthKey(result.site, result.vm)] = result;
        });
        return next;
      });
      setHealthByService((current) => {
        const next = { ...current };
        response.services.forEach((result) => {
          next[serviceHealthKey(result.site, result.vm, result.service)] = result;
        });
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setHealthCheckingSite((current) => (current === site ? null : current));
    }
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
    if (!devMode) return config;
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
    if (dirty && !(await showConfirm("You have unsaved changes. Reload from JSON and discard them?"))) {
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

  function renderConnectionDebugWindow(data?: DebugConnectionsResponse, message = "") {
    const debugWindow = connectionDebugWindowRef.current;
    if (!debugWindow || debugWindow.closed) return;

    debugWindow.document.title = "Connection Debug";
    debugWindow.document.body.innerHTML = `
      <style>
        :root { color-scheme: light dark; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --focus-ring: #0d6efd; }
        body { margin: 0; background: #f8f9fa; color: #212529; }
        @media (prefers-color-scheme: dark) { :root { --focus-ring: #6ea8fe; } body { background: #212529; color: #f8f9fa; } table, th, td { border-color: #495057; } button { background: #2b3035; border-color: #495057; color: #f8f9fa; } }
        header { align-items: center; border-bottom: 1px solid #dee2e6; display: flex; gap: 8px; justify-content: space-between; padding: 12px 14px; }
        h1 { font-size: 18px; margin: 0; }
        main { display: grid; gap: 16px; padding: 14px; }
        section { display: grid; gap: 8px; }
        .actions { display: flex; flex-wrap: wrap; gap: 8px; }
        button { border: 1px solid #dee2e6; border-radius: 6px; cursor: pointer; padding: 5px 10px; }
        button:focus { outline: none; }
        button:focus-visible:not(:disabled) { outline: 3px solid color-mix(in srgb, var(--focus-ring) 78%, transparent); outline-offset: 2px; }
        button:disabled { cursor: not-allowed; opacity: 0.5; }
        table { border-collapse: collapse; font-size: 13px; width: 100%; }
        th, td { border: 1px solid #dee2e6; padding: 6px 8px; text-align: left; vertical-align: top; }
        th { font-weight: 700; }
        .state { border: 1px solid currentColor; border-radius: 999px; display: inline-block; font-weight: 700; max-width: min(100%, 16rem); overflow: hidden; padding: 3px 8px; text-overflow: ellipsis; white-space: nowrap; }
        .connecting, .opening, .closing { background: #fff3cd; color: #664d03; }
        .running, .connected { background: #d1e7dd; color: #0f5132; }
        .error { background: #f8d7da; color: #842029; }
        .empty, .message { color: #6c757d; }
      </style>
      <header>
        <div>
          <h1>Connection Debug</h1>
          <div class="message">Auto refresh every 2s. Close can stop active shell/action sessions and clear pooled SFTP clients.</div>
        </div>
        <div class="actions">
          <button type="button" id="refresh-connections">Refresh</button>
          <button type="button" id="close-all-connections">Close All</button>
        </div>
      </header>
      <main>
        ${message ? `<div class="message">${escapeHtml(message)}</div>` : ""}
        <section>
          <h2>SSH / Action</h2>
          <table>
            <thead><tr><th>State</th><th>Kind</th><th>Target</th><th>Host</th><th>Message</th><th>Updated</th><th></th></tr></thead>
            <tbody>${renderConnectionRows("ssh", data?.ssh ?? [])}</tbody>
          </table>
        </section>
        <section>
          <h2>SFTP Pool</h2>
          <table>
            <thead><tr><th>State</th><th>Kind</th><th>Target</th><th>Host</th><th>Message</th><th>Updated</th><th></th></tr></thead>
            <tbody>${renderConnectionRows("sftp", data?.sftp ?? [])}</tbody>
          </table>
        </section>
      </main>
    `;

    debugWindow.document.getElementById("refresh-connections")?.addEventListener("click", () => void refreshConnectionDebugWindow());
    debugWindow.document.getElementById("close-all-connections")?.addEventListener("click", async () => {
      await closeAllDebugConnections();
      await refreshConnectionDebugWindow("Close all requested.");
    });
    debugWindow.document.querySelectorAll<HTMLButtonElement>("button[data-source][data-id]").forEach((button) => {
      button.addEventListener("click", async () => {
        const source = button.dataset.source === "sftp" ? "sftp" : "ssh";
        const id = button.dataset.id;
        if (!id) return;
        await closeDebugConnection(source, id);
        await refreshConnectionDebugWindow(`Close requested for ${source} connection.`);
      });
    });
  }

  async function refreshConnectionDebugWindow(message = "") {
    try {
      const data = await getDebugConnections();
      renderConnectionDebugWindow(data, message);
    } catch (err) {
      renderConnectionDebugWindow(undefined, err instanceof Error ? err.message : String(err));
    }
  }

  function openConnectionDebugWindow() {
    const debugWindow = window.open("", "maintain-tool-connection-debug");
    if (!debugWindow) {
      void showAlert("Connection debug tab was blocked. Allow new tabs for this site and try again.");
      return;
    }
    connectionDebugWindowRef.current = debugWindow;
    renderConnectionDebugWindow(undefined, "Loading connections...");
    void refreshConnectionDebugWindow();
    debugWindow.focus();
    if (connectionDebugTimerRef.current !== null) {
      window.clearInterval(connectionDebugTimerRef.current);
    }
    connectionDebugTimerRef.current = window.setInterval(() => {
      const currentWindow = connectionDebugWindowRef.current;
      if (!currentWindow || currentWindow.closed) {
        if (connectionDebugTimerRef.current !== null) {
          window.clearInterval(connectionDebugTimerRef.current);
          connectionDebugTimerRef.current = null;
        }
        return;
      }
      void refreshConnectionDebugWindow();
    }, 2000);
  }

  async function createSite() {
    const site = await showPrompt("Site name");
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

  function changeActionVariableValue(target: Selection, name: string, value: string) {
    if (!target.site || !target.vm || !target.service || !target.action) return;
    const key = actionVariableValuesKey(target.site, target.vm, target.service, target.action);
    setActionVariableValues((current) => ({
      ...current,
      [key]: {
        ...current[key],
        [name]: value,
      },
    }));
  }

  function initializeActionVariableValues(target: Selection, defaults: Record<string, string>) {
    if (!target.site || !target.vm || !target.service || !target.action) return;
    const key = actionVariableValuesKey(target.site, target.vm, target.service, target.action);
    setActionVariableValues((current) => {
      const existing = current[key];
      const initialized = { ...defaults, ...existing };
      if (
        existing &&
        Object.keys(initialized).length === Object.keys(existing).length &&
        Object.entries(initialized).every(([name, value]) => existing[name] === value)
      ) {
        return current;
      }
      return { ...current, [key]: initialized };
    });
  }

  function toggleHomeExpanded(key: string, defaultOpen: boolean) {
    setHomeExpanded((current) => ({ ...current, [key]: !(current[key] ?? defaultOpen) }));
  }

  function getTabKey(kind: AppTabKind, nextSelection: Selection) {
    if (kind === "scripts") return "scripts";
    if (kind === "site") return `site:${nextSelection.site}`;
    if (kind === "vm") return `vm:${nextSelection.site}/${nextSelection.vm}`;
    return `service:${nextSelection.site}/${nextSelection.vm}/${nextSelection.service}`;
  }

  function getTabLabel(kind: AppTabKind, nextSelection: Selection) {
    if (kind === "scripts") return "Scripts";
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
    if (config?.site === site) return config;
    if (loadedConfig) {
      setConfig(loadedConfig);
      setDirty(false);
      return loadedConfig;
    }
    const next = await getConfig(site);
    setConfig(next);
    setDirty(false);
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

  function openScriptsTab() {
    if (!devMode) return;
    upsertTab("scripts", {}, "Scripts");
    void refreshScripts().catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }

  function openUsersPage() {
    if (!authUser?.is_local_admin) return;
    setActiveTabKey("users");
    setSelection({});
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
      void showAlert(`Site "${newSite}" already exists.`);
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
    if (!config || !(await showConfirm(`Delete site "${config.site}"?`, { danger: true, confirmLabel: "Delete" }))) return;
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
      void showAlert(`VM "${newName}" already exists.`);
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

  async function deleteVm(vmName: string) {
    if (!config || !(await showConfirm(`Delete VM "${vmName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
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
      void showAlert(`Service "${newName}" already exists.`);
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

  async function deleteService(vmName: string, serviceName: string) {
    const vm = config?.vms[vmName];
    if (!config || !vm || !(await showConfirm(`Delete service "${serviceName}"?`, { danger: true, confirmLabel: "Delete" }))) return;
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
    const closedIndex = workspaceTabs.findIndex((tab) => tab.key === key);
    const fallbackKey =
      workspaceTabs[closedIndex + 1]?.key ??
      workspaceTabs[closedIndex - 1]?.key ??
      "home";
    setTabs((current) => current.filter((tab) => tab.key !== key));
    if (activeTabKey === key) {
      void activateWorkspaceTab(fallbackKey);
    }
  }

  function activateWorkspaceTab(key: string) {
    if (key === "users") {
      openUsersPage();
      return;
    }
    if (key === "scripts") {
      openScriptsTab();
      return;
    }
    void activateTab(key);
  }

  function selectNavigationItem(key: string) {
    activateWorkspaceTab(key);
    setNavigationOpen(false);
  }

  async function openCommandPalette() {
    if (!commandOpen) {
      commandReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    setNavigationOpen(false);
    setCommandOpen(true);
    setCommandLoading(true);
    setCommandError("");
    try {
      const combined = await getCombinedConfigs();
      setCommandConfigs(combined.configs);
    } catch (err) {
      setCommandError(err instanceof Error ? err.message : String(err));
    } finally {
      setCommandLoading(false);
    }
  }

  function closeCommandPalette() {
    setCommandOpen(false);
    window.requestAnimationFrame(() => commandReturnFocusRef.current?.focus());
  }

  async function selectCommand(selection: Required<Pick<Selection, "site">> & Pick<Selection, "vm" | "service">) {
    closeCommandPalette();
    const selectedConfig = commandConfigs[selection.site];
    if (!selection.vm) {
      await openSiteTab(selection.site, selectedConfig);
      return;
    }

    const loaded = await ensureSiteLoaded(selection.site, selectedConfig).catch((err) => {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    });
    if (!loaded) return;
    if (!selection.service) {
      openVmTab({ site: selection.site, vm: selection.vm });
      return;
    }
    openServiceTab({ site: selection.site, vm: selection.vm, service: selection.service });
  }

  async function activateTab(key: string) {
    if (key === "home") {
      setActiveTabKey("home");
      setSelection(config ? { site: config.site } : {});
      return;
    }
    const tab = tabs.find((item) => item.key === key);
    if (!tab) return;
    if (tab.kind === "scripts") {
      if (!devMode) {
        setTabs((current) => current.filter((item) => item.kind !== "scripts"));
        setActiveTabKey("home");
        setSelection(config ? { site: config.site } : {});
        return;
      }
      await refreshScripts().catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
      setActiveTabKey(key);
      setSelection({});
      return;
    }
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
    if (activeTabKey === "users" && authUser?.is_local_admin) {
      return <UserManagement />;
    }

    if (activeTabKey === "home") {
      return (
        <HomeOverview
          summaries={summaries}
          config={config}
          selection={selection}
          expanded={homeExpanded}
          devMode={devMode}
          canCreateSite={canCreateSite}
          healthByVm={healthByVm}
          healthByService={healthByService}
          healthChecking={healthCheckingSite === config?.site}
          onCreateSite={createSite}
          onExpandSite={expandSiteOnHome}
          onToggleExpanded={toggleHomeExpanded}
          onOpenSite={openSiteTab}
          onOpenVm={openVmTab}
          onOpenService={openServiceTab}
          onRefreshHealth={() => void refreshServiceHealth()}
        />
      );
    }

    if (activeTab?.kind === "site") {
      return (
        <SiteDetail
          config={config}
          devMode={devMode}
          healthByVm={healthByVm}
          healthByService={healthByService}
          healthChecking={healthCheckingSite === config?.site}
          onChange={changeConfig}
          onOpenVm={openVmTab}
          onRefreshHealth={() => void refreshServiceHealth()}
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
            devMode={devMode}
            healthByVm={healthByVm}
            healthByService={healthByService}
            healthChecking={healthCheckingSite === config?.site}
            onChange={changeConfig}
            onRefreshHealth={() => {
              if (activeSelection.vm) void refreshServiceHealth(config, activeSelection.vm);
            }}
            onOpenService={openServiceTab}
            onRenameVm={renameVm}
            onDeleteVm={deleteVm}
            onRenameService={renameService}
            onDeleteService={deleteService}
            theme={theme}
          />
        </>
      );
    }

    if (activeTab?.kind === "scripts") {
      return (
        <ScriptsDetail
          scripts={scriptsConfig.scripts}
          devMode={devMode}
          dirty={scriptsDirty}
          onChange={(next) => changeScripts({ scripts: next })}
          onSave={() => {
            void saveCurrentScripts();
          }}
          theme={theme}
        />
      );
    }

    return (
      <>
        <ServiceDetail
          config={config}
          selection={activeSelection}
          scripts={scriptsConfig.scripts}
          devMode={devMode}
          actionVariableValues={actionVariableValues}
          onChange={changeConfig}
          onChangeActionVariableValue={changeActionVariableValue}
          onInitializeActionVariableValues={initializeActionVariableValues}
          onSelectAction={selectAction}
          onRenameService={renameService}
          onDeleteService={deleteService}
          theme={theme}
        />
        {canRemoteAccess ? (
          <Suspense fallback={<section className="panel"><p className="muted">Loading remote editor...</p></section>}>
            <LazyRemoteFileEditor
              config={config}
              selection={activeSelection}
              onChange={changeConfig}
              theme={theme}
              canEditConfig={devMode}
            />
          </Suspense>
        ) : null}
      </>
    );
  }

  useEffect(() => {
    if (!authUser) return;
    const currentUser = authUser;

    async function loadInitialJson() {
      setAppLoading(true);
      try {
        const [items, combined, savedActionVariableValues] = await Promise.all([
          refreshSummaries(),
          getCombinedConfigs(),
          getUserActionVariableValues(),
        ]);
        setScriptsConfig(combined.scripts);
        setScriptsDirty(false);
        setActionVariableValues(
          Object.fromEntries(
            savedActionVariableValues.map((item) => [
              actionVariableValuesKey(item.site, item.vm, item.service, item.action),
              item.variables,
            ]),
          ),
        );

        if (activeTabKey === "users" && currentUser.is_local_admin) {
          setSelection({});
          return;
        }

        const restoredTab = activeTabKey === "home" ? undefined : tabs.find((tab) => tab.key === activeTabKey);
        if (restoredTab?.kind === "scripts") {
          if (!currentUser.is_dev) {
            setTabs((current) => current.filter((tab) => tab.kind !== "scripts"));
            setActiveTabKey("home");
            return;
          }
          setSelection({});
          return;
        }
        const restoredSite = restoredTab?.selection.site;
        if (restoredSite) {
          const restoredConfig = combined.configs[restoredSite];
          if (restoredConfig) {
            setConfig(restoredConfig);
            setSelection(restoredTab.selection);
            setDirty(false);
            return;
          }
          setTabs((current) => current.filter((tab) => tab.selection.site !== restoredSite));
          setActiveTabKey("home");
          setSelection({});
        }

        if (activeTabKey !== "home") {
          setActiveTabKey("home");
        }
        if (items.length > 0) {
          const firstConfig = combined.configs[items[0].site];
          if (firstConfig) {
            setConfig(firstConfig);
            setSelection({ site: firstConfig.site });
            setDirty(false);
            return;
          }
          await loadSite(items[0].site);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setAppLoading(false);
      }
    }

    void loadInitialJson();
  }, [authUser]);

  if (authUser === undefined || (authUser && appLoading)) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <h1>Ops Tool</h1>
          <p className="muted">Loading...</p>
        </section>
      </main>
    );
  }

  if (authUser === null) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="auth-title">
            <div>
              <h1>Ops Tool</h1>
              <p>Sign in with your local or Active Directory account.</p>
            </div>
            <button
              type="button"
              className="theme-toggle"
              onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? "Light" : "Dark"}
            </button>
          </div>
          {loginError ? <div className="error-banner compact">{loginError}</div> : null}
          <form className="auth-form" onSubmit={submitLogin}>
            <label>
              Domain
              <input
                autoComplete="organization"
                autoFocus
                value={loginDc}
                onChange={(event) => setLoginDc(event.target.value)}
                disabled={loginLoading}
                required
              />
            </label>
            <label>
              Username
              <input
                autoComplete="username"
                value={loginName}
                onChange={(event) => setLoginName(event.target.value)}
                disabled={loginLoading}
                required
              />
            </label>
            <label>
              Password
              <input
                autoComplete="current-password"
                type="password"
                value={loginPassword}
                onChange={(event) => setLoginPassword(event.target.value)}
                disabled={loginLoading}
                required
              />
            </label>
            <button className="primary" type="submit" disabled={loginLoading}>
              {loginLoading ? "Signing in..." : "Sign in"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <button
            aria-controls="workspace-navigation"
            aria-expanded={navigationOpen}
            aria-label="Open navigation menu"
            className="hamburger-button"
            onClick={() => setNavigationOpen((current) => !current)}
            ref={navigationButtonRef}
            type="button"
          >
            <span aria-hidden="true" />
            <span aria-hidden="true" />
            <span aria-hidden="true" />
          </button>
          <div>
            <h1>Ops Tool</h1>
            <p>{devMode ? "Maintain JSON configs, run SSH actions, and manage remote files." : "Run configured actions in standard mode."}</p>
          </div>
        </div>
        <div className="header-actions">
          <span className="current-user">
            {authUser.display_name || `${authUser.dc}\\${authUser.name}`} · {devMode ? "dev" : "non-dev"}
          </span>
          <button
            aria-expanded={commandOpen}
            aria-haspopup="dialog"
            className="command-trigger"
            onClick={() => void openCommandPalette()}
            type="button"
          >
            <span>Commands</span>
            <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
          </button>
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
          <button type="button" onClick={() => void logout()}>
            Sign out
          </button>
          {authUser.is_local_admin ? (
            <button type="button" onClick={openUsersPage}>
              Users
            </button>
          ) : null}
          {devMode ? (
            <>
              <button type="button" onClick={openConnectionDebugWindow}>
                Debug
              </button>
              <button onClick={reloadCurrentConfig} disabled={!config}>
                Reload JSON
              </button>
              <button className="primary" onClick={saveCurrentConfig} disabled={!config || !dirty}>
                Save JSON
              </button>
              {canCreateSite ? <button onClick={createSite}>New Site</button> : null}
            </>
          ) : null}
        </div>
      </header>

      <CommandPalette
        configs={commandConfigs}
        error={commandError}
        loading={commandLoading}
        onOpenChange={(open) => {
          if (open) {
            void openCommandPalette();
            return;
          }
          closeCommandPalette();
        }}
        onSelect={(nextSelection) => void selectCommand(nextSelection)}
        open={commandOpen}
      />

      <div
        className={navigationOpen ? "navigation-layer open" : "navigation-layer"}
        onClick={(event) => {
          if (event.target === event.currentTarget) setNavigationOpen(false);
        }}
        role="presentation"
      >
        <section
          aria-hidden={!navigationOpen}
          aria-label="Workspace navigation"
          aria-modal="true"
          className="navigation-drawer"
          id="workspace-navigation"
          ref={navigationDrawerRef}
          role="dialog"
        >
          <div className="navigation-title">
            <h2>Navigation</h2>
            <button aria-label="Close navigation menu" onClick={() => setNavigationOpen(false)} type="button">
              x
            </button>
          </div>
          <nav aria-label="Workspace">
            <ul className="navigation-list">
              {workspaceTabs.map((tab) => {
                const canClose = tabs.some((item) => item.key === tab.key && item.kind !== "scripts");
                return (
                  <li className={activeTabKey === tab.key ? "navigation-item active" : "navigation-item"} key={tab.key}>
                    <a
                      aria-current={activeTabKey === tab.key ? "page" : undefined}
                      href="#workspace-tabpanel"
                      onClick={(event) => {
                        event.preventDefault();
                        selectNavigationItem(tab.key);
                      }}
                    >
                      {tab.label}
                    </a>
                    {canClose ? (
                      <button
                        aria-label={`Close ${tab.label}`}
                        className="navigation-item-close"
                        onClick={() => closeTab(tab.key)}
                        title={`Close ${tab.label}`}
                        type="button"
                      >
                        x
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </nav>
        </section>
      </div>

      {error ? <div className="error-banner">{error}</div> : null}

      <div className="workspace">
        <div className="content-grid">
          <div
            aria-label="Workspace content"
            className="tab-panel"
            id="workspace-tabpanel"
            role="region"
            tabIndex={0}
          >
            {renderActiveTab()}
            <div className={activeTabKey === "home" || activeTabKey === "users" ? "hidden-runner" : ""}>
              <Suspense fallback={<section className="panel"><p className="muted">Loading action runner...</p></section>}>
                <LazyActionRunner
                  config={config}
                  selection={activeSelection}
                  devMode={devMode}
                  canRemoteAccess={canRemoteAccess}
                  actionVariableValues={actionVariableValues}
                  onSaveConfig={saveCurrentConfig}
                />
              </Suspense>
            </div>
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
