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
import { type FormEvent, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";

import {
  AUTH_REQUIRED_EVENT,
  getGlobalKeys,
  type GlobalKey,
  createActionConfig,
  createConfig,
  createServiceConfig,
  createTag,
  createVmConfig,
  deleteActionConfig,
  deleteConfig,
  deleteServiceConfig,
  deleteTag,
  deleteVmConfig,
  executionSocket,
  getConsoleState,
  getCurrentUser,
  getUserActionVariableValues,
  getVersion,
  login,
  logout,
  closeCurrentUserSftpConnections,
  renameActionConfig,
  renameConfig,
  renameServiceConfig,
  renameTag,
  renameVmConfig,
  runHealthChecks,
  runVmHealthChecks,
  saveConfig,
  serviceShellSocket,
  updateActionConfig,
  updateServiceConfig,
  updateSiteTag,
  updateSiteLinks,
  updateTagColor,
  updateVmConfig,
  vmShellSocket,
} from "./shared/api";
import { actionVariableValuesKey, getActionVariables, resolveActionVariableValues } from "./shared/actionConfig";
import { summarizeVmHealth, type HealthDisplayStatus, type ServiceHealthDisplay, type VMHealthDisplay } from "./shared/health";
import type {
  ActionValue,
  AuthUser,
  CombinedConfigsResponse,
  ScriptsConfig,
  Selection,
  ServiceConfig,
  SharedScript,
  SiteConfig,
  TagInfo,
  VersionInfo,
  VMConfig,
} from "./shared/types";
import {
  closeLoadedConsoleWorkspace,
  createConsoleSession,
  hasLoadedActiveConsoleSessions,
  isLoadedConsoleSessionActive,
  reserveConsoleWorkspaceWindow,
} from "./consoleWorkspaceLoader";
import { releaseActiveConnections } from "./connectionCleanup";
import { showEnglishUiConfirm, showEnglishUiPrompt, showUiAlert, showUiConfirm, showUiPrompt } from "./dialogs";
import { matchesFuzzySearch } from "./fuzzySearch";
import { englishFixedContext, fixedContext, resourceContext, siteCategory } from "./resourceContext";
import { buildSidebarTree, isSidebarNodeExpanded, tagTextColor, UNTAGGED_SIDEBAR_GROUP } from "./sidebarTree";
import {
  createServiceEditorDraft,
  saveServiceDraft,
  type ServiceEditorDraft,
} from "./serviceConfig";
import {
  createVmEditorDraft,
  saveVmDraft,
  type VmEditorDraft,
} from "./siteVmConfig";
import { ActionExecutionDialog } from "./components/ActionExecutionDialog";
import { SiteLinks } from "./components/SiteLinks";
import { TagManagement } from "./components/TagManagement";
import { AnnouncementCenter } from "./components/AnnouncementCenter";
const LazyKeysWorkspace = lazy(() => import("./components/KeysWorkspace").then((module) => ({ default: module.KeysWorkspace })));
const LazyAccessManagement = lazy(() =>
  import("./components/AccessManagement").then((module) => ({ default: module.AccessManagement })),
);
const LazyFileManager = lazy(() =>
  import("./components/FileManager").then((module) => ({ default: module.FileManager })),
);
const LazyJsonConfigEditor = lazy(() =>
  import("./components/JsonConfigEditor").then((module) => ({ default: module.JsonConfigEditor })),
);
const LazyScriptsWorkspace = lazy(() =>
  import("./components/ScriptsWorkspace").then((module) => ({ default: module.ScriptsWorkspace })),
);
const LazyConnectionDebug = lazy(() =>
  import("./components/ConnectionDebug").then((module) => ({ default: module.ConnectionDebug })),
);
const LazyActionEditor = lazy(() =>
  import("./components/ActionEditor").then((module) => ({ default: module.ActionEditor })),
);

type Workspace = "keys" | "dashboard" | "site" | "vm" | "users" | "scripts" | "debug" | "tags";
type VmTab = "overview" | "services" | "shell" | "files" | "config";
type StatusFilter = "all" | "problem" | HealthDisplayStatus;
type ThemeMode = "light" | "dark";

interface VmRow {
  site: string;
  tag: string;
  name: string;
  vm: VMConfig;
  status: HealthDisplayStatus;
  statusTitle: string;
}

const statusText: Record<HealthDisplayStatus, string> = {
  healthy: "健康",
  warning: "警告",
  unhealthy: "异常",
  checking: "检查中",
  unknown: "未知",
};

function colorForTag(colors: Record<string, string>, tag: string): string {
  return Object.prototype.hasOwnProperty.call(colors, tag) ? colors[tag] : "";
}

function vmKey(site: string, vm: string) {
  return `${site}/${vm}`;
}

function serviceKey(site: string, vm: string, service: string) {
  return `${site}/${vm}/${service}`;
}

function renameSiteInList(sites: string[], oldSite: string, newSite: string) {
  const oldKey = oldSite.toLowerCase();
  return sites.map((site) => site.toLowerCase() === oldKey ? newSite.toLowerCase() : site);
}

function renameActionValueKeys(
  values: Record<string, Record<string, string>>,
  oldSite: string,
  newSite: string,
) {
  return Object.fromEntries(Object.entries(values).map(([key, variables]) => {
    const parts: unknown = JSON.parse(key);
    if (
      Array.isArray(parts)
      && parts.length === 4
      && parts.every((part) => typeof part === "string")
      && parts[0] === oldSite
    ) {
      return [actionVariableValuesKey(newSite, parts[1], parts[2], parts[3]), variables];
    }
    return [key, variables];
  }));
}

function renameVmActionValueKeys(
  values: Record<string, Record<string, string>>,
  site: string,
  vm: string,
  newVm: string,
) {
  return Object.fromEntries(Object.entries(values).map(([key, variables]) => {
    const parts: unknown = JSON.parse(key);
    if (
      Array.isArray(parts)
      && parts.length === 4
      && parts.every((part) => typeof part === "string")
      && parts[0] === site
      && parts[1] === vm
    ) {
      return [actionVariableValuesKey(site, newVm, parts[2], parts[3]), variables];
    }
    return [key, variables];
  }));
}

function renameServiceActionValueKeys(
  values: Record<string, Record<string, string>>,
  site: string,
  vm: string,
  service: string,
  newService: string,
) {
  return Object.fromEntries(Object.entries(values).map(([key, variables]) => {
    const parts: unknown = JSON.parse(key);
    if (
      Array.isArray(parts)
      && parts.length === 4
      && parts.every((part) => typeof part === "string")
      && parts[0] === site
      && parts[1] === vm
      && parts[2] === service
    ) {
      return [actionVariableValuesKey(site, vm, newService, parts[3]), variables];
    }
    return [key, variables];
  }));
}

function renameOneActionValueKey(
  values: Record<string, Record<string, string>>,
  site: string,
  vm: string,
  service: string,
  action: string,
  newAction: string,
) {
  return Object.fromEntries(Object.entries(values).map(([key, variables]) => {
    const parts: unknown = JSON.parse(key);
    if (
      Array.isArray(parts)
      && parts.length === 4
      && parts.every((part) => typeof part === "string")
      && parts[0] === site
      && parts[1] === vm
      && parts[2] === service
      && parts[3] === action
    ) {
      return [actionVariableValuesKey(site, vm, service, newAction), variables];
    }
    return [key, variables];
  }));
}

function filterActionValuesForConfig(
  values: Record<string, Record<string, string>>,
  config: SiteConfig,
) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 4 || !parts.every((part) => typeof part === "string")) {
      return true;
    }
    const [site, vm, service, action] = parts;
    if (site !== config.site) return true;
    return Object.prototype.hasOwnProperty.call(config.vms[vm]?.services[service]?.actions ?? {}, action);
  }));
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function canRemoteAccess(user: AuthUser, site: string) {
  return (
    user.is_dev || user.is_local_admin ||
    !user.read_only && (user.remote_access_all_sites ||
    user.remote_access_sites.some((allowed) => allowed.toLocaleLowerCase() === site.toLocaleLowerCase()))
  );
}

const LOGIN_IDENTITY_STORAGE_KEY = "operations-console-login-identity";

function savedLoginIdentity() {
  try {
    const value = JSON.parse(window.localStorage.getItem(LOGIN_IDENTITY_STORAGE_KEY) ?? "{}") as {
      dc?: unknown;
      name?: unknown;
    };
    return {
      dc: typeof value.dc === "string" && value.dc.trim() ? value.dc : "local",
      name: typeof value.name === "string" ? value.name : "",
    };
  } catch {
    return { dc: "local", name: "" };
  }
}

function rememberLoginIdentity(user: AuthUser) {
  try {
    window.localStorage.setItem(LOGIN_IDENTITY_STORAGE_KEY, JSON.stringify({
      dc: user.dc,
      name: user.name,
    }));
  } catch {
    // Login remains available when browser storage is disabled.
  }
}

function LoginScreen({ theme, onToggleTheme }: { theme: ThemeMode; onToggleTheme: () => void }) {
  const [initialIdentity] = useState(savedLoginIdentity);
  const [dc, setDc] = useState(initialIdentity.dc);
  const [name, setName] = useState(initialIdentity.name);
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const authenticatedUser = await login(dc.trim(), name.trim(), password);
      rememberLoginIdentity(authenticatedUser);
      window.dispatchEvent(new Event("operations-console:login"));
    } catch (reason) {
      setError(errorMessage(reason));
      setPassword("");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <div className="login-brand"><span className="brand-mark">OC</span><div><strong>Operations Console</strong><small>基础设施运维工作台</small></div><button className="theme-toggle login-theme-toggle" type="button" onClick={onToggleTheme}>{theme === "dark" ? "亮色" : "暗色"}</button></div>
        <div className="login-copy"><span className="eyebrow">Secure Access</span><h1>登录运维控制台</h1><p>使用现有本地管理员或 Active Directory 凭据登录。</p></div>
        <form onSubmit={submit}>
          <label>域<input value={dc} onChange={(event) => setDc(event.target.value)} autoComplete="organization" /></label>
          <label>用户名<input value={name} onChange={(event) => setName(event.target.value)} autoComplete="username" autoFocus={!initialIdentity.name} /></label>
          <label>密码<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" autoFocus={Boolean(initialIdentity.name)} /></label>
          {error && <div className="error-banner">{error}</div>}
          <button className="button primary login-button" type="submit" disabled={loading || !dc.trim() || !name.trim() || !password}>{loading ? "正在登录..." : "登录"}</button>
        </form>
      </section>
    </main>
  );
}

export function OperationsConsole() {
  const [user, setUser] = useState<AuthUser | null>();
  const [data, setData] = useState<CombinedConfigsResponse>({ configs: {}, scripts: { scripts: [] }, tag_colors: {}, tags: [] });
  const [actionValues, setActionValues] = useState<Record<string, Record<string, string>>>({});
  const [workspace, setWorkspace] = useState<Workspace>("dashboard");
  const englishWorkspace = ["tags", "users", "debug", "keys", "scripts"].includes(workspace);
  const [vmTab, setVmTab] = useState<VmTab>("overview");
  const [selection, setSelection] = useState<Selection>({});
  const [expandedSites, setExpandedSites] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [healthByVm, setHealthByVm] = useState<Record<string, VMHealthDisplay>>({});
  const [healthByService, setHealthByService] = useState<Record<string, ServiceHealthDisplay>>({});
  const [checking, setChecking] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selectedAction, setSelectedAction] = useState<Required<Pick<Selection, "site" | "vm" | "service" | "action">> | null>(null);
  const [serviceFilter, setServiceFilter] = useState("");
  const [shellTarget, setShellTarget] = useState("vm");
  const [editorDirty, setEditorDirty] = useState(false);
  const [versionInfo, setVersionInfo] = useState<VersionInfo>();
  const [aboutOpen, setAboutOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return window.localStorage.getItem("operations-console-theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });

  useEffect(() => {
    function authenticationRequired() {
      resetSessionState(null);
      setError("会话已过期，请重新登录。");
    }
    function loginCompleted() {
      void initialize();
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, authenticationRequired);
    window.addEventListener("operations-console:login", loginCompleted);
    const confirmPageClose = (event: BeforeUnloadEvent) => {
      if (!hasLoadedActiveConsoleSessions()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const closePageConnections = () => closeLoadedConsoleWorkspace();
    window.addEventListener("beforeunload", confirmPageClose);
    window.addEventListener("pagehide", closePageConnections);
    void initialize();
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, authenticationRequired);
      window.removeEventListener("operations-console:login", loginCompleted);
      window.removeEventListener("beforeunload", confirmPageClose);
      window.removeEventListener("pagehide", closePageConnections);
      closeLoadedConsoleWorkspace();
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    try {
      window.localStorage.setItem("operations-console-theme", theme);
    } catch {
      // Theme persistence is optional in restricted browser contexts.
    }
  }, [theme]);

  function applyConsoleState(
    combined: CombinedConfigsResponse,
    storedValues: Awaited<ReturnType<typeof getUserActionVariableValues>>,
  ) {
    setData(combined);
    setActionValues(Object.fromEntries(storedValues.map((item) => [
      actionVariableValuesKey(item.site, item.vm, item.service, item.action),
      item.variables,
    ])));
    const currentConfig = selection.site ? combined.configs[selection.site] : undefined;
    const currentVm = selection.vm ? currentConfig?.vms[selection.vm] : undefined;
    if (selection.site && !currentConfig) {
      setWorkspace("dashboard");
      setSelection({});
      setSelectedAction(null);
      setShellTarget("vm");
    } else if (selection.vm && !currentVm) {
      setWorkspace("site");
      setSelection({ site: selection.site });
      setSelectedAction(null);
      setShellTarget("vm");
    } else {
      setSelectedAction((current) => {
        if (!current) return null;
        const service = combined.configs[current.site]?.vms[current.vm]?.services[current.service];
        return service && Object.prototype.hasOwnProperty.call(service.actions, current.action) ? current : null;
      });
      setShellTarget((current) => current === "vm" || currentVm?.services[current] ? current : "vm");
    }
  }

  async function initialize() {
    setLoading(true);
    setError("");
    resetSessionState(undefined);
    let currentUser: AuthUser;
    try {
      currentUser = await getCurrentUser();
    } catch {
      closeLoadedConsoleWorkspace();
      setUser(null);
      setLoading(false);
      return;
    }

    try {
      const [consoleState, version] = await Promise.all([
        getConsoleState(),
        getVersion().catch(() => undefined),
      ]);
      const combined = consoleState.combined;
      applyConsoleState(combined, consoleState.action_variable_values);
      setVersionInfo(version);
      setUser(currentUser);
    } catch (reason) {
      setData({ configs: {}, scripts: { scripts: [] }, tag_colors: {}, tags: [] });
      setActionValues({});
      setUser(currentUser);
      setError(`加载运维配置失败：${errorMessage(reason)}`);
    } finally {
      setLoading(false);
    }
  }

  async function reloadData() {
    if (!(await confirmDiscard())) return;
    setLoading(true);
    setError("");
    try {
      const [consoleState, version] = await Promise.all([
        getConsoleState(),
        getVersion().catch(() => undefined),
      ]);
      applyConsoleState(consoleState.combined, consoleState.action_variable_values);
      setEditorDirty(false);
      if (version) setVersionInfo(version);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoading(false);
    }
  }

  const vmRows = useMemo<VmRow[]>(() => Object.values(data.configs).flatMap((config) =>
    Object.entries(config.vms).map(([name, vm]) => {
      const summary = summarizeVmHealth(config.site, name, vm, healthByVm[vmKey(config.site, name)], healthByService);
      return { site: config.site, tag: config.tag, name, vm, status: summary.status, statusTitle: summary.title };
    }),
  ), [data.configs, healthByService, healthByVm]);

  const filteredRows = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase();
    return vmRows.filter((row) => {
      const matchesSearch = !keyword || matchesFuzzySearch([row.name, row.site, row.tag, row.vm.ip], keyword);
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "problem"
          ? row.status === "unhealthy" || row.status === "warning"
          : row.status === statusFilter);
      return matchesSearch && matchesStatus;
    });
  }, [search, statusFilter, vmRows]);

  const sidebarGroups = useMemo(() => buildSidebarTree(data.configs, search), [data.configs, search]);

  const selectedConfig = selection.site ? data.configs[selection.site] : undefined;
  const selectedVm = selection.vm ? selectedConfig?.vms[selection.vm] : undefined;
  const selectedFileAccess = Boolean(user && selectedConfig && (user.is_dev || user.is_local_admin || user.file_access_all_sites || user.file_access_sites?.some((site) => site.toLocaleLowerCase() === selectedConfig.site.toLocaleLowerCase())));
  const selectedRemoteAccess = Boolean(user && selectedConfig && canRemoteAccess(user, selectedConfig.site));
  const siteTags = useMemo(
    () => Object.fromEntries(Object.values(data.configs).map((config) => [config.site, config.tag])),
    [data.configs],
  );

  async function openVm(site: string, vm: string, tab: VmTab = "overview") {
    const sameTarget =
      workspace === "vm" &&
      selection.site === site &&
      selection.vm === vm &&
      vmTab === tab;
    if (editorDirty && !sameTarget && !(await confirmDiscard())) return;
    setEditorDirty(false);
    setSelection({ site, vm });
    setWorkspace("vm");
    setVmTab(tab);
    setSelectedAction(null);
    setServiceFilter("");
    setShellTarget("vm");
  }

  async function openSite(site: string) {
    const sameTarget = workspace === "site" && selection.site === site;
    if (editorDirty && !sameTarget && !(await confirmDiscard())) return;
    setEditorDirty(false);
    setSelection({ site });
    setWorkspace("site");
    setSelectedAction(null);
    setServiceFilter("");
    setShellTarget("vm");
  }

  async function openService(site: string, vm: string, service: string) {
    const sameTarget =
      workspace === "vm" &&
      vmTab === "services" &&
      selection.site === site &&
      selection.vm === vm &&
      selectedAction === null &&
      shellTarget === service;
    if (editorDirty && !sameTarget && !(await confirmDiscard())) return;
    setEditorDirty(false);
    setSelection({ site, vm, service });
    setWorkspace("vm");
    setVmTab("services");
    setSelectedAction(null);
    setServiceFilter(service);
    setShellTarget(service);
  }

  async function openAction(site: string, vm: string, service: string, action: string) {
    const sameTarget =
      workspace === "vm" &&
      vmTab === "services" &&
      selection.site === site &&
      selection.vm === vm &&
      selectedAction?.service === service &&
      selectedAction.action === action;
    if (editorDirty && !sameTarget && !(await confirmDiscard())) return;
    setEditorDirty(false);
    setSelection({ site, vm, service, action });
    setWorkspace("vm");
    setVmTab("services");
    setSelectedAction({ site, vm, service, action });
    setServiceFilter(service);
    setShellTarget(service);
  }

  async function checkSite(site: string) {
    if (user?.read_only) return;
    setChecking(site);
    setError("");
    try {
      const response = await runHealthChecks(site);
      setHealthByVm((current) => ({ ...current, ...Object.fromEntries(response.vms.map((result) => [vmKey(result.site, result.vm), result])) }));
      setHealthByService((current) => ({ ...current, ...Object.fromEntries(response.services.map((result) => [serviceKey(result.site, result.vm, result.service), result])) }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setChecking("");
    }
  }

  async function checkVm(site: string, vm: string) {
    if (user?.read_only) return;
    const key = vmKey(site, vm);
    setChecking(key);
    setError("");
    try {
      const response = await runVmHealthChecks(site, vm);
      setHealthByVm((current) => ({ ...current, ...Object.fromEntries(response.vms.map((result) => [vmKey(result.site, result.vm), result])) }));
      setHealthByService((current) => ({ ...current, ...Object.fromEntries(response.services.map((result) => [serviceKey(result.site, result.vm, result.service), result])) }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setChecking("");
    }
  }

  async function checkVms(site: string, vms: string[]) {
    if (user?.read_only) return;
    if (vms.length === 0) return;
    setChecking(`batch:${site}`);
    setError("");
    const failures: string[] = [];
    try {
      for (const vm of vms) {
        try {
          const response = await runVmHealthChecks(site, vm);
          setHealthByVm((current) => ({ ...current, ...Object.fromEntries(response.vms.map((result) => [vmKey(result.site, result.vm), result])) }));
          setHealthByService((current) => ({ ...current, ...Object.fromEntries(response.services.map((result) => [serviceKey(result.site, result.vm, result.service), result])) }));
        } catch (reason) {
          failures.push(`${vm}: ${errorMessage(reason)}`);
        }
      }
      if (failures.length > 0) setError(`部分 VM 健康检查失败：${failures.join("；")}`);
    } finally {
      setChecking("");
    }
  }

  function applySavedSite(saved: SiteConfig, renamedVm?: { site: string; oldName: string; newName: string }) {
    setData((current) => ({ ...current, configs: { ...current.configs, [saved.site]: saved } }));
    setActionValues((current) => filterActionValuesForConfig(current, saved));
    setHealthByVm((current) => Object.fromEntries(Object.entries(current).filter(([key]) => {
      if (!key.startsWith(`${saved.site}/`)) return true;
      return Boolean(saved.vms[key.slice(saved.site.length + 1)]);
    })));
    setHealthByService((current) => Object.fromEntries(Object.entries(current).filter(([key]) => {
      if (!key.startsWith(`${saved.site}/`)) return true;
      const [vmName, serviceName] = key.slice(saved.site.length + 1).split("/", 2);
      return Boolean(saved.vms[vmName]?.services[serviceName]);
    })));
    const selectedVmName = renamedVm
      && selection.site === renamedVm.site
      && selection.vm === renamedVm.oldName
      ? renamedVm.newName
      : selection.vm;
    if (selection.site === saved.site && selectedVmName && !saved.vms[selectedVmName]) {
      setSelection({ site: saved.site });
      setSelectedAction(null);
      setWorkspace("site");
    } else if (renamedVm) {
      setSelection((current) => current.site === renamedVm.site && current.vm === renamedVm.oldName
        ? { ...current, vm: renamedVm.newName }
        : current);
      setSelectedAction((current) => current?.site === renamedVm.site && current.vm === renamedVm.oldName
        ? { ...current, vm: renamedVm.newName }
        : current);
    }
  }

  async function saveSiteRequest(
    request: () => Promise<SiteConfig>,
    beforeApply?: (saved: SiteConfig) => void,
    renamedVm?: { site: string; oldName: string; newName: string },
  ) {
    setSaving(true);
    setError("");
    try {
      const saved = await request();
      beforeApply?.(saved);
      applySavedSite(saved, renamedVm);
      return saved;
    } catch (reason) {
      setError(errorMessage(reason));
      throw reason;
    } finally {
      setSaving(false);
    }
  }

  async function saveSite(nextConfig: SiteConfig) {
    await saveSiteRequest(() => saveConfig(nextConfig));
  }

  async function editSiteTag(site: string) {
    const config = data.configs[site];
    if (!config) return;
    const nextTag = await showUiPrompt("站点分类（TAG）", config.tag, {
      context: resourceContext(config),
      placeholder: "留空表示未分类",
    });
    if (nextTag === null || nextTag.trim() === config.tag) return;
    const saved = await saveSiteRequest(() => updateSiteTag(site, nextTag.trim()));
    if (saved) {
      setExpandedSites((current) => ({
        ...current,
        [`tag:${saved.tag || UNTAGGED_SIDEBAR_GROUP}`]: true,
        [`site:${saved.site}`]: true,
      }));
    }
  }

  async function saveTagChange(request: () => Promise<unknown>) {
    setSaving(true);
    setError("");
    try {
      await request();
      const snapshot = await getConsoleState();
      applyConsoleState(snapshot.combined, snapshot.action_variable_values);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  async function addTag() {
    const tag = (await showEnglishUiPrompt("New tag name", "", { context: englishFixedContext("Tag Management", "Resource Categories") }))?.trim();
    if (!tag) return;
    await saveTagChange(() => createTag(tag, "#8b5cf6"));
  }

  async function editTagName(tag: TagInfo) {
    const newTag = (await showEnglishUiPrompt("New tag name", tag.name, { context: englishFixedContext("Tag Management", tag.name) }))?.trim();
    if (!newTag || newTag === tag.name) return;
    if (tag.site_count && !(await showEnglishUiConfirm(`Update the category of ${tag.site_count} sites to ${newTag}?`, {
      context: englishFixedContext("Tag Management", tag.name),
    }))) return;
    await saveTagChange(() => renameTag(tag.name, newTag));
  }

  async function removeTag(tag: TagInfo) {
    if (!(await showEnglishUiConfirm(`Delete tag ${tag.name}?`, {
      danger: true,
      context: englishFixedContext("Tag Management", tag.name),
    }))) return;
    await saveTagChange(() => deleteTag(tag.name));
  }

  async function createVm(site: string, vmName: string, vm: VMConfig) {
    await saveSiteRequest(() => createVmConfig(site, vmName, vm));
  }

  async function updateVm(site: string, vmName: string, vm: VMConfig) {
    await saveSiteRequest(() => updateVmConfig(site, vmName, vm));
  }

  async function renameVm(site: string, vmName: string, newVmName: string, vm: VMConfig) {
    await saveSiteRequest(
      () => renameVmConfig(site, vmName, newVmName, vm),
      () => {
        setActionValues((current) => renameVmActionValueKeys(current, site, vmName, newVmName));
        setData((current) => ({
          ...current,
          configs: Object.fromEntries(Object.entries(current.configs).map(([ownerSite, config]) => [
            ownerSite,
            {
              ...config,
              vms: Object.fromEntries(Object.entries(config.vms).map(([name, candidate]) => [
                name,
                candidate.jump_vm === vmName && (candidate.jump_site || ownerSite) === site
                  ? { ...candidate, jump_vm: newVmName }
                  : candidate,
              ])),
            },
          ])),
        }));
      },
      { site, oldName: vmName, newName: newVmName },
    );
  }

  async function removeVm(site: string, vmName: string) {
    await saveSiteRequest(() => deleteVmConfig(site, vmName));
  }

  async function createService(site: string, vmName: string, serviceName: string, service: ServiceConfig) {
    await saveSiteRequest(() => createServiceConfig(site, vmName, serviceName, service));
  }

  async function updateService(site: string, vmName: string, serviceName: string, service: ServiceConfig) {
    await saveSiteRequest(() => updateServiceConfig(site, vmName, serviceName, service));
  }

  async function renameService(site: string, vmName: string, serviceName: string, newServiceName: string, service: ServiceConfig) {
    await saveSiteRequest(
      () => renameServiceConfig(site, vmName, serviceName, newServiceName, service),
      () => {
        setActionValues((current) => renameServiceActionValueKeys(current, site, vmName, serviceName, newServiceName));
        setSelection((current) => current.site === site && current.vm === vmName && current.service === serviceName
          ? { ...current, service: newServiceName }
          : current);
        setServiceFilter((current) => current === serviceName ? newServiceName : current);
        setSelectedAction((current) => current?.site === site && current.vm === vmName && current.service === serviceName
          ? { ...current, service: newServiceName }
          : current);
        setShellTarget((current) => current === serviceName ? newServiceName : current);
      },
    );
  }

  async function removeService(site: string, vmName: string, serviceName: string) {
    await saveSiteRequest(() => deleteServiceConfig(site, vmName, serviceName));
    setSelection((current) => current.site === site && current.vm === vmName && current.service === serviceName
      ? { site, vm: vmName }
      : current);
    setServiceFilter((current) => current === serviceName ? "" : current);
  }

  async function updateAction(site: string, vmName: string, serviceName: string, actionName: string, action: ActionValue) {
    await saveSiteRequest(() => updateActionConfig(site, vmName, serviceName, actionName, action));
  }

  async function createAction(site: string, vmName: string, serviceName: string, actionName: string, action: ActionValue) {
    await saveSiteRequest(() => createActionConfig(site, vmName, serviceName, actionName, action));
  }

  async function renameAction(site: string, vmName: string, serviceName: string, actionName: string, newActionName: string, action: ActionValue) {
    await saveSiteRequest(
      () => renameActionConfig(site, vmName, serviceName, actionName, newActionName, action),
      () => {
        setActionValues((current) => renameOneActionValueKey(current, site, vmName, serviceName, actionName, newActionName));
        setSelectedAction((current) => current?.site === site
          && current.vm === vmName
          && current.service === serviceName
          && current.action === actionName
          ? { ...current, action: newActionName }
          : current);
      },
    );
  }

  async function removeAction(site: string, vmName: string, serviceName: string, actionName: string) {
    await saveSiteRequest(() => deleteActionConfig(site, vmName, serviceName, actionName));
  }

  async function createSite() {
    const site = await showUiPrompt("新站点名称", "", {
      context: fixedContext("资源管理", "资源：新站点"),
    });
    if (!site?.trim()) return;
    setError("");
    try {
      const created = await createConfig({ site: site.trim(), tag: "", vms: {} });
      setData((current) => ({ ...current, configs: { ...current.configs, [created.site]: created } }));
      setExpandedSites((current) => ({
        ...current,
        [`tag:${created.tag.trim() || UNTAGGED_SIDEBAR_GROUP}`]: true,
        [`site:${created.site}`]: true,
      }));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function renameSite(site: string) {
    const context = data.configs[site]
      ? resourceContext(data.configs[site])
      : fixedContext("资源管理", `站点：${site}`);
    const newSite = await showUiPrompt("新的站点名称", site, { context });
    if (!newSite?.trim() || newSite.trim() === site) return;
    if (!(await showUiConfirm(`确认将站点 ${site} 重命名为 ${newSite.trim()}？\n\n权限组和动作变量中的站点引用也会同步更新。`, { context }))) return;
    setSaving(true);
    setError("");
    try {
      const renamed = await renameConfig(site, newSite.trim());
      setData((current) => {
        const { [site]: _removed, ...configs } = current.configs;
        return {
          ...current,
          configs: Object.fromEntries(Object.entries({ ...configs, [renamed.site]: renamed }).map(
            ([configSite, config]) => [
              configSite,
              {
                ...config,
                vms: Object.fromEntries(Object.entries(config.vms).map(([vmName, vm]) => [
                  vmName,
                  vm.jump_site === site ? { ...vm, jump_site: renamed.site } : vm,
                ])),
              },
            ],
          )),
        };
      });
      setUser((current) => current ? {
        ...current,
        sites: renameSiteInList(current.sites, site, renamed.site),
        remote_access_sites: renameSiteInList(current.remote_access_sites, site, renamed.site),
        file_access_sites: renameSiteInList(current.file_access_sites ?? [], site, renamed.site),
      } : current);
      setHealthByVm((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${site}/`))));
      setHealthByService((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${site}/`))));
      setActionValues((current) => renameActionValueKeys(current, site, renamed.site));
      setExpandedSites((current) => {
        const { [`site:${site}`]: wasExpanded, ...remaining } = current;
        return { ...remaining, [`site:${renamed.site}`]: wasExpanded ?? true };
      });
      setSelection({ site: renamed.site });
      setWorkspace("site");
      try {
        const [currentUser, storedValues] = await Promise.all([
          getCurrentUser(),
          getUserActionVariableValues(),
        ]);
        setUser(currentUser);
        setActionValues(Object.fromEntries(storedValues.map((item) => [
          actionVariableValuesKey(item.site, item.vm, item.service, item.action),
          item.variables,
        ])));
      } catch (reason) {
        setError(`站点已重命名，但刷新用户状态失败：${errorMessage(reason)}`);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  async function removeSite(site: string) {
    const context = data.configs[site]
      ? resourceContext(data.configs[site])
      : fixedContext("资源管理", `站点：${site}`);
    if (!(await showUiConfirm(`确认删除站点 ${site} 及其配置？`, {
      danger: true,
      confirmLabel: "删除站点",
      context,
    }))) return;
    setSaving(true);
    setError("");
    try {
      await deleteConfig(site);
      setData((current) => {
        const { [site]: _removed, ...configs } = current.configs;
        return { ...current, configs };
      });
      setHealthByVm((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${site}/`))));
      setHealthByService((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(`${site}/`))));
      setExpandedSites((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== `site:${site}`)));
      setWorkspace("dashboard");
      setSelection({});
      setSelectedAction(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  async function endSession() {
    if (!(await confirmDiscard())) return;
    try {
      closeLoadedConsoleWorkspace();
      await releaseActiveConnections();
      await closeCurrentUserSftpConnections();
      await logout();
      resetSessionState(null);
    } catch (reason) {
      setError(`退出登录失败：${errorMessage(reason)}`);
    }
  }

  function resetSessionState(nextUser: AuthUser | null | undefined) {
    closeLoadedConsoleWorkspace();
    setUser(nextUser);
    setData({ configs: {}, scripts: { scripts: [] }, tag_colors: {}, tags: [] });
    setActionValues({});
    setWorkspace("dashboard");
    setVmTab("overview");
    setSelection({});
    setExpandedSites({});
    setSearch("");
    setStatusFilter("all");
    setHealthByVm({});
    setHealthByService({});
    setChecking("");
    setSelectedAction(null);
    setServiceFilter("");
    setShellTarget("vm");
    setEditorDirty(false);
    setVersionInfo(undefined);
    setAboutOpen(false);
  }

  async function confirmDiscard() {
    if (editorDirty && ["tags", "users", "debug", "keys", "scripts"].includes(workspace)) {
      return showEnglishUiConfirm("This page has unsaved changes. Discard them?", {
        danger: true, confirmLabel: "Discard Changes", context: currentWorkspaceContext(),
      });
    }
    return !editorDirty || showUiConfirm("当前页面有未保存修改，确定放弃这些修改吗？", {
      danger: true,
      confirmLabel: "放弃修改",
      context: currentWorkspaceContext(),
    });
  }

  function currentWorkspaceContext() {
    if (workspace === "tags") return englishFixedContext("Tag Management", "Workspace: Resource Categories");
    if (workspace === "keys") return englishFixedContext("Global Configuration", "Workspace: Global Keys");
    if (workspace === "scripts") return englishFixedContext("Developer Configuration", "Workspace: Shared Scripts");
    if (workspace === "users") return englishFixedContext("Administration", "Workspace: Users & Permissions");
    if (workspace === "debug") return englishFixedContext("Connection Debug", "Workspace: Connection Debug");
    if (selectedConfig) {
      return resourceContext(selectedConfig, {
        vm: selection.vm,
        service: selectedAction?.service || (shellTarget === "vm" ? undefined : shellTarget),
        action: selectedAction?.action,
      });
    }
    return fixedContext("资源管理", "工作区：资源总览");
  }

  async function changeWorkspace(nextWorkspace: Workspace) {
    if (workspace === nextWorkspace) return;
    if (!(await confirmDiscard())) return;
    if (nextWorkspace === "tags") {
      try {
        const snapshot = await getConsoleState();
        applyConsoleState(snapshot.combined, snapshot.action_variable_values);
      } catch (reason) {
        setError(errorMessage(reason));
        return;
      }
    }
    setEditorDirty(false);
    setWorkspace(nextWorkspace);
  }

  async function changeVmTab(nextTab: VmTab) {
    if (vmTab === nextTab) return;
    if (!(await confirmDiscard())) return;
    setEditorDirty(false);
    setVmTab(nextTab);
  }

  async function changeStatusFilter(nextFilter: StatusFilter) {
    if (!(await confirmDiscard())) return;
    setEditorDirty(false);
    setStatusFilter(nextFilter);
    setWorkspace("dashboard");
  }

  useEffect(() => {
    if (!aboutOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAboutOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [aboutOpen]);

  if (user === undefined || loading && !user) {
    return <div className="loading-screen"><span className="brand-mark">OC</span><strong>正在加载运维控制台...</strong></div>;
  }
  if (user === null) return <LoginScreen theme={theme} onToggleTheme={() => setTheme((current) => current === "dark" ? "light" : "dark")} />;

  const healthyCount = vmRows.filter((row) => row.status === "healthy").length;
  const unhealthyCount = vmRows.filter((row) => row.status === "unhealthy" || row.status === "warning").length;
  const unknownCount = vmRows.filter((row) => row.status === "unknown").length;
  const checkingCount = vmRows.filter((row) => row.status === "checking").length;

  return (
    <div className="console-layout">
      <aside className="sidebar">
        <div className="sidebar-brand"><span className="brand-mark">OC</span><div><strong>Operations Console</strong><small>运维控制台</small></div></div>
        <button className={workspace === "dashboard" ? "sidebar-home active" : "sidebar-home"} type="button" onClick={() => void changeWorkspace("dashboard")}>
          <span>工作台</span><span>⌘</span>
        </button>
        <div className="sidebar-section">
          <div className="sidebar-label">资源视图</div>
          <button type="button" className={statusFilter === "all" ? "status-nav active" : "status-nav"} onClick={() => void changeStatusFilter("all")}><span><i className="status-dot neutral" />全部主机</span><strong>{vmRows.length}</strong></button>
          <button type="button" className={statusFilter === "healthy" ? "status-nav active" : "status-nav"} onClick={() => void changeStatusFilter("healthy")}><span><i className="status-dot healthy" />健康</span><strong>{healthyCount}</strong></button>
          <button type="button" className={statusFilter === "problem" ? "status-nav active" : "status-nav"} onClick={() => void changeStatusFilter("problem")}><span><i className="status-dot unhealthy" />异常/警告</span><strong>{unhealthyCount}</strong></button>
          <button type="button" className={statusFilter === "unknown" ? "status-nav active" : "status-nav"} onClick={() => void changeStatusFilter("unknown")}><span><i className="status-dot unknown" />未知</span><strong>{unknownCount}</strong></button>
          {checkingCount > 0 && <button type="button" className={statusFilter === "checking" ? "status-nav active" : "status-nav"} onClick={() => void changeStatusFilter("checking")}><span><i className="status-dot checking" />检查中</span><strong>{checkingCount}</strong></button>}
        </div>
        <div className="sidebar-section vm-tree-section">
          <div className="sidebar-label"><span>TAG 资源树</span><span>{Object.keys(data.configs).length}</span></div>
          <div className="sidebar-search"><span>⌕</span><input aria-label="搜索资源" placeholder="搜索 TAG / Site / VM / 服务" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
          <div className="vm-tree">
            {sidebarGroups.map((group) => {
              const tagKey = `tag:${group.tag}`;
              const tagExpanded = isSidebarNodeExpanded(expandedSites, tagKey, search);
              const tagColor = colorForTag(data.tag_colors, group.tag);
              return <div className="tree-tag-group" key={group.tag}>
                <button className={tagColor ? "tree-tag-header has-color" : "tree-tag-header"} type="button"
                  style={tagColor ? { backgroundColor: tagColor, color: tagTextColor(tagColor) } : undefined}
                  onClick={() => setExpandedSites((current) => ({ ...current, [tagKey]: !tagExpanded }))}>
                  <span><i>{tagExpanded ? "▾" : "▸"}</i><strong>{group.tag}</strong></span><b>{group.sites.length}</b>
                </button>
                {tagExpanded && <div className="tree-sites">
                  {group.sites.map(({ config, vms }) => {
                    const siteKey = `site:${config.site}`;
                    const siteExpanded = isSidebarNodeExpanded(expandedSites, siteKey, search);
                    const siteActive = workspace === "site" && selection.site === config.site;
                    return <div className="tree-group" key={config.site}>
                      <div className={siteActive ? "tree-site-row active" : "tree-site-row"}>
                        <button className="tree-node-toggle" type="button" aria-label={`${siteExpanded ? "收起" : "展开"} ${config.site}`} onClick={() => setExpandedSites((current) => ({ ...current, [siteKey]: !siteExpanded }))}>{siteExpanded ? "▾" : "▸"}</button>
                        <button className="tree-site-main" type="button" onClick={() => void openSite(config.site)}>
                          <strong>{config.site}</strong><b>{Object.keys(config.vms).length}</b>
                        </button>
                      </div>
                      {siteExpanded && <div className="tree-vms">
                        {vms.map(({ name: vmName, vm, services }) => {
                          const row = vmRows.find((item) => item.site === config.site && item.name === vmName);
                          const vmTreeKey = `vm:${config.site}/${vmName}`;
                          const vmExpanded = isSidebarNodeExpanded(expandedSites, vmTreeKey, search);
                          const vmActive = selection.site === config.site && selection.vm === vmName && !selectedAction;
                          return <div className="tree-resource-node" key={vmName}>
                            <div className={vmActive ? "tree-resource-row vm active" : "tree-resource-row vm"}>
                              <button className="tree-node-toggle" type="button" aria-label={`${vmExpanded ? "收起" : "展开"} ${vmName}`} onClick={() => setExpandedSites((current) => ({ ...current, [vmTreeKey]: !vmExpanded }))}>{vmExpanded ? "▾" : "▸"}</button>
                              <button className="tree-node-main" type="button" onClick={() => void openVm(config.site, vmName)} title={row?.statusTitle}>
                                <span><i className={`status-dot ${row?.status ?? "unknown"}`} />{vmName}</span><small>{statusText[row?.status ?? "unknown"]}</small>
                              </button>
                            </div>
                            {vmExpanded && <div className="tree-services">
                              {services.map(({ name: serviceName, service, actions }) => {
                                const serviceTreeKey = `service:${config.site}/${vmName}/${serviceName}`;
                                const serviceExpanded = isSidebarNodeExpanded(expandedSites, serviceTreeKey, search);
                                const serviceActive = selection.site === config.site && selection.vm === vmName && selection.service === serviceName && !selectedAction;
                                return <div className="tree-resource-node" key={serviceName}>
                                  <div className={serviceActive ? "tree-resource-row service active" : "tree-resource-row service"}>
                                    <button className="tree-node-toggle" type="button" aria-label={`${serviceExpanded ? "收起" : "展开"} ${serviceName}`} onClick={() => setExpandedSites((current) => ({ ...current, [serviceTreeKey]: !serviceExpanded }))}>{serviceExpanded ? "▾" : "▸"}</button>
                                    <button className="tree-node-main" type="button" onClick={() => void openService(config.site, vmName, serviceName)}><span>{serviceName}</span><small>{service.use_sudo ? `sudo · ${actions.length}` : actions.length}</small></button>
                                  </div>
                                  {serviceExpanded && <div className="tree-actions">
                                    {actions.map((actionName) => {
                                      const actionActive = selectedAction?.site === config.site && selectedAction.vm === vmName && selectedAction.service === serviceName && selectedAction.action === actionName;
                                      return <button className={actionActive ? "tree-action active" : "tree-action"} type="button" key={actionName} onClick={() => void openAction(config.site, vmName, serviceName, actionName)}><span aria-hidden>▶</span>{actionName}</button>;
                                    })}
                                    {actions.length === 0 && <span className="tree-empty">没有动作</span>}
                                  </div>}
                                </div>;
                              })}
                              {services.length === 0 && <span className="tree-empty">没有服务</span>}
                            </div>}
                          </div>;
                        })}
                        {vms.length === 0 && <span className="tree-empty">没有匹配的 VM</span>}
                      </div>}
                    </div>;
                  })}
                </div>}
              </div>;
            })}
            {sidebarGroups.length === 0 && <span className="tree-empty">没有匹配的资源</span>}
          </div>
        </div>
        <div className="sidebar-system">
          {user.is_dev && <button className={workspace === "tags" ? "active" : ""} type="button" onClick={() => void changeWorkspace("tags")}>Tag Management</button>}
          {(user.is_dev || user.is_local_admin) && <button className={workspace === "users" ? "active" : ""} type="button" onClick={() => void changeWorkspace("users")}>Users & Permissions</button>}
          {user.is_dev && <button className={workspace === "debug" ? "active" : ""} type="button" onClick={() => void changeWorkspace("debug")}>Connection Debug</button>}
          {(user.is_local_admin || user.is_dev) && <button className={workspace === "keys" ? "active" : ""} type="button" onClick={() => void changeWorkspace("keys")}>Global Keys</button>}
          {user.is_dev && <button className={workspace === "scripts" ? "active" : ""} type="button" onClick={() => void changeWorkspace("scripts")}>Shared Scripts</button>}
        </div>
      </aside>

      <main className="main-area">
        <header className="top-header">
          <div className="header-context">
            <span>{workspace === "dashboard" ? "全局资源" : workspace === "site" ? selection.site : workspace === "tags" ? "Tag Management" : workspace === "users" ? "Users & Permissions" : workspace === "debug" ? "Connection Debug" : workspace === "scripts" ? "Shared Scripts" : workspace === "keys" ? "Global Keys" : `${selection.site} / ${selection.vm}`}</span>
            {user.is_dev && <span className="mode-badge">DEV</span>}
          </div>
          <div className="header-actions">
            <AnnouncementCenter key={user.id} user={user} />
            {user.is_dev && <button className="button" type="button" onClick={() => void createSite()}>{englishWorkspace ? "New Site" : "新建站点"}</button>}
            <button className="button" type="button" onClick={() => void reloadData()} disabled={loading}>{englishWorkspace ? (loading ? "Refreshing..." : "Refresh Configuration") : (loading ? "刷新中..." : "刷新配置")}</button>
            <button className="theme-toggle" type="button" onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}>{englishWorkspace ? (theme === "dark" ? "Light Mode" : "Dark Mode") : (theme === "dark" ? "亮色模式" : "暗色模式")}</button>
            {versionInfo && (
              <button
                type="button"
                className="version-badge"
                onClick={() => setAboutOpen(true)}
                aria-haspopup="dialog"
              >
                {versionInfo.version}
              </button>
            )}
            <div className="user-menu"><span className="avatar">{(user.display_name || user.name).slice(0, 1).toUpperCase()}</span><div><strong>{user.display_name || user.name}</strong><small>{user.dc}\{user.name}</small></div><button className="text-button" type="button" onClick={() => void endSession()}>{englishWorkspace ? "Sign Out" : "退出"}</button></div>
          </div>
        </header>
        {error && <div className="global-error"><span>{error}</span><button type="button" onClick={() => setError("")}>×</button></div>}
        <div className={`workspace-content${workspace === "vm" && vmTab === "files" ? " files-workspace" : ""}`}>
          {workspace === "dashboard" && (
            <Dashboard
              readOnly={Boolean(user.read_only)}
              rows={filteredRows}
              allRows={vmRows}
              search={search}
              statusFilter={statusFilter}
              checking={checking}
              onSearch={setSearch}
              onStatusFilter={setStatusFilter}
              onOpenVm={openVm}
              onCheckSite={checkSite}
            />
          )}
          {workspace === "debug" && user.is_dev && (
            <Suspense fallback={<div className="panel empty-state">Loading Connection Debug...</div>}>
              <LazyConnectionDebug siteTags={siteTags} />
            </Suspense>
          )}
          {workspace === "tags" && user.is_dev && <TagManagement tags={data.tags} saving={saving}
            onCreate={() => void addTag()} onRename={(tag) => void editTagName(tag)}
            onDelete={(tag) => void removeTag(tag)} onColor={(tag, color) => void saveTagChange(() => updateTagColor(tag, color))} />}
          {workspace === "site" && selectedConfig && (
            <SiteWorkspace
              user={user}
              config={selectedConfig}
              configs={data.configs}
              scripts={data.scripts.scripts}
              rows={vmRows.filter((row) => row.site === selectedConfig.site)}
              checking={checking}
              saving={saving}
              onOpenVm={openVm}
              onCheckAll={() => checkSite(selectedConfig.site)}
              onCheckSelected={(vms) => checkVms(selectedConfig.site, vms)}
              onCreateVm={(vmName, vm) => createVm(selectedConfig.site, vmName, vm)}
              onUpdateVm={(vmName, vm) => updateVm(selectedConfig.site, vmName, vm)}
              onRenameVm={(vmName, newVmName, vm) => renameVm(selectedConfig.site, vmName, newVmName, vm)}
              onDeleteVm={(vmName) => removeVm(selectedConfig.site, vmName)}
              onRename={() => renameSite(selectedConfig.site)}
              onSaveLinks={async (groups) => {
                await updateSiteLinks(selectedConfig.site, groups);
                setData((current) => ({ ...current, configs: { ...current.configs, [selectedConfig.site]: { ...current.configs[selectedConfig.site], link_groups: groups } } }));
              }}
              onUpdateTag={() => editSiteTag(selectedConfig.site)}
              onManageTags={() => changeWorkspace("tags")}
              onDelete={() => removeSite(selectedConfig.site)}
              onReload={reloadData}
            />
          )}
          {workspace === "vm" && selectedConfig && selectedVm && (
            <VmWorkspace
              user={user}
              config={selectedConfig}
              vmName={selection.vm as string}
              vm={selectedVm}
              tab={vmTab}
              healthByVm={healthByVm}
              healthByService={healthByService}
              checking={checking === vmKey(selectedConfig.site, selection.vm as string)}
              canRemote={selectedRemoteAccess}
              canFiles={selectedFileAccess}
              selectedAction={selectedAction}
              serviceFilter={serviceFilter}
              actionValues={actionValues}
              scripts={data.scripts.scripts}
              shellTarget={shellTarget}
              saving={saving}
              onTab={changeVmTab}
              onCheck={() => void checkVm(selectedConfig.site, selection.vm as string)}
              onSelectAction={setSelectedAction}
              onServiceFilter={setServiceFilter}
              onActionValue={(key, values) => setActionValues((current) => ({ ...current, [key]: values }))}
              onShellTarget={setShellTarget}
              onSaveConfig={saveSite}
              onSaveAction={(serviceName, actionName, action) => updateAction(selectedConfig.site, selection.vm as string, serviceName, actionName, action)}
              onCreateService={(serviceName, service) => createService(selectedConfig.site, selection.vm as string, serviceName, service)}
              onUpdateService={(serviceName, service) => updateService(selectedConfig.site, selection.vm as string, serviceName, service)}
              onRenameService={(serviceName, newServiceName, service) => renameService(selectedConfig.site, selection.vm as string, serviceName, newServiceName, service)}
              onDeleteService={(serviceName) => removeService(selectedConfig.site, selection.vm as string, serviceName)}
              onDeleteSite={() => void removeSite(selectedConfig.site)}
              onEditorDirty={setEditorDirty}
              theme={theme}
              onCreateAction={(serviceName, actionName, action) => createAction(selectedConfig.site, selection.vm as string, serviceName, actionName, action)}
              onRenameAction={(serviceName, actionName, newActionName, action) => renameAction(selectedConfig.site, selection.vm as string, serviceName, actionName, newActionName, action)}
              onDeleteAction={(serviceName, actionName) => removeAction(selectedConfig.site, selection.vm as string, serviceName, actionName)}
            />
          )}
          {workspace === "users" && (user.is_dev || user.is_local_admin) && (
            <Suspense fallback={<div className="panel empty-state">Loading Users & Permissions...</div>}>
              <LazyAccessManagement sites={Object.keys(data.configs)} />
            </Suspense>
          )}
          {workspace === "keys" && (user.is_local_admin || user.is_dev) && (
            <Suspense fallback={<div className="panel empty-state">Loading Global Keys...</div>}>
              <LazyKeysWorkspace onDirtyChange={setEditorDirty} />
            </Suspense>
          )}
          {workspace === "scripts" && user.is_dev && (
            <Suspense fallback={<div className="panel empty-state">Loading Shared Scripts...</div>}>
              <LazyScriptsWorkspace scriptsConfig={data.scripts} onChange={(scripts: ScriptsConfig) => setData((current) => ({ ...current, scripts }))} onDirtyChange={setEditorDirty} theme={theme} />
            </Suspense>
          )}
        </div>
      </main>
      {aboutOpen && versionInfo && (
        <div className="about-backdrop" role="presentation" onClick={() => setAboutOpen(false)}>
          <section
            className="about-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="about-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="about-heading">
              <div>
                <span className="eyebrow">Operations Console</span>
                <h2 id="about-dialog-title">{englishWorkspace ? "About" : "关于"}</h2>
              </div>
              <button className="icon-close" type="button" onClick={() => setAboutOpen(false)} aria-label={englishWorkspace ? "Close About" : "关闭关于窗口"}>×</button>
            </div>
            <dl className="about-version-list">
              <div><dt>{englishWorkspace ? "Version" : "版本"}</dt><dd>{versionInfo.version}</dd></div>
              <div><dt>{englishWorkspace ? "Frontend Hash" : "前端 Hash"}</dt><dd>{versionInfo.frontend_hash}</dd></div>
              <div><dt>{englishWorkspace ? "Backend Hash" : "后端 Hash"}</dt><dd>{versionInfo.backend_hash}</dd></div>
              <div><dt>{englishWorkspace ? "Build Time" : "编译时间"}</dt><dd>{versionInfo.build_time}</dd></div>
            </dl>
            <div className="about-actions">
              <button className="button primary" type="button" onClick={() => setAboutOpen(false)}>{englishWorkspace ? "Close" : "关闭"}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

interface SiteWorkspaceProps {
  user: AuthUser;
  config: SiteConfig;
  configs: Record<string, SiteConfig>;
  scripts: SharedScript[];
  rows: VmRow[];
  checking: string;
  saving: boolean;
  onOpenVm: (site: string, vm: string, tab?: VmTab) => void;
  onCheckAll: () => Promise<void>;
  onCheckSelected: (vms: string[]) => Promise<void>;
  onCreateVm: (vmName: string, vm: VMConfig) => Promise<void>;
  onUpdateVm: (vmName: string, vm: VMConfig) => Promise<void>;
  onRenameVm: (vmName: string, newVmName: string, vm: VMConfig) => Promise<void>;
  onDeleteVm: (vmName: string) => Promise<void>;
  onRename: () => Promise<void>;
  onSaveLinks: (groups: import("./shared/types").SiteLinkGroup[]) => Promise<void>;
  onUpdateTag: () => Promise<void>;
  onManageTags: () => Promise<void>;
  onDelete: () => Promise<void>;
  onReload: () => Promise<void>;
}

interface VmEditorSession {
  originalName: string | null;
  draft: VmEditorDraft;
  error: string;
}

interface HealthCheckVariablesEditorProps {
  variables: Record<string, string>;
  saving: boolean;
  context: string;
  onChange: (variables: Record<string, string>) => void;
}

function HealthCheckVariablesEditor({
  variables,
  saving,
  context,
  onChange,
}: HealthCheckVariablesEditorProps) {
  async function addVariable() {
    const name = (await showUiPrompt("变量名称", "", {
      placeholder: "请输入共享脚本中的变量名",
      context,
    }))?.trim();
    if (!name) return;
    if (/[{}]/.test(name)) {
      await showUiAlert("变量名不能包含 { 或 }。", { context });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(variables, name)) {
      await showUiAlert(`变量 ${name} 已存在。`, { context });
      return;
    }
    onChange({ ...variables, [name]: "" });
  }

  async function renameVariable(name: string) {
    const nextName = (await showUiPrompt("新的变量名称", name, { context }))?.trim();
    if (!nextName || nextName === name) return;
    if (/[{}]/.test(nextName)) {
      await showUiAlert("变量名不能包含 { 或 }。", { context });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(variables, nextName)) {
      await showUiAlert(`变量 ${nextName} 已存在。`, { context });
      return;
    }
    onChange(Object.fromEntries(
      Object.entries(variables).map(([currentName, value]) => [
        currentName === name ? nextName : currentName,
        value,
      ]),
    ));
  }

  function deleteVariable(name: string) {
    const { [name]: _removed, ...remaining } = variables;
    onChange(remaining);
  }

  return (
    <div className="action-default-variables full-width">
      <div className="action-definition-heading compact">
        <div>
          <strong>健康检查变量</strong>
          <small>变量名对应共享脚本中的占位符，可按实际环境自由命名。</small>
        </div>
        <button className="button" type="button" disabled={saving} onClick={() => void addVariable()}>添加变量</button>
      </div>
      {Object.entries(variables).map(([name, value]) => (
        <div className="action-variable-edit-row" key={name}>
          <button className="text-button variable-key" type="button" disabled={saving} onClick={() => void renameVariable(name)}>{name}</button>
          <textarea rows={name === "checks" ? 6 : 2} value={value} disabled={saving} onChange={(event) => onChange({ ...variables, [name]: event.target.value })} />
          <button className="text-button danger-text" type="button" disabled={saving} onClick={() => deleteVariable(name)}>删除</button>
        </div>
      ))}
      {Object.keys(variables).length === 0 && <div className="empty-inline">没有健康检查变量</div>}
    </div>
  );
}

function SiteWorkspace({
  user,
  config,
  configs,
  scripts,
  rows,
  checking,
  saving,
  onOpenVm,
  onCheckAll,
  onCheckSelected,
  onCreateVm,
  onUpdateVm,
  onRenameVm,
  onDeleteVm,
  onRename,
  onSaveLinks,
  onUpdateTag,
  onManageTags,
  onDelete,
  onReload,
}: SiteWorkspaceProps) {
  const [ossOpening, setOssOpening] = useState(false);
  const [selectedVms, setSelectedVms] = useState<string[]>([]);
  const [globalKeys, setGlobalKeys] = useState<GlobalKey[]>([]);
  const [keyLoadError, setKeyLoadError] = useState("");
  const [vmEditor, setVmEditor] = useState<VmEditorSession | null>(null);
  useEffect(() => {
    if (!vmEditor) return;
    let active = true;
    setGlobalKeys([]);
    setKeyLoadError("");
    getGlobalKeys().then((keys) => { if (active) setGlobalKeys(keys); }).catch((error) => { if (active) setKeyLoadError(String(error)); });
    return () => { active = false; };
  }, [Boolean(vmEditor)]);
  const vmNames = useMemo(() => rows.map((row) => row.name), [rows]);
  const vmNamesKey = vmNames.join("\u0000");
  const checkingSite = checking === config.site || checking === `batch:${config.site}`;
  const healthy = rows.filter((row) => row.status === "healthy").length;
  const problems = rows.filter((row) => row.status === "unhealthy" || row.status === "warning").length;
  const serviceCount = rows.reduce((total, row) => total + Object.keys(row.vm.services).length, 0);

  useEffect(() => {
    setSelectedVms((current) => current.filter((vm) => vmNames.includes(vm)));
  }, [config.site, vmNamesKey]);

  useEffect(() => {
    setVmEditor(null);
  }, [config.site]);

  useEffect(() => {
    if (!vmEditor) return undefined;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) setVmEditor(null);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [Boolean(vmEditor), saving]);

  function toggleVm(vm: string) {
    setSelectedVms((current) => current.includes(vm) ? current.filter((name) => name !== vm) : [...current, vm]);
  }

  function updateVmDraft(values: Partial<VmEditorDraft>) {
    setVmEditor((current) => current ? {
      ...current,
      draft: { ...current.draft, ...values },
      error: "",
    } : current);
  }

  async function submitVm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!vmEditor) return;
    try {
      const vmName = vmEditor.draft.name.trim();
      const nextConfig = saveVmDraft(config, vmEditor.originalName, vmEditor.draft, configs);
      if (vmEditor.originalName === null) {
        await onCreateVm(vmName, nextConfig.vms[vmName]);
      } else if (vmName !== vmEditor.originalName) {
        await onRenameVm(vmEditor.originalName, vmName, nextConfig.vms[vmName]);
      } else {
        await onUpdateVm(vmName, nextConfig.vms[vmName]);
      }
      setVmEditor(null);
    } catch (reason) {
      setVmEditor((current) => current ? { ...current, error: errorMessage(reason) } : current);
    }
  }

  async function removeVm(vmName: string) {
    if (!(await showUiConfirm(`确认删除 VM ${vmName}？\n\n该 VM 下的服务和动作配置也会一并删除。`, {
      danger: true,
      context: resourceContext(config, { vm: vmName }),
    }))) return;
    try {
      await onDeleteVm(vmName);
    } catch {
      // The shared save handler displays the server error.
    }
  }

  async function openOss() {
    const popup = reserveConsoleWorkspaceWindow();
    if (!popup) {
      await showUiAlert("浏览器阻止了工作区标签页，请允许本站打开新标签页后重试。", { context: config.site });
      return;
    }
    setOssOpening(true);
    try {
      const { openOssWorkspace } = await import("./ossWorkspace");
      if (!await openOssWorkspace(config.site, user.id, onReload, popup)) {
        throw new Error("无法打开 MinIO / OSS 工作区。");
      }
    } catch (reason) {
      if (!popup.closed && !popup.document.getElementById("console-root")) popup.close();
      await showUiAlert(`MinIO / OSS 工作区加载失败：${errorMessage(reason)}`, { context: config.site });
    } finally {
      setOssOpening(false);
    }
  }

  const canOperate = user.is_dev || user.is_local_admin || user.all_sites || user.sites.some((site) => site.toLowerCase() === config.site.toLowerCase());
  const canOss = canOperate && (user.is_dev || user.is_local_admin || user.oss_access_all_sites
    || user.oss_access_sites?.some((site) => site.toLowerCase() === config.site.toLowerCase()));
  if (!canOperate) return <div className="site-workspace">
    <div className="page-heading"><div><span className="eyebrow">Navigation</span><h1>{config.site}</h1><p>{config.tag || ""}</p></div>
      <SiteLinks site={config.site} groups={config.link_groups || []} editable={false} onSave={onSaveLinks} />
    </div>
    <section className="panel" style={{ padding: 24 }}>
      {(config.link_groups || []).map((group, index) => <section className="site-link-group" key={index}><h3>{group.name}</h3>
        {group.links.map((link, i) => <div className="site-link-row" key={i}>{/^https?:\/\//i.test(link.url) && <a href={link.url} target="_blank" rel="noopener noreferrer">{link.name} ↗</a>}<small>{link.url}</small></div>)}
      </section>)}
      {!config.link_groups?.length && <p>暂无常用链接</p>}
    </section>
  </div>;
  return (
    <div className="site-workspace">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Site Management</span>
          <h1>{config.site}</h1>
          <p>{config.tag || "未设置 TAG"} · 可查看站点资源并批量执行已配置的健康检查。</p>
        </div>
        <div className="button-row">
          <SiteLinks site={config.site} groups={config.link_groups || []} editable={user.is_dev} onSave={onSaveLinks} />
          {canOss && <button className="button" type="button" disabled={ossOpening} onClick={() => void openOss()}>{ossOpening ? "正在打开 OSS 管理…" : "OSS 管理"}</button>}
          <button className="button" type="button" disabled={user.read_only || checkingSite} onClick={() => void onCheckAll()}>
            {checking === config.site ? "全部检查中..." : "检查全部 VM"}
          </button>
          <button className="button primary-soft" type="button" disabled={user.read_only || checkingSite || selectedVms.length === 0} onClick={() => void onCheckSelected(selectedVms)}>
            {checking === `batch:${config.site}` ? "批量检查中..." : `检查已选 (${selectedVms.length})`}
          </button>
          {user.is_dev && <button className="button primary" type="button" disabled={saving || checkingSite} onClick={() => setVmEditor({ originalName: null, draft: createVmEditorDraft(), error: "" })}>新建 VM</button>}
          {user.is_dev && <button className="button" type="button" disabled={saving || checkingSite} onClick={() => void onUpdateTag()}>修改分类</button>}
          {user.is_dev && <button className="button" type="button" onClick={() => void onManageTags()}>管理 TAG</button>}
          {user.is_dev && <button className="button" type="button" disabled={saving || checkingSite} onClick={() => void onRename()}>修改站点名</button>}
          {user.is_dev && <button className="button danger-text" type="button" disabled={saving || checkingSite} onClick={() => void onDelete()}>删除站点</button>}
        </div>
      </div>

      <div className="summary-strip">
        <div><span>VM</span><strong>{rows.length}</strong><small>{selectedVms.length} 个已选择</small></div>
        <div><span>健康</span><strong className="success-text">{healthy}</strong><small>最近检查结果</small></div>
        <div><span>异常 / 警告</span><strong className="danger-copy">{problems}</strong><small>需要关注</small></div>
        <div><span>服务</span><strong>{serviceCount}</strong><small>站点内已配置服务</small></div>
      </div>

      <section className="panel site-vm-panel">
        <div className="table-toolbar">
          <div><h3>站点 VM</h3><span>选择多个 VM 后可顺序执行健康检查</span></div>
          <div className="button-row">
            <button className="text-button" type="button" onClick={() => setSelectedVms(selectedVms.length === vmNames.length ? [] : vmNames)}>
              {selectedVms.length === vmNames.length && vmNames.length > 0 ? "取消全选" : "选择全部"}
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th className="selection-column">选择</th><th>VM</th><th>IP</th><th>状态</th><th>服务</th><th>操作</th></tr></thead>
            <tbody>
              {rows.length === 0 ? <tr><td colSpan={6} className="empty-cell">该站点没有 VM</td></tr> : rows.map((row) => (
                <tr key={row.name}>
                  <td><input type="checkbox" checked={selectedVms.includes(row.name)} onChange={() => toggleVm(row.name)} aria-label={`选择 ${row.name}`} /></td>
                  <td><button className="table-link strong-link" type="button" onClick={() => onOpenVm(config.site, row.name)}>{row.name}</button></td>
                  <td className="monospace">{row.vm.ip || "无远程详情权限"}</td>
                  <td><span className={`status-pill ${row.status}`} title={row.statusTitle}><i className={`status-dot ${row.status}`} />{statusText[row.status]}</span></td>
                  <td>{Object.keys(row.vm.services).length}</td>
                  <td><div className="row-actions">
                    <button className="button table-action-button" type="button" onClick={() => onOpenVm(config.site, row.name)}>详情</button>
                    <button className="button table-action-button" type="button" onClick={() => onOpenVm(config.site, row.name, "services")}>服务</button>
                    {user.is_dev && <button className="button table-action-button" type="button" disabled={saving || checkingSite} onClick={() => setVmEditor({ originalName: row.name, draft: createVmEditorDraft(row.name, row.vm, config.site), error: "" })}>编辑</button>}
                    {user.is_dev && <button className="button table-action-button danger-text" type="button" disabled={saving || checkingSite} onClick={() => void removeVm(row.name)}>删除</button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {vmEditor && (
        <div className="vm-editor-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) setVmEditor(null);
        }}>
          <form className="vm-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="vm-editor-title" onSubmit={(event) => void submitVm(event)}>
            <div className="vm-editor-heading">
              <div>
                <span className="eyebrow">{vmEditor.originalName === null ? "Create Resource" : "Manage Resource"}</span>
                <h2 id="vm-editor-title">
                  {vmEditor.originalName === null ? "新建 VM" : `编辑 ${vmEditor.originalName}`} · {resourceContext(
                    config,
                    { vm: vmEditor.draft.name.trim() || "新建 VM" },
                  )}
                </h2>
                <p>
                  操作对象：{resourceContext(config, { vm: vmEditor.draft.name.trim() || "新建 VM" })}。
                  配置 SSH 连接信息。已有服务、动作和健康检查不会因编辑连接信息而改变。
                </p>
              </div>
              <button className="icon-close" type="button" aria-label="关闭" disabled={saving} onClick={() => setVmEditor(null)}>×</button>
            </div>
            {vmEditor.error && <div className="notice error-notice">{vmEditor.error}</div>}
            <div className="form-grid two-columns vm-editor-fields">
              <label>VM 名称<input required value={vmEditor.draft.name} disabled={saving} onChange={(event) => updateVmDraft({ name: event.target.value })} /></label>
              <label>IP 或主机名<input required value={vmEditor.draft.ip} disabled={saving} onChange={(event) => updateVmDraft({ ip: event.target.value })} placeholder="192.0.2.10 或 host.example.com" /></label>
              <label>SSH 用户<input required value={vmEditor.draft.user} disabled={saving} onChange={(event) => updateVmDraft({ user: event.target.value })} placeholder="root" /></label>
              <label>SSH 端口<input required type="number" min="1" max="65535" value={vmEditor.draft.port} disabled={saving} onChange={(event) => updateVmDraft({ port: event.target.value })} /></label>
              <label>SSH 跳板站点<select value={vmEditor.draft.jumpSite || config.site} disabled={saving} onChange={(event) => updateVmDraft({ jumpSite: event.target.value, jumpVm: "" })}>{!configs[vmEditor.draft.jumpSite || config.site] && <option value={vmEditor.draft.jumpSite}>{vmEditor.draft.jumpSite}（当前不可访问）</option>}{Object.values(configs).sort((left, right) => `${left.tag}/${left.site}`.localeCompare(`${right.tag}/${right.site}`)).map((siteConfig) => <option value={siteConfig.site} key={siteConfig.site}>{siteCategory(siteConfig)} / {siteConfig.site}</option>)}</select></label>
              <label>SSH 跳板 VM<select value={vmEditor.draft.jumpVm} disabled={saving} onChange={(event) => updateVmDraft({ jumpVm: event.target.value })}><option value="">不使用跳板，直接连接</option>{!configs[vmEditor.draft.jumpSite || config.site] && vmEditor.draft.jumpVm && <option value={vmEditor.draft.jumpVm}>{vmEditor.draft.jumpVm}（当前不可访问）</option>}{Object.entries(configs[vmEditor.draft.jumpSite || config.site]?.vms ?? {}).filter(([name, candidate]) => !((vmEditor.draft.jumpSite || config.site) === config.site && name === vmEditor.originalName) && !candidate.jump_vm).sort(([left], [right]) => left.localeCompare(right)).map(([name, candidate]) => <option value={name} key={name}>{name} · {candidate.ip}</option>)}</select></label>
              <label className="full-width">密码<input type="password" autoComplete="new-password" value={vmEditor.draft.password} disabled={saving} onChange={(event) => updateVmDraft({ password: event.target.value })} placeholder={vmEditor.originalName === null ? "可选" : "留空将清除密码"} /></label>
              <label className="full-width">OpenSSH 密钥<select value={vmEditor.draft.key} disabled={saving || Boolean(keyLoadError)} onChange={(event) => updateVmDraft({ key: event.target.value })}><option value="">不使用密钥</option>{globalKeys.filter((key) => key.format === "openssh").map((key) => <option key={key.alias} value={key.alias}>{key.alias}</option>)}</select></label>
              <label className="full-width">PuTTY 导出密钥<select value={vmEditor.draft.puttyKey} disabled={saving || Boolean(keyLoadError)} onChange={(event) => updateVmDraft({ puttyKey: event.target.value })}><option value="">不配置</option>{globalKeys.filter((key) => key.format === "putty").map((key) => <option key={key.alias} value={key.alias}>{key.alias}</option>)}</select></label>
              {keyLoadError && <p role="alert">密钥列表加载失败：{keyLoadError}</p>}
              <label className="full-width vm-health-toggle"><input type="checkbox" checked={vmEditor.draft.healthCheckEnabled} disabled={saving} onChange={(event) => updateVmDraft({ healthCheckEnabled: event.target.checked })} />启用 VM 健康检查</label>
              {vmEditor.draft.healthCheckEnabled && <>
                <label>脚本来源<select value={vmEditor.draft.healthCheckScriptId ? "shared" : "inline"} disabled={saving} onChange={(event) => updateVmDraft({ healthCheckScriptId: event.target.value === "shared" ? (vmEditor.draft.healthCheckScriptId || scripts[0]?.id || "") : "" })}><option value="inline">内联脚本</option><option value="shared" disabled={scripts.length === 0}>共享脚本</option></select></label>
                {vmEditor.draft.healthCheckScriptId
                  ? <label className="full-width">共享脚本<select required value={vmEditor.draft.healthCheckScriptId} disabled={saving} onChange={(event) => updateVmDraft({ healthCheckScriptId: event.target.value })}><option value="">选择共享脚本...</option>{scripts.map((script) => <option value={script.id} key={script.id}>{script.name} ({script.id})</option>)}</select></label>
                  : <label className="full-width">健康检查脚本<textarea required rows={4} value={vmEditor.draft.healthCheckScript} disabled={saving} onChange={(event) => updateVmDraft({ healthCheckScript: event.target.value })} placeholder="退出码为 0 表示健康" /></label>}
                <label>检查超时（秒）<input required type="number" min="1" max="300" value={vmEditor.draft.healthCheckTimeout} disabled={saving} onChange={(event) => updateVmDraft({ healthCheckTimeout: event.target.value })} /></label>
                <HealthCheckVariablesEditor variables={vmEditor.draft.healthCheckVariables} saving={saving} context={resourceContext(config, { vm: vmEditor.draft.name.trim() || "新建 VM" })} onChange={(healthCheckVariables) => updateVmDraft({ healthCheckVariables })} />
              </>}
            </div>
            <div className="vm-editor-actions">
              <span>必须配置密码或选择已有 OpenSSH 密钥。新密钥请先到“全局密钥”上传；PuTTY 密钥仅用于客户端导出。</span>
              <div className="button-row">
                <button className="button" type="button" disabled={saving} onClick={() => setVmEditor(null)}>取消</button>
                <button className="button primary" type="submit" disabled={saving}>{saving ? "保存中..." : "保存 VM"}</button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

interface DashboardProps {
  readOnly: boolean;
  rows: VmRow[];
  allRows: VmRow[];
  search: string;
  statusFilter: StatusFilter;
  checking: string;
  onSearch: (value: string) => void;
  onStatusFilter: (value: StatusFilter) => void;
  onOpenVm: (site: string, vm: string, tab?: VmTab) => void;
  onCheckSite: (site: string) => Promise<void>;
}

function Dashboard({ readOnly, rows, allRows, search, statusFilter, checking, onSearch, onStatusFilter, onOpenVm, onCheckSite }: DashboardProps) {
  const siteCount = new Set(allRows.map((row) => row.site)).size;
  const serviceCount = allRows.reduce((total, row) => total + Object.keys(row.vm.services).length, 0);
  const healthy = allRows.filter((row) => row.status === "healthy").length;
  const problems = allRows.filter((row) => row.status === "unhealthy" || row.status === "warning").length;
  return (
    <>
      <div className="page-heading"><div><span className="eyebrow">Infrastructure Overview</span><h1>运维工作台</h1><p>按现有站点配置、健康检查和服务动作组织资源。</p></div></div>
      <div className="summary-strip">
        <div><span>VM</span><strong>{allRows.length}</strong><small>{siteCount} 个站点</small></div>
        <div><span>健康</span><strong className="success-text">{healthy}</strong><small>来自健康检查结果</small></div>
        <div><span>异常 / 警告</span><strong className="danger-copy">{problems}</strong><small>需要关注</small></div>
        <div><span>已配置服务</span><strong>{serviceCount}</strong><small>来自当前配置</small></div>
      </div>
      <section className="panel">
        <div className="table-toolbar">
          <div><h3>VM 列表</h3><span>显示 {rows.length} / {allRows.length}</span></div>
          <div className="toolbar-controls">
            <div className="search-field"><span>⌕</span><input placeholder="搜索 VM / IP / 站点..." value={search} onChange={(event) => onSearch(event.target.value)} /></div>
            <select value={statusFilter} onChange={(event) => onStatusFilter(event.target.value as StatusFilter)}>
              <option value="all">全部状态</option><option value="problem">异常与警告</option><option value="healthy">健康</option><option value="warning">警告</option><option value="unhealthy">异常</option><option value="checking">检查中</option><option value="unknown">未知</option>
            </select>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>VM</th><th>分组</th><th>IP</th><th>状态</th><th>服务</th><th>SSH 用户</th><th>操作</th></tr></thead>
            <tbody>
              {rows.length === 0 ? <tr><td colSpan={7} className="empty-cell">没有匹配的 VM</td></tr> : rows.map((row) => (
                <tr key={`${row.site}/${row.name}`}>
                  <td><button className="table-link strong-link" type="button" onClick={() => onOpenVm(row.site, row.name)}>{row.name}</button></td>
                  <td><strong>{row.site}</strong><small>{row.tag || "—"}</small></td>
                  <td className="monospace">{row.vm.ip || "无远程详情权限"}</td>
                  <td><span className={`status-pill ${row.status}`} title={row.statusTitle}><i className={`status-dot ${row.status}`} />{statusText[row.status]}</span></td>
                  <td>{Object.keys(row.vm.services).length}</td>
                  <td>{row.vm.user || "—"}</td>
                  <td><div className="row-actions"><button className="button table-action-button" type="button" onClick={() => onOpenVm(row.site, row.name)}>详情</button><button className="button table-action-button" type="button" onClick={() => onOpenVm(row.site, row.name, "services")}>服务</button><button className="button table-action-button" type="button" onClick={() => void onCheckSite(row.site)} disabled={readOnly || checking === row.site}>检查分组</button></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

interface VmWorkspaceProps {
  user: AuthUser;
  config: SiteConfig;
  vmName: string;
  vm: VMConfig;
  tab: VmTab;
  healthByVm: Record<string, VMHealthDisplay>;
  healthByService: Record<string, ServiceHealthDisplay>;
  checking: boolean;
  canRemote: boolean;
  canFiles: boolean;
  selectedAction: Required<Pick<Selection, "site" | "vm" | "service" | "action">> | null;
  serviceFilter: string;
  actionValues: Record<string, Record<string, string>>;
  scripts: SharedScript[];
  shellTarget: string;
  saving: boolean;
  onTab: (tab: VmTab) => void;
  onCheck: () => void;
  onSelectAction: (selection: Required<Pick<Selection, "site" | "vm" | "service" | "action">> | null) => void;
  onServiceFilter: (value: string) => void;
  onActionValue: (key: string, values: Record<string, string>) => void;
  onShellTarget: (target: string) => void;
  onSaveConfig: (config: SiteConfig) => Promise<void>;
  onSaveAction: (serviceName: string, actionName: string, action: ActionValue) => Promise<void>;
  onCreateAction: (serviceName: string, actionName: string, action: ActionValue) => Promise<void>;
  onRenameAction: (serviceName: string, actionName: string, newActionName: string, action: ActionValue) => Promise<void>;
  onDeleteAction: (serviceName: string, actionName: string) => Promise<void>;
  onCreateService: (serviceName: string, service: ServiceConfig) => Promise<void>;
  onUpdateService: (serviceName: string, service: ServiceConfig) => Promise<void>;
  onRenameService: (serviceName: string, newServiceName: string, service: ServiceConfig) => Promise<void>;
  onDeleteService: (serviceName: string) => Promise<void>;
  onDeleteSite: () => void;
  onEditorDirty: (dirty: boolean) => void;
  theme: ThemeMode;
}

interface ServiceEditorSession {
  originalName: string | null;
  draft: ServiceEditorDraft;
  error: string;
}

function VmWorkspace(props: VmWorkspaceProps) {
  const [actionLaunching, setActionLaunching] = useState(false);
  const [actionConfirmOpen, setActionConfirmOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState("");
  const [serviceEditor, setServiceEditor] = useState<ServiceEditorSession | null>(null);
  const {
    user, config, vmName, vm, tab, healthByVm, healthByService, checking, canRemote, canFiles, selectedAction,
    serviceFilter, actionValues, scripts, shellTarget, saving, onTab, onCheck, onSelectAction, onServiceFilter,
    onActionValue, onShellTarget,
    onSaveConfig, onSaveAction, onCreateAction, onRenameAction, onDeleteAction,
    onCreateService, onUpdateService, onRenameService, onDeleteService, onDeleteSite, onEditorDirty, theme,
  } = props;
  const summary = summarizeVmHealth(config.site, vmName, vm, healthByVm[vmKey(config.site, vmName)], healthByService);
  const services = Object.entries(vm.services);
  const serviceFilterQuery = serviceFilter.trim();
  const visibleServices = services.filter(([serviceName, service]) =>
    !serviceFilterQuery || matchesFuzzySearch([serviceName, service.location], serviceFilterQuery),
  );
  const selectedService = selectedAction ? vm.services[selectedAction.service] : undefined;
  const action = selectedAction && selectedService ? selectedService.actions[selectedAction.action] : undefined;
  const actionValueKey = selectedAction ? actionVariableValuesKey(config.site, vmName, selectedAction.service, selectedAction.action) : "";
  const [actionDraft, setActionDraft] = useState<ActionValue | undefined>(action);
  const [actionDraftDirty, setActionDraftDirty] = useState(false);
  const effectiveAction = actionDraft ?? action;
  const selectedActionContext = selectedAction
    ? resourceContext(config, {
        vm: vmName,
        service: selectedAction.service,
        action: selectedAction.action,
      })
    : resourceContext(config, { vm: vmName });
  const resolvedValues = resolveActionVariableValues(effectiveAction, actionValues[actionValueKey]);
  const defaultFilePath = shellTarget !== "vm" ? vm.services[shellTarget]?.location || "." : ".";
  const fileService = shellTarget !== "vm" ? vm.services[shellTarget] : undefined;

  useEffect(() => {
    setActionDraft(action);
    setActionDraftDirty(false);
    setActionConfirmOpen(false);
    setActionNotice("");
    onEditorDirty(false);
  }, [actionValueKey]);

  useEffect(() => {
    if (!actionDraftDirty) setActionDraft(action);
  }, [action, actionDraftDirty]);

  useEffect(() => {
    setServiceEditor(null);
  }, [config.site, vmName]);

  useEffect(() => {
    if (!serviceEditor) return undefined;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) setServiceEditor(null);
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [Boolean(serviceEditor), saving]);

  function changeActionDraft(nextAction: ActionValue) {
    setActionDraft(nextAction);
    setActionDraftDirty(true);
    onEditorDirty(true);
  }

  async function saveActionDraft() {
    if (!selectedAction || !selectedService || actionDraft === undefined) return;
    await onSaveAction(selectedAction.service, selectedAction.action, actionDraft);
    setActionDraftDirty(false);
    onEditorDirty(false);
  }

  async function selectActionForDrawer(nextSelection: Required<Pick<Selection, "site" | "vm" | "service" | "action">> | null) {
    const isSameAction =
      nextSelection?.service === selectedAction?.service &&
      nextSelection?.action === selectedAction?.action;
    if (isSameAction) return true;
    if (
      actionDraftDirty &&
      !(await showUiConfirm("当前动作内容有未保存修改，确定放弃吗？", {
        danger: true,
        context: selectedActionContext,
      }))
    ) {
      return false;
    }
    setActionDraftDirty(false);
    onEditorDirty(false);
    onSelectAction(nextSelection);
    return true;
  }

  function updateServiceDraft(values: Partial<ServiceEditorDraft>) {
    setServiceEditor((current) => current ? {
      ...current,
      draft: { ...current.draft, ...values },
      error: "",
    } : current);
  }

  async function submitService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!serviceEditor) return;
    try {
      const existing = serviceEditor.originalName === null ? undefined : vm.services[serviceEditor.originalName];
      const prepared = saveServiceDraft(existing, serviceEditor.draft);
      if (
        serviceEditor.originalName !== null
        && prepared.name !== serviceEditor.originalName
        && selectedAction?.service === serviceEditor.originalName
        && actionDraftDirty
        && !(await showUiConfirm("当前服务动作有未保存修改，重命名服务会放弃这些修改，确定继续吗？", {
          danger: true,
          context: selectedActionContext,
        }))
      ) {
        return;
      }
      if (serviceEditor.originalName === null) {
        await onCreateService(prepared.name, prepared.config);
      } else if (prepared.name !== serviceEditor.originalName) {
        await onRenameService(serviceEditor.originalName, prepared.name, prepared.config);
        setActionDraftDirty(false);
        onEditorDirty(false);
      } else {
        await onUpdateService(prepared.name, prepared.config);
      }
      setServiceEditor(null);
    } catch (reason) {
      setServiceEditor((current) => current ? { ...current, error: errorMessage(reason) } : current);
    }
  }

  async function removeServiceConfig(serviceName: string) {
    if (
      selectedAction?.service === serviceName
      && actionDraftDirty
      && !(await showUiConfirm("当前服务动作有未保存修改，删除服务会放弃这些修改，确定继续吗？", {
        danger: true,
        context: selectedActionContext,
      }))
    ) {
      return;
    }
    if (!(await showUiConfirm(`确认删除服务 ${serviceName}？\n\n该服务下的全部动作配置也会一并删除。`, {
      danger: true,
      context: resourceContext(config, { vm: vmName, service: serviceName }),
    }))) return;
    try {
      await onDeleteService(serviceName);
      if (selectedAction?.service === serviceName) {
        setActionDraftDirty(false);
        onEditorDirty(false);
        onSelectAction(null);
      }
      if (shellTarget === serviceName) onShellTarget("vm");
    } catch {
      // The shared save handler displays the server error.
    }
  }

  async function createActionForService(serviceName: string) {
    const actionName = (await showUiPrompt("新动作名称", "", {
      placeholder: "请输入动作名称",
      context: resourceContext(config, { vm: vmName, service: serviceName }),
    }))?.trim();
    if (!actionName) return;
    if (actionName.includes("/") || actionName === "." || actionName === "..") {
      setActionNotice("动作名称不能包含 /，也不能是 . 或 ..。");
      return;
    }
    if (Object.prototype.hasOwnProperty.call(vm.services[serviceName]?.actions ?? {}, actionName)) {
      setActionNotice(`动作 ${actionName} 已存在。`);
      return;
    }
    try {
      await onCreateAction(serviceName, actionName, { script: "", variables: {} });
      onSelectAction({ site: config.site, vm: vmName, service: serviceName, action: actionName });
      setActionNotice("");
    } catch {
      // The shared save handler displays the server error.
    }
  }

  async function renameSelectedAction() {
    if (!selectedAction || effectiveAction === undefined) return;
    const newActionName = (await showUiPrompt("新的动作名称", selectedAction.action, {
      context: selectedActionContext,
    }))?.trim();
    if (!newActionName || newActionName === selectedAction.action) return;
    if (newActionName.includes("/") || newActionName === "." || newActionName === "..") {
      setActionNotice("动作名称不能包含 /，也不能是 . 或 ..。");
      return;
    }
    if (Object.prototype.hasOwnProperty.call(selectedService?.actions ?? {}, newActionName)) {
      setActionNotice(`动作 ${newActionName} 已存在。`);
      return;
    }
    try {
      await onRenameAction(selectedAction.service, selectedAction.action, newActionName, effectiveAction);
      setActionDraftDirty(false);
      onEditorDirty(false);
      setActionNotice("");
    } catch {
      // The shared save handler displays the server error.
    }
  }

  async function removeSelectedAction() {
    if (!selectedAction) return;
    if (!(await showUiConfirm(`确认删除动作 ${selectedAction.action}？`, {
      danger: true,
      context: selectedActionContext,
    }))) return;
    try {
      await onDeleteAction(selectedAction.service, selectedAction.action);
      setActionDraftDirty(false);
      onEditorDirty(false);
      onSelectAction(null);
      setActionNotice("");
    } catch {
      // The shared save handler displays the server error.
    }
  }

  function requestActionRun() {
    if (user.read_only || !selectedAction || effectiveAction === undefined || actionLaunching) return;
    const consoleKey = `action:${actionValueKey}`;
    if (isLoadedConsoleSessionActive(consoleKey)) {
      setActionNotice("该动作已经在终端工作区中准备或执行，请先查看现有虚拟标签。");
      return;
    }
    setActionNotice("");
    setActionConfirmOpen(true);
  }

  async function runSelectedAction() {
    if (user.read_only || !selectedAction || effectiveAction === undefined || actionLaunching) return;
    setActionConfirmOpen(false);
    const consoleKey = `action:${actionValueKey}`;
    if (isLoadedConsoleSessionActive(consoleKey)) {
      setActionNotice("该动作已经在终端工作区中准备或执行，请先查看现有虚拟标签。");
      return;
    }

    const popup = reserveConsoleWorkspaceWindow();
    if (!popup) {
      setActionNotice("浏览器阻止了终端标签页，请允许本站打开新标签页后重试。");
      return;
    }
    let session: Awaited<ReturnType<typeof createConsoleSession>>;
    try {
      session = await createConsoleSession({
        key: consoleKey,
        title: `${siteCategory(config)} / ${config.site} / ${vmName} / ${selectedAction.service} / ${selectedAction.action}`,
        context: selectedActionContext,
      }, popup);
    } catch (reason) {
      setActionNotice(`终端工作区加载失败：${errorMessage(reason)}`);
      return;
    }
    if (!session) {
      setActionNotice("该动作已经在终端工作区中准备或执行，请先查看现有虚拟标签。");
      return;
    }

    setActionLaunching(true);
    setActionNotice("");
    try {
      if (user.is_dev && actionDraftDirty) await saveActionDraft();
      session.connect(() =>
        executionSocket(
          config.site,
          vmName,
          selectedAction.service,
          selectedAction.action,
          resolvedValues,
        ),
      );
    } catch (reason) {
      session.fail(`动作启动失败：${errorMessage(reason)}`);
    } finally {
      setActionLaunching(false);
    }
  }

  async function openShellConsole() {
    const serviceName = shellTarget === "vm" ? undefined : shellTarget;
    const shellContext = resourceContext(config, { vm: vmName, service: serviceName });
    const popup = reserveConsoleWorkspaceWindow();
    if (!popup) {
      await showUiAlert("浏览器阻止了终端标签页，请允许本站打开新标签页后重试。", {
        context: shellContext,
      });
      return;
    }
    let session: Awaited<ReturnType<typeof createConsoleSession>>;
    try {
      session = await createConsoleSession({
        key: `shell:${config.site}/${vmName}/${shellTarget}`,
        reconnectable: true,
        title: serviceName
          ? `${siteCategory(config)} / ${config.site} / ${vmName} / ${serviceName}`
          : `${siteCategory(config)} / ${config.site} / ${vmName} / VM Shell`,
        context: shellContext,
      }, popup);
    } catch (reason) {
      await showUiAlert(`终端工作区加载失败：${errorMessage(reason)}`, { context: shellContext });
      return;
    }
    if (!session) {
      await showUiAlert("该 Shell 已经在终端工作区中准备或连接。", {
        context: shellContext,
      });
      return;
    }
    session.connect(() =>
      serviceName
        ? serviceShellSocket(config.site, vmName, serviceName)
        : vmShellSocket(config.site, vmName),
    );
  }

  return (
    <>
      <section className="vm-header">
        <div className="vm-title">
          <div><span className="eyebrow">{config.site}{config.tag ? ` · ${config.tag}` : ""}</span><div className="title-line"><h1>{vmName}</h1><span className={`status-pill ${summary.status}`} title={summary.title}><i className={`status-dot ${summary.status}`} />{statusText[summary.status]}</span></div><p>{vm.ip || "无远程详情权限"}{vm.user ? ` · ${vm.user}@SSH:${vm.port}` : ""}</p></div>
        </div>
        <div className="button-row">
          <button className="button" type="button" onClick={onCheck} disabled={user.read_only || checking}>{checking ? "检查中..." : "运行健康检查"}</button>
        </div>
      </section>
      <div className="tabs vm-tabs" role="tablist">
        <button className={tab === "overview" ? "active" : ""} type="button" onClick={() => onTab("overview")}>概览</button>
        <button className={tab === "services" ? "active" : ""} type="button" onClick={() => onTab("services")}>服务与动作</button>
        {canRemote && <button className={tab === "shell" ? "active" : ""} type="button" onClick={() => onTab("shell")}>Shell</button>}
        {canFiles && <button className={tab === "files" ? "active" : ""} type="button" onClick={() => onTab("files")}>文件</button>}
        {(user.is_local_admin || user.is_dev) && <button className={tab === "config" ? "active" : ""} type="button" onClick={() => onTab("config")}>配置</button>}
      </div>

      {tab === "overview" && <VmOverview config={config} vmName={vmName} vm={vm} healthByVm={healthByVm} healthByService={healthByService} />}
      {tab === "services" && (
        <div className="service-workspace">
          <section className="panel">
            <div className="panel-heading">
              <div><h3>服务</h3><p>服务状态只来自已配置的健康检查；操作只来自服务 actions。</p></div>
              <div className="button-row">
                <label className="service-filter-control">
                  <span>服务筛选</span>
                  <input type="search" value={serviceFilter} placeholder="服务名称 / 目录" onChange={(event) => onServiceFilter(event.target.value)} />
                </label>
                <span>显示 {visibleServices.length} / {services.length}</span>
                {user.is_dev && <button className="button primary-soft" type="button" disabled={saving} onClick={() => setServiceEditor({ originalName: null, draft: createServiceEditorDraft(), error: "" })}>新建服务</button>}
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>服务</th><th>状态</th><th>权限</th><th>工作目录</th><th>动作</th><th>Shell</th>{user.is_dev && <th>管理</th>}</tr></thead>
                <tbody>
                  {services.length === 0 ? <tr><td colSpan={user.is_dev ? 7 : 6} className="empty-cell">该 VM 未配置服务</td></tr> : visibleServices.length === 0 ? <tr><td colSpan={user.is_dev ? 7 : 6} className="empty-cell">没有匹配的服务</td></tr> : visibleServices.map(([serviceName, service]) => {
                    const health = healthByService[serviceKey(config.site, vmName, serviceName)];
                    const status = service.health_check ? health?.status ?? "unknown" : "unknown";
                    return <tr key={serviceName}>
                      <td><strong>{serviceName}</strong><small>{service.health_check ? "已配置健康检查" : "未配置健康检查"}</small></td>
                      <td><span className={`status-pill ${status}`}><i className={`status-dot ${status}`} />{statusText[status]}</span></td>
                      <td><span className={service.use_sudo ? "permission-badge sudo" : "permission-badge"}>{service.use_sudo ? "sudo" : "普通"}</span></td>
                      <td className="monospace">{service.location || "无远程详情权限"}</td>
                      <td><div className="action-buttons">{Object.keys(service.actions).map((actionName) => <button className={selectedAction?.service === serviceName && selectedAction.action === actionName ? "action-chip active" : "action-chip"} type="button" key={actionName} onClick={() => void selectActionForDrawer({ site: config.site, vm: vmName, service: serviceName, action: actionName })}>{actionName}</button>)}{Object.keys(service.actions).length === 0 && <span className="muted-text">无动作</span>}{user.is_dev && <button className="action-chip" type="button" disabled={saving} onClick={() => void createActionForService(serviceName)}>＋ 新建</button>}</div></td>
                      <td>{canRemote && <button className="button table-action-button" type="button" onClick={() => { onShellTarget(serviceName); onTab("shell"); }}>进入服务目录</button>}</td>
                      {user.is_dev && <td><div className="row-actions">
                        <button className="button table-action-button" type="button" disabled={saving} onClick={() => setServiceEditor({ originalName: serviceName, draft: createServiceEditorDraft(serviceName, service), error: "" })}>编辑</button>
                        <button className="button table-action-button danger-text" type="button" disabled={saving} onClick={() => void removeServiceConfig(serviceName)}>删除</button>
                      </div></td>}
                    </tr>;
                  })}
                </tbody>
              </table>
            </div>
          </section>
          {selectedAction && selectedService && action !== undefined && (
            <section className="action-drawer">
              <div className="drawer-heading">
                <div><span className="eyebrow">Action Execution</span><h3>{selectedAction.action} {selectedService.use_sudo && <span className="permission-badge sudo">sudo</span>}</h3><p>{config.site} / {vmName} / {selectedAction.service}</p></div>
                <div className="button-row">
                  {user.is_dev && <button className="button table-action-button" type="button" disabled={saving} onClick={() => void renameSelectedAction()}>重命名</button>}
                  {user.is_dev && <button className="button table-action-button danger-text" type="button" disabled={saving} onClick={() => void removeSelectedAction()}>删除</button>}
                  <button className="icon-close" type="button" onClick={() => void selectActionForDrawer(null)}>×</button>
                </div>
              </div>
              {user.is_dev && actionDraft !== undefined && (
                <Suspense fallback={<div className="empty-state">正在加载动作编辑器...</div>}>
                  <LazyActionEditor
                    action={actionDraft}
                    resourceContext={selectedActionContext}
                    scripts={scripts}
                    theme={theme}
                    saving={saving}
                    dirty={actionDraftDirty}
                    isLocalAdmin={user.is_dev || user.is_local_admin}
                    onChange={changeActionDraft}
                    onSave={() => void saveActionDraft()}
                  />
                </Suspense>
              )}
              {Object.keys(getActionVariables(effectiveAction)).length > 0 && <div className="action-variables">{Object.entries(resolvedValues).map(([name, value]) => <label key={name}>{name}<input value={value} onChange={(event) => onActionValue(actionValueKey, { ...resolvedValues, [name]: event.target.value })} /></label>)}</div>}
              <div className="external-console-card">
                <div className="external-console-visual">
                  <span>›_</span>
                  <div><strong>外部终端工作区</strong><small>动作输出将在独立浏览器标签页中打开，并作为一个虚拟终端标签保留。</small></div>
                </div>
                <button className="button primary action-run-button" type="button" onClick={requestActionRun} disabled={user.read_only || actionLaunching}>
                  {actionLaunching ? "正在准备..." : "在终端标签页执行"}
                </button>
              </div>
              {actionNotice && <div className="action-inline-notice" role="status">{actionNotice}</div>}
            </section>
          )}
        </div>
      )}
      {tab === "shell" && canRemote && (
        <section className="panel shell-launcher">
          <div className="shell-context-bar">
            <div><span className="eyebrow">SSH</span><strong>{config.site} / {vmName}</strong><small>{vm.ip} · {config.tag || "未设置标签"}</small></div>
            <label>Shell 目标<select value={shellTarget} onChange={(event) => onShellTarget(event.target.value)}><option value="vm">VM 根目录</option>{services.map(([serviceName]) => <option value={serviceName} key={serviceName}>{serviceName} 服务目录</option>)}</select></label>
          </div>
          <div className="shell-launcher-body">
            <div className="external-console-visual large">
              <span>›_</span>
              <div>
                <strong>{shellTarget === "vm" ? `${vmName} / VM Shell` : `${vmName} / ${shellTarget} / Service Shell`}</strong>
                <small>连接会在独立浏览器标签页中建立。之后打开的动作和 Shell 会话会成为该页面内的虚拟标签。</small>
              </div>
            </div>
            <button className="button primary" type="button" onClick={() => void openShellConsole()}>在终端标签页打开 Shell</button>
          </div>
        </section>
      )}
      {tab === "files" && canFiles && (
        <Suspense fallback={<div className="panel empty-state">正在加载文件管理器...</div>}>
          <LazyFileManager
            tag={config.tag}
            site={config.site}
            vm={vmName}
            initialPath={defaultFilePath}
            serviceName={shellTarget === "vm" ? undefined : shellTarget}
            readOnly={Boolean(user.read_only)}
            useSudo={Boolean(fileService?.use_sudo)}
            theme={theme}
            onDirtyChange={onEditorDirty}
          />
        </Suspense>
      )}
      {tab === "config" && (user.is_local_admin || user.is_dev) && <>
        <Suspense fallback={<div className="panel empty-state">正在加载配置编辑器...</div>}>
          <LazyJsonConfigEditor config={config} saving={saving} onSave={onSaveConfig} onDirtyChange={onEditorDirty} theme={theme} />
        </Suspense>
        <div className="danger-zone"><div><strong>删除站点</strong><p>删除后端站点配置文件及其入口。</p></div><button className="button danger-text" type="button" onClick={onDeleteSite}>删除 {config.site}</button></div>
      </>}
      {serviceEditor && (
        <div className="vm-editor-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !saving) setServiceEditor(null);
        }}>
          <form className="vm-editor-dialog service-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="service-editor-title" onSubmit={(event) => void submitService(event)}>
            <div className="vm-editor-heading">
              <div>
                <span className="eyebrow">{serviceEditor.originalName === null ? "Create Resource" : "Manage Resource"}</span>
                <h2 id="service-editor-title">
                  {serviceEditor.originalName === null ? "新建服务" : `编辑 ${serviceEditor.originalName}`} · {resourceContext(
                    config,
                    { vm: vmName, service: serviceEditor.draft.name.trim() || "新建服务" },
                  )}
                </h2>
                <p>
                  操作对象：{resourceContext(config, {
                    vm: vmName,
                    service: serviceEditor.draft.name.trim() || "新建服务",
                  })}。配置服务目录、sudo 策略和健康检查；已有动作会被保留。
                </p>
              </div>
              <button className="icon-close" type="button" aria-label="关闭" disabled={saving} onClick={() => setServiceEditor(null)}>×</button>
            </div>
            {serviceEditor.error && <div className="notice error-notice">{serviceEditor.error}</div>}
            <div className="form-grid two-columns vm-editor-fields">
              <label>服务名称<input required value={serviceEditor.draft.name} disabled={saving} onChange={(event) => updateServiceDraft({ name: event.target.value })} /></label>
              <label>工作目录<input required value={serviceEditor.draft.location} disabled={saving} onChange={(event) => updateServiceDraft({ location: event.target.value })} placeholder="/srv/service" /></label>
              <label className="full-width vm-health-toggle"><input type="checkbox" checked={serviceEditor.draft.useSudo} disabled={saving} onChange={(event) => updateServiceDraft({ useSudo: event.target.checked })} />文件保存和动作执行使用 sudo</label>
              <label className="full-width vm-health-toggle"><input type="checkbox" checked={serviceEditor.draft.healthCheckEnabled} disabled={saving} onChange={(event) => updateServiceDraft({ healthCheckEnabled: event.target.checked })} />启用服务健康检查</label>
              {serviceEditor.draft.healthCheckEnabled && <>
                <label>脚本来源<select value={serviceEditor.draft.healthCheckScriptId ? "shared" : "inline"} disabled={saving} onChange={(event) => updateServiceDraft({ healthCheckScriptId: event.target.value === "shared" ? (serviceEditor.draft.healthCheckScriptId || scripts[0]?.id || "") : "" })}><option value="inline">内联脚本</option><option value="shared" disabled={scripts.length === 0}>共享脚本</option></select></label>
                {serviceEditor.draft.healthCheckScriptId
                  ? <label className="full-width">共享脚本<select required value={serviceEditor.draft.healthCheckScriptId} disabled={saving} onChange={(event) => updateServiceDraft({ healthCheckScriptId: event.target.value })}><option value="">选择共享脚本...</option>{scripts.map((script) => <option value={script.id} key={script.id}>{script.name} ({script.id})</option>)}</select></label>
                  : <label className="full-width">健康检查脚本<textarea required rows={5} value={serviceEditor.draft.healthCheckScript} disabled={saving} onChange={(event) => updateServiceDraft({ healthCheckScript: event.target.value })} placeholder="退出码为 0 表示健康" /></label>}
                <label>检查超时（秒）<input required type="number" min="1" max="300" value={serviceEditor.draft.healthCheckTimeout} disabled={saving} onChange={(event) => updateServiceDraft({ healthCheckTimeout: event.target.value })} /></label>
                <HealthCheckVariablesEditor variables={serviceEditor.draft.healthCheckVariables} saving={saving} context={resourceContext(config, { vm: vmName, service: serviceEditor.draft.name.trim() || "新建服务" })} onChange={(healthCheckVariables) => updateServiceDraft({ healthCheckVariables })} />
              </>}
            </div>
            <div className="vm-editor-actions">
              <span>重命名服务时，已保存的动作变量引用会同步迁移。</span>
              <div className="button-row">
                <button className="button" type="button" disabled={saving} onClick={() => setServiceEditor(null)}>取消</button>
                <button className="button primary" type="submit" disabled={saving}>{saving ? "保存中..." : "保存服务"}</button>
              </div>
            </div>
          </form>
        </div>
      )}
      {actionConfirmOpen && selectedAction && (
        <ActionExecutionDialog
          action={selectedAction.action}
          target={`${siteCategory(config)} / ${config.site} / ${vmName} / ${selectedAction.service}`}
          context={selectedActionContext}
          useSudo={Boolean(selectedService?.use_sudo)}
          onCancel={() => setActionConfirmOpen(false)}
          onConfirm={() => void runSelectedAction()}
        />
      )}
    </>
  );
}

function VmOverview({ config, vmName, vm, healthByVm, healthByService }: {
  config: SiteConfig;
  vmName: string;
  vm: VMConfig;
  healthByVm: Record<string, VMHealthDisplay>;
  healthByService: Record<string, ServiceHealthDisplay>;
}) {
  const vmHealth = healthByVm[vmKey(config.site, vmName)];
  const serviceRows = Object.entries(vm.services);
  const configuredChecks = serviceRows.filter(([, service]) => service.health_check).length;
  const healthyServices = serviceRows.filter(([name, service]) => service.health_check && healthByService[serviceKey(config.site, vmName, name)]?.status === "healthy").length;
  return (
    <div className="overview-grid">
      <section className="panel overview-status">
        <div className="panel-heading"><div><h3>运行状态</h3><p>最近一次已执行健康检查的结果。</p></div></div>
        <div className="large-status"><i className={`status-dot ${vmHealth?.status ?? "unknown"}`} /><strong>{statusText[vmHealth?.status ?? "unknown"]}</strong><span>{vmHealth?.checked_at ? new Date(vmHealth.checked_at).toLocaleString() : "尚未执行 VM 健康检查"}</span></div>
        {(vmHealth?.error || vmHealth?.output) && <pre className="health-output">{vmHealth.error || vmHealth.output}</pre>}
      </section>
      <section className="panel metric-list">
        <div><span>已配置服务</span><strong>{serviceRows.length}</strong></div>
        <div><span>服务健康检查</span><strong>{configuredChecks}</strong></div>
        <div><span>健康服务</span><strong>{healthyServices} / {configuredChecks}</strong></div>
        <div><span>动作总数</span><strong>{serviceRows.reduce((total, [, service]) => total + Object.keys(service.actions).length, 0)}</strong></div>
      </section>
      <section className="panel info-panel">
        <div className="panel-heading"><div><h3>VM 基本信息</h3><p>仅展示当前 API 实际返回的字段。</p></div></div>
        <dl>
          <div><dt>VM 名称</dt><dd>{vmName}</dd></div><div><dt>站点 / 分组</dt><dd>{config.site}</dd></div><div><dt>标签</dt><dd>{config.tag || "—"}</dd></div><div><dt>IP</dt><dd>{vm.ip || "无远程详情权限"}</dd></div><div><dt>SSH 用户</dt><dd>{vm.user || "—"}</dd></div><div><dt>SSH 端口</dt><dd>{vm.port || "—"}</dd></div><div><dt>SSH 跳板</dt><dd>{vm.jump_vm ? `${vm.jump_site || config.site} / ${vm.jump_vm}` : "直接连接"}</dd></div><div><dt>密码凭据</dt><dd>{vm.password ? "已配置" : "未配置或不可见"}</dd></div><div><dt>密钥凭据</dt><dd>{vm.key_ref || vm.putty_key_ref || vm.key || vm.putty_key ? "已配置" : "未配置或不可见"}</dd></div>
        </dl>
      </section>
      <section className="panel service-health-list">
        <div className="panel-heading"><div><h3>服务健康</h3><p>没有健康检查的服务保持“未知”。</p></div></div>
        {serviceRows.map(([name, service]) => {
          const health = healthByService[serviceKey(config.site, vmName, name)];
          const status = service.health_check ? health?.status ?? "unknown" : "unknown";
          return <div className="health-row" key={name}><span><i className={`status-dot ${status}`} /><strong>{name}</strong></span><span>{statusText[status]}</span></div>;
        })}
        {serviceRows.length === 0 && <div className="empty-cell">未配置服务</div>}
      </section>
    </div>
  );
}
