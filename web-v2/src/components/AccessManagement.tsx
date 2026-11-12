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
import { useEffect, useState } from "react";

import {
  createGroup,
  createUser,
  deleteGroup,
  deleteUser,
  getAdUserProfile,
  listGroups,
  listUsers,
  refreshUser,
  updateGroup,
  updateUser,
} from "../shared/api";
import type {
  AccessGroup,
  AccessGroupInput,
  AdUserProfile,
  ManagedUser,
} from "../shared/types";
import { showEnglishUiConfirm, showEnglishUiPrompt } from "../dialogs";
import { englishFixedContext as fixedContext } from "../resourceContext";

interface AccessManagementProps {
  sites: string[];
}

function toggle<T>(values: T[], value: T, checked: boolean) {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

function formatDate(value?: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function AccessManagement({ sites }: AccessManagementProps) {
  const [tab, setTab] = useState<"users" | "groups">("users");
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [groups, setGroups] = useState<AccessGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [newGroup, setNewGroup] = useState<AccessGroupInput>({
    name: "",
    all_sites: false,
    sites: [],
    allow_remote_access: false, allow_file_access: false, read_only: false,
    allow_oss_access: false, oss_read_only: false,
    navigation_only: false,
  });
  const [newUser, setNewUser] = useState({ dc: "", name: "", isDev: false, groupIds: [] as number[] });
  const [profile, setProfile] = useState<AdUserProfile>();

  useEffect(() => {
    void load();
  }, []);

  async function load() {
    setLoading(true);
    setMessage("");
    try {
      const [nextUsers, nextGroups] = await Promise.all([listUsers(), listGroups()]);
      setUsers(nextUsers);
      setGroups(nextGroups);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }

  function patchUser(id: number, patch: Partial<ManagedUser>) {
    setUsers((current) => current.map((user) => user.id === id ? { ...user, ...patch } : user));
  }

  function patchGroup(id: number, patch: Partial<AccessGroup>) {
    setGroups((current) => current.map((group) => group.id === id ? { ...group, ...patch } : group));
  }

  async function saveUser(user: ManagedUser) {
    setBusy(user.id);
    setMessage("");
    try {
      patchUser(user.id, await updateUser(user.id, {
        enabled: user.enabled,
        is_dev: user.is_dev,
        group_ids: user.group_ids,
      }));
      setMessage(`Saved ${user.dc}\\${user.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function removeUser(user: ManagedUser) {
    const context = fixedContext("Administration", `User: ${user.dc}\\${user.name}`);
    if (!(await showEnglishUiConfirm(`Delete user ${user.dc}\\${user.name}?`, { danger: true, context }))) return;
    setBusy(user.id);
    try {
      await deleteUser(user.id);
      setUsers((current) => current.filter((item) => item.id !== user.id));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function resetPassword(user: ManagedUser) {
    const password = await showEnglishUiPrompt("Enter a new password with at least 8 characters", "", {
      inputType: "password",
      placeholder: "New password",
      context: fixedContext("Administration", `User: ${user.dc}\\${user.name}`),
    });
    if (!password) return;
    setBusy(user.id);
    try {
      await updateUser(user.id, { password });
      setMessage("Local Admin password updated. Please sign in again.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function addUser() {
    setMessage("");
    try {
      const created = await createUser(newUser.dc.trim(), newUser.name.trim(), newUser.isDev, newUser.groupIds);
      setUsers((current) => [...current, created]);
      setNewUser({ dc: "", name: "", isDev: false, groupIds: [] });
      setProfile(undefined);
      setMessage("User authorized.");
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function lookupUser() {
    setMessage("");
    try {
      setProfile(await getAdUserProfile(newUser.dc.trim(), newUser.name.trim()));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function addGroup() {
    setMessage("");
    try {
      const created = await createGroup({
        ...newGroup,
        name: newGroup.name.trim(),
        sites: newGroup.all_sites ? [] : newGroup.sites,
      });
      setGroups((current) => [...current, created]);
      setNewGroup({ name: "", all_sites: false, sites: [], allow_remote_access: false, allow_file_access: false, read_only: false, navigation_only: false, allow_oss_access: false, oss_read_only: false });
      setMessage("Permission group created.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveGroup(group: AccessGroup) {
    setBusy(group.id);
    setMessage("");
    try {
      patchGroup(group.id, await updateGroup(group.id, {
        name: group.name.trim(),
        all_sites: group.all_sites,
        sites: group.all_sites ? [] : group.sites,
        allow_remote_access: group.allow_remote_access,
        allow_file_access: group.allow_file_access,
        allow_oss_access: group.allow_oss_access ?? false,
        oss_read_only: group.oss_read_only ?? false,
        read_only: group.read_only,
        navigation_only: group.navigation_only ?? false,
      }));
      setMessage(`Permission group ${group.name} saved.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function removeGroup(group: AccessGroup) {
    if (!(await showEnglishUiConfirm(`Delete permission group ${group.name}?`, {
      danger: true,
      context: fixedContext("Administration", `Permission group: ${group.name}`),
    }))) return;
    setBusy(group.id);
    try {
      await deleteGroup(group.id);
      setGroups((current) => current.filter((item) => item.id !== group.id));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="admin-workspace">
      <div className="page-heading">
        <div>
          <span className="eyebrow">System Management</span>
          <h1>Users & Permissions</h1>
          <p>Developer has full access. Permission groups apply to ordinary users; grants from multiple groups are combined.</p>
        </div>
        <button className="button" type="button" onClick={() => void load()} disabled={loading}>Refresh</button>
      </div>

      {message && <div className="notice">{message}</div>}

      <div className="tabs" role="tablist">
        <button className={tab === "users" ? "active" : ""} type="button" onClick={() => setTab("users")}>Users</button>
        <button className={tab === "groups" ? "active" : ""} type="button" onClick={() => setTab("groups")}>Permission Groups</button>
      </div>

      {tab === "users" ? (
        <>
          <section className="panel compact-form-panel">
            <div className="panel-heading">
              <div><h3>Authorize AD User</h3><p>Query the directory profile, then assign at least one permission group.</p></div>
            </div>
            <div className="form-grid four-columns">
              <label>AD Domain<input value={newUser.dc} onChange={(event) => { setNewUser({ ...newUser, dc: event.target.value }); setProfile(undefined); }} /></label>
              <label>Username<input value={newUser.name} onChange={(event) => { setNewUser({ ...newUser, name: event.target.value }); setProfile(undefined); }} /></label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newUser.isDev} onChange={(event) => setNewUser({ ...newUser, isDev: event.target.checked })} />Developer</label>
              <div className="button-row form-actions">
                <button className="button" type="button" onClick={() => void lookupUser()} disabled={!newUser.dc.trim() || !newUser.name.trim()}>Look Up</button>
                <button className="button primary" type="button" onClick={() => void addUser()} disabled={!newUser.dc.trim() || !newUser.name.trim() || newUser.groupIds.length === 0}>Authorize</button>
              </div>
            </div>
            <div className="permission-picker">
              {groups.map((group) => (
                <label className="checkbox-control" key={group.id}>
                  <input type="checkbox" checked={newUser.groupIds.includes(group.id)} onChange={(event) => setNewUser({ ...newUser, groupIds: toggle(newUser.groupIds, group.id, event.target.checked) })} />
                  {group.name}
                </label>
              ))}
            </div>
            {profile && <div className="profile-preview"><strong>{profile.displayName || profile.sAMAccountName}</strong><span>{profile.department || "—"} · {profile.company || "—"} · {profile.mail || "—"}</span></div>}
          </section>

          <section className="panel">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Users</th><th>Directory Profile</th><th>Permission Groups</th><th>Permissions</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead>
                <tbody>
                  {loading ? <tr><td colSpan={7} className="empty-cell">Loading users...</td></tr> : users.map((user) => (
                    <tr key={user.id}>
                      <td><strong>{user.dc}\{user.name}</strong><small>{user.display_name || "—"}</small>{user.is_local_admin && <span className="mini-badge">Local Admin</span>}</td>
                      <td><span>{user.department || "—"}</span><small>{user.company || "—"}</small><small>{user.mail || "—"}</small></td>
                      <td>
                        <div className="stacked-options">
                          {groups.map((group) => <label className="checkbox-control" key={group.id}><input type="checkbox" checked={user.group_ids.includes(group.id)} disabled={busy === user.id} onChange={(event) => patchUser(user.id, { group_ids: toggle(user.group_ids, group.id, event.target.checked) })} />{group.name}</label>)}
                        </div>
                      </td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={user.is_dev} disabled={user.is_local_admin || busy === user.id} onChange={(event) => patchUser(user.id, { is_dev: event.target.checked })} />Developer</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={user.enabled} disabled={user.is_local_admin || busy === user.id} onChange={(event) => patchUser(user.id, { enabled: event.target.checked })} />Enabled</label></td>
                      <td>{formatDate(user.last_login_at)}</td>
                      <td><div className="row-actions">
                        <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void saveUser(user)}>Save</button>
                        {!user.is_local_admin && <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void refreshUser(user.id).then((updated) => patchUser(user.id, updated)).catch((error) => setMessage(error instanceof Error ? error.message : String(error)))}>Refresh Profile</button>}
                        {user.is_local_admin ? <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void resetPassword(user)}>Change Password</button> : <button className="text-button danger-text" type="button" disabled={busy === user.id} onClick={() => void removeUser(user)}>Delete</button>}
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          <section className="panel compact-form-panel">
            <div className="panel-heading"><div><h3>New Permission Group</h3><p>Navigation grants read-only site links. Operations grants VM access. Grants from multiple groups are combined. A read-only group disables changes, SSH, actions and health checks across all granted sites.</p></div></div>
            <div className="form-grid four-columns">
              <label>Group Name<input value={newGroup.name} onChange={(event) => setNewGroup({ ...newGroup, name: event.target.value })} /></label>
              <label>Access mode<select value={newGroup.navigation_only ? "navigation" : "operations"} onChange={(event) => setNewGroup({ ...newGroup, navigation_only: event.target.value === "navigation", allow_file_access: event.target.value === "navigation" ? false : newGroup.allow_file_access, allow_remote_access: event.target.value === "navigation" ? false : newGroup.allow_remote_access, allow_oss_access: event.target.value === "navigation" ? false : newGroup.allow_oss_access, oss_read_only: event.target.value === "navigation" ? false : newGroup.oss_read_only })}><option value="operations">Operations</option><option value="navigation">Navigation</option></select></label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.all_sites} onChange={(event) => setNewGroup({ ...newGroup, all_sites: event.target.checked })} />All Sites</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.allow_remote_access} disabled={newGroup.navigation_only} onChange={(event) => setNewGroup({ ...newGroup, allow_remote_access: event.target.checked })} />SSH</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.allow_file_access} disabled={newGroup.navigation_only} onChange={(event) => setNewGroup({ ...newGroup, allow_file_access: event.target.checked })} />文件管理</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.read_only}  onChange={(event) => setNewGroup({ ...newGroup, read_only: event.target.checked })} />只读</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.allow_oss_access ?? false} disabled={newGroup.navigation_only} onChange={(event) => setNewGroup({ ...newGroup, allow_oss_access: event.target.checked, oss_read_only: event.target.checked && newGroup.oss_read_only })} />OSS Access</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.oss_read_only ?? false} disabled={newGroup.navigation_only || !newGroup.allow_oss_access} onChange={(event) => setNewGroup({ ...newGroup, oss_read_only: event.target.checked })} />OSS Read-only</label>
              <div className="form-actions"><button className="button primary" type="button" onClick={() => void addGroup()} disabled={!newGroup.name.trim() || (!newGroup.all_sites && newGroup.sites.length === 0)}>Create Permission Group</button></div>
            </div>
            {!newGroup.all_sites && <div className="permission-picker">{sites.map((site) => <label className="checkbox-control" key={site}><input type="checkbox" checked={newGroup.sites.includes(site)} onChange={(event) => setNewGroup({ ...newGroup, sites: toggle(newGroup.sites, site, event.target.checked) })} />{site}</label>)}</div>}
          </section>
          <section className="panel">
            <div className="table-wrap">
              <table>
                <thead><tr><th>Permission Groups</th><th>User Count</th><th>Site access</th><th>Access mode</th><th>SSH</th><th>文件管理</th><th>只读</th><th>OSS Access</th><th>OSS Read-only</th><th>Actions</th></tr></thead>
                <tbody>
                  {groups.map((group) => (
                    <tr key={group.id}>
                      <td><input value={group.name} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { name: event.target.value })} /></td>
                      <td>{group.user_count}</td>
                      <td>
                        <label className="checkbox-control"><input type="checkbox" checked={group.all_sites} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { all_sites: event.target.checked })} />All Sites</label>
                        {!group.all_sites && <div className="permission-picker table-picker">{sites.map((site) => <label className="checkbox-control" key={site}><input type="checkbox" checked={group.sites.includes(site)} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { sites: toggle(group.sites, site, event.target.checked) })} />{site}</label>)}</div>}
                      </td>
                      <td><select aria-label={`Access mode for ${group.name}`} disabled={busy === group.id} value={group.navigation_only ? "navigation" : "operations"} onChange={(event) => patchGroup(group.id, { navigation_only: event.target.value === "navigation", allow_file_access: event.target.value === "navigation" ? false : group.allow_file_access, allow_remote_access: event.target.value === "navigation" ? false : group.allow_remote_access, allow_oss_access: event.target.value === "navigation" ? false : group.allow_oss_access, oss_read_only: event.target.value === "navigation" ? false : group.oss_read_only })}><option value="operations">Operations</option><option value="navigation">Navigation</option></select></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.allow_remote_access} disabled={busy === group.id || group.navigation_only} onChange={(event) => patchGroup(group.id, { allow_remote_access: event.target.checked })} />SSH</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.allow_file_access} disabled={busy === group.id || group.navigation_only} onChange={(event) => patchGroup(group.id, { allow_file_access: event.target.checked })} />文件管理</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.read_only} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { read_only: event.target.checked })} />只读</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.allow_oss_access ?? false} disabled={busy === group.id || group.navigation_only} onChange={(event) => patchGroup(group.id, { allow_oss_access: event.target.checked, oss_read_only: event.target.checked && group.oss_read_only })} />OSS Access</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.oss_read_only ?? false} disabled={busy === group.id || group.navigation_only || !group.allow_oss_access} onChange={(event) => patchGroup(group.id, { oss_read_only: event.target.checked })} />OSS Read-only</label></td>
                      <td><div className="row-actions"><button className="text-button" type="button" disabled={busy === group.id} onClick={() => void saveGroup(group)}>Save</button><button className="text-button danger-text" type="button" disabled={busy === group.id} onClick={() => void removeGroup(group)}>Delete</button></div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
