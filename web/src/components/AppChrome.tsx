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
import type { FormEvent, Ref } from "react";

import type { AuthUser, VersionInfo } from "../types";

export type ThemeMode = "light" | "dark";

export function AppLoadingScreen() {
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <h1>Ops Tool</h1>
        <p className="muted">Loading...</p>
      </section>
    </main>
  );
}

interface LoginScreenProps {
  dc: string;
  username: string;
  password: string;
  error: string;
  loading: boolean;
  theme: ThemeMode;
  onChangeDc: (value: string) => void;
  onChangeUsername: (value: string) => void;
  onChangePassword: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onToggleTheme: () => void;
}

export function LoginScreen({
  dc,
  username,
  password,
  error,
  loading,
  theme,
  onChangeDc,
  onChangeUsername,
  onChangePassword,
  onSubmit,
  onToggleTheme,
}: LoginScreenProps) {
  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="auth-title">
          <div>
            <h1>Ops Tool</h1>
            <p>Sign in with your local or Active Directory account.</p>
          </div>
          <button type="button" className="theme-toggle" onClick={onToggleTheme}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
        {error ? <div className="error-banner compact">{error}</div> : null}
        <form className="auth-form" onSubmit={onSubmit}>
          <label>
            Domain
            <input
              autoComplete="organization"
              autoFocus
              value={dc}
              onChange={(event) => onChangeDc(event.target.value)}
              disabled={loading}
              required
            />
          </label>
          <label>
            Username
            <input
              autoComplete="username"
              value={username}
              onChange={(event) => onChangeUsername(event.target.value)}
              disabled={loading}
              required
            />
          </label>
          <label>
            Password
            <input
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(event) => onChangePassword(event.target.value)}
              disabled={loading}
              required
            />
          </label>
          <button className="primary" type="submit" disabled={loading}>
            {loading ? "Signing in..." : "Sign in"}
          </button>
        </form>
      </section>
    </main>
  );
}

interface AppHeaderProps {
  authUser: AuthUser;
  canCreateSite: boolean;
  commandOpen: boolean;
  devMode: boolean;
  dirty: boolean;
  hasConfig: boolean;
  navigationOpen: boolean;
  navigationButtonRef: Ref<HTMLButtonElement>;
  theme: ThemeMode;
  onCreateSite: () => void;
  onLogout: () => void;
  onOpenCommandPalette: () => void;
  onOpenConnectionDebug: () => void;
  onOpenUsers: () => void;
  onOpenVersion: () => void;
  onReloadConfig: () => void;
  onSaveConfig: () => void;
  onToggleNavigation: () => void;
  onToggleTheme: () => void;
}

export function AppHeader({
  authUser,
  canCreateSite,
  commandOpen,
  devMode,
  dirty,
  hasConfig,
  navigationOpen,
  navigationButtonRef,
  theme,
  onCreateSite,
  onLogout,
  onOpenCommandPalette,
  onOpenConnectionDebug,
  onOpenUsers,
  onOpenVersion,
  onReloadConfig,
  onSaveConfig,
  onToggleNavigation,
  onToggleTheme,
}: AppHeaderProps) {
  return (
    <header className="app-header">
      <div className="app-brand">
        <button
          aria-controls="workspace-navigation"
          aria-expanded={navigationOpen}
          aria-label="Open navigation menu"
          className="hamburger-button"
          onClick={onToggleNavigation}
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
          onClick={onOpenCommandPalette}
          type="button"
        >
          <span>Commands</span>
          <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
        </button>
        <button type="button" className="theme-toggle" onClick={onToggleTheme}>
          {theme === "dark" ? "Light" : "Dark"}
        </button>
        <button type="button" onClick={onOpenVersion}>Version</button>
        <button type="button" onClick={onLogout}>Sign out</button>
        {authUser.is_local_admin ? <button type="button" onClick={onOpenUsers}>Users</button> : null}
        {devMode ? (
          <>
            <button type="button" onClick={onOpenConnectionDebug}>Debug</button>
            <button onClick={onReloadConfig} disabled={!hasConfig}>Reload JSON</button>
            <button className="primary" onClick={onSaveConfig} disabled={!hasConfig || !dirty}>Save JSON</button>
            {canCreateSite ? <button onClick={onCreateSite}>New Site</button> : null}
          </>
        ) : null}
      </div>
    </header>
  );
}

interface NavigationDrawerProps {
  activeTabKey: string;
  closableTabKeys: ReadonlySet<string>;
  navigationOpen: boolean;
  navigationDrawerRef: Ref<HTMLElement>;
  tabs: Array<{ key: string; label: string }>;
  onClose: () => void;
  onCloseTab: (key: string) => void;
  onSelectTab: (key: string) => void;
}

export function NavigationDrawer({
  activeTabKey,
  closableTabKeys,
  navigationOpen,
  navigationDrawerRef,
  tabs,
  onClose,
  onCloseTab,
  onSelectTab,
}: NavigationDrawerProps) {
  return (
    <div
      className={navigationOpen ? "navigation-layer open" : "navigation-layer"}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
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
          <button aria-label="Close navigation menu" onClick={onClose} type="button">x</button>
        </div>
        <nav aria-label="Workspace">
          <ul className="navigation-list">
            {tabs.map((tab) => (
              <li className={activeTabKey === tab.key ? "navigation-item active" : "navigation-item"} key={tab.key}>
                <a
                  aria-current={activeTabKey === tab.key ? "page" : undefined}
                  href="#workspace-tabpanel"
                  onClick={(event) => {
                    event.preventDefault();
                    onSelectTab(tab.key);
                  }}
                >
                  {tab.label}
                </a>
                {closableTabKeys.has(tab.key) ? (
                  <button
                    aria-label={`Close ${tab.label}`}
                    className="navigation-item-close"
                    onClick={() => onCloseTab(tab.key)}
                    title={`Close ${tab.label}`}
                    type="button"
                  >
                    x
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </nav>
      </section>
    </div>
  );
}

interface VersionDialogProps {
  buildTime: string;
  error: string;
  frontendHash: string;
  info?: VersionInfo;
  loading: boolean;
  onClose: () => void;
}

export function VersionDialog({ buildTime, error, frontendHash, info, loading, onClose }: VersionDialogProps) {
  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <section className="version-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
        <div className="modal-title">
          <h2>Version</h2>
          <button type="button" onClick={onClose} aria-label="Close version dialog">x</button>
        </div>
        {loading ? <p className="muted">Loading version info...</p> : null}
        {error ? <div className="error-banner compact">{error}</div> : null}
        <dl className="version-list">
          <div><dt>Version</dt><dd>{info?.version ?? frontendHash}</dd></div>
          <div><dt>Frontend hash</dt><dd>{frontendHash}</dd></div>
          <div><dt>Backend hash</dt><dd>{info?.backend_hash ?? "unknown"}</dd></div>
          <div><dt>Build time</dt><dd>{buildTime}</dd></div>
        </dl>
      </section>
    </div>
  );
}
