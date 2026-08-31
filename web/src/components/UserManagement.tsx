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
  AUTH_REQUIRED_EVENT,
  createGroup,
  createUser,
  deleteGroup,
  deleteUser,
  getAdUserProfile,
  listConfigs,
  listGroups,
  listUsers,
  refreshUser,
  updateGroup,
  updateUser,
} from "../api";
import type { AccessGroup, AccessGroupInput, AdUserProfile, ManagedUser } from "../types";
import { showConfirm } from "./Dialog";

function formatDate(value?: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function groupInput(group: AccessGroup): AccessGroupInput {
  return {
    name: group.name,
    all_sites: group.all_sites,
    sites: group.all_sites ? [] : group.sites,
    allow_remote_access: group.allow_remote_access,
  };
}

function toggleId(values: number[], value: number, checked: boolean) {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

function toggleSite(values: string[], value: string, checked: boolean) {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

export function UserManagement() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [groups, setGroups] = useState<AccessGroup[]>([]);
  const [sites, setSites] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [busyGroupId, setBusyGroupId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [dc, setDc] = useState("");
  const [name, setName] = useState("");
  const [isDev, setIsDev] = useState(false);
  const [newUserGroupIds, setNewUserGroupIds] = useState<number[]>([]);
  const [profile, setProfile] = useState<AdUserProfile>();
  const [localPassword, setLocalPassword] = useState("");
  const [groupName, setGroupName] = useState("");
  const [groupAllSites, setGroupAllSites] = useState(false);
  const [groupSites, setGroupSites] = useState<string[]>([]);
  const [groupRemoteAccess, setGroupRemoteAccess] = useState(false);

  async function loadAccessData() {
    setLoading(true);
    setError("");
    try {
      const [nextUsers, nextGroups, summaries] = await Promise.all([listUsers(), listGroups(), listConfigs()]);
      setUsers(nextUsers);
      setGroups(nextGroups);
      setSites(summaries.map((summary) => summary.site));
      setNewUserGroupIds((current) => current.filter((groupId) => nextGroups.some((group) => group.id === groupId)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAccessData();
  }, []);

  function updateDraft(userId: number, updates: Partial<ManagedUser>) {
    setUsers((current) => current.map((user) => (user.id === userId ? { ...user, ...updates } : user)));
  }

  function updateGroupDraft(groupId: number, updates: Partial<AccessGroup>) {
    setGroups((current) => current.map((group) => (group.id === groupId ? { ...group, ...updates } : group)));
  }

  async function addGroup() {
    setError("");
    try {
      const created = await createGroup({
        name: groupName.trim(),
        all_sites: groupAllSites,
        sites: groupAllSites ? [] : groupSites,
        allow_remote_access: groupRemoteAccess,
      });
      setGroups((current) => [...current, created].sort((left, right) => left.name.localeCompare(right.name)));
      setGroupName("");
      setGroupAllSites(false);
      setGroupSites([]);
      setGroupRemoteAccess(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveGroup(group: AccessGroup) {
    setBusyGroupId(group.id);
    setError("");
    try {
      const updated = await updateGroup(group.id, groupInput(group));
      updateGroupDraft(group.id, updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadAccessData();
    } finally {
      setBusyGroupId(null);
    }
  }

  async function removeGroup(group: AccessGroup) {
    if (!(await showConfirm(`Delete group "${group.name}"?`, { danger: true, confirmLabel: "Delete" }))) return;
    setBusyGroupId(group.id);
    setError("");
    try {
      await deleteGroup(group.id);
      setGroups((current) => current.filter((item) => item.id !== group.id));
      setNewUserGroupIds((current) => current.filter((groupId) => groupId !== group.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyGroupId(null);
    }
  }

  async function lookupProfile() {
    setError("");
    setProfile(undefined);
    try {
      setProfile(await getAdUserProfile(dc.trim(), name.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function addUser() {
    setError("");
    try {
      const created = await createUser(dc.trim(), name.trim(), isDev, newUserGroupIds);
      setUsers((current) => [...current, created]);
      setDc("");
      setName("");
      setIsDev(false);
      setNewUserGroupIds([]);
      setProfile(undefined);
      await loadAccessData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function saveUser(user: ManagedUser) {
    setBusyId(user.id);
    setError("");
    try {
      const updated = await updateUser(user.id, {
        is_dev: user.is_dev,
        enabled: user.enabled,
        group_ids: user.group_ids,
      });
      updateDraft(user.id, updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadAccessData();
    } finally {
      setBusyId(null);
    }
  }

  async function refreshProfile(user: ManagedUser) {
    setBusyId(user.id);
    setError("");
    try {
      updateDraft(user.id, await refreshUser(user.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function removeUser(user: ManagedUser) {
    if (!(await showConfirm(`Delete ${user.dc}\\${user.name}?`, { danger: true, confirmLabel: "Delete" }))) return;
    setBusyId(user.id);
    setError("");
    try {
      await deleteUser(user.id);
      setUsers((current) => current.filter((item) => item.id !== user.id));
      await loadAccessData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function changeLocalPassword(user: ManagedUser) {
    setBusyId(user.id);
    setError("");
    try {
      await updateUser(user.id, { password: localPassword });
      setLocalPassword("");
      window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  const canCreateGroup = Boolean(groupName.trim() && (groupAllSites || groupSites.length > 0));

  return (
    <section className="panel user-management-panel">
      <div className="panel-title">
        <div>
          <h2>Users and groups</h2>
          <p className="muted">Groups grant site access and optionally enable file browsing plus standalone SSH.</p>
        </div>
        <button type="button" onClick={() => void loadAccessData()} disabled={loading}>
          Refresh
        </button>
      </div>

      {error ? <div className="error-banner compact">{error}</div> : null}

      <section className="user-create-section">
        <h3>Access groups</h3>
        <div className="group-create-grid">
          <label>
            Group name
            <input value={groupName} onChange={(event) => setGroupName(event.target.value)} />
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={groupAllSites} onChange={(event) => setGroupAllSites(event.target.checked)} />
            All sites
          </label>
          <label className="checkbox-label">
            <input type="checkbox" checked={groupRemoteAccess} onChange={(event) => setGroupRemoteAccess(event.target.checked)} />
            File browsing + standalone SSH
          </label>
          <button className="primary" type="button" onClick={() => void addGroup()} disabled={!canCreateGroup}>
            Add group
          </button>
        </div>
        {!groupAllSites ? (
          <div className="permission-options" aria-label="New group sites">
            {sites.map((site) => (
              <label className="checkbox-label" key={site}>
                <input
                  type="checkbox"
                  checked={groupSites.includes(site)}
                  onChange={(event) => setGroupSites((current) => toggleSite(current, site, event.target.checked))}
                />
                {site}
              </label>
            ))}
          </div>
        ) : null}

        <div className="group-list">
          {groups.map((group) => (
            <article className="group-card" key={group.id}>
              <div className="group-card-header">
                <input
                  aria-label="Group name"
                  value={group.name}
                  disabled={busyGroupId === group.id}
                  onChange={(event) => updateGroupDraft(group.id, { name: event.target.value })}
                />
                <span className="muted">{group.user_count} users</span>
              </div>
              <div className="permission-options">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={group.all_sites}
                    disabled={busyGroupId === group.id}
                    onChange={(event) => updateGroupDraft(group.id, { all_sites: event.target.checked })}
                  />
                  All sites
                </label>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={group.allow_remote_access}
                    disabled={busyGroupId === group.id}
                    onChange={(event) => updateGroupDraft(group.id, { allow_remote_access: event.target.checked })}
                  />
                  File browsing + standalone SSH
                </label>
              </div>
              {!group.all_sites ? (
                <div className="permission-options" aria-label={`${group.name} sites`}>
                  {sites.map((site) => (
                    <label className="checkbox-label" key={site}>
                      <input
                        type="checkbox"
                        checked={group.sites.includes(site)}
                        disabled={busyGroupId === group.id}
                        onChange={(event) =>
                          updateGroupDraft(group.id, { sites: toggleSite(group.sites, site, event.target.checked) })
                        }
                      />
                      {site}
                    </label>
                  ))}
                </div>
              ) : null}
              <div className="button-row">
                <button
                  type="button"
                  disabled={busyGroupId === group.id || !group.name.trim() || (!group.all_sites && group.sites.length === 0)}
                  onClick={() => void saveGroup(group)}
                >
                  Save group
                </button>
                <button className="danger" type="button" disabled={busyGroupId === group.id} onClick={() => void removeGroup(group)}>
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="user-create-section">
        <h3>Add AD user</h3>
        <div className="user-create-grid">
          <label>
            AD domain
            <input value={dc} onChange={(event) => { setDc(event.target.value); setProfile(undefined); }} />
          </label>
          <label>
            Username
            <input value={name} onChange={(event) => { setName(event.target.value); setProfile(undefined); }} />
          </label>
          <label className="checkbox-label user-dev-checkbox">
            <input type="checkbox" checked={isDev} onChange={(event) => setIsDev(event.target.checked)} />
            Dev permission
          </label>
          <div className="button-row">
            <button type="button" onClick={() => void lookupProfile()} disabled={!dc.trim() || !name.trim()}>
              Lookup
            </button>
            <button
              className="primary"
              type="button"
              onClick={() => void addUser()}
              disabled={!dc.trim() || !name.trim() || newUserGroupIds.length === 0}
            >
              Add user
            </button>
          </div>
        </div>
        <div className="permission-options" aria-label="New user groups">
          {groups.map((group) => (
            <label className="checkbox-label" key={group.id}>
              <input
                type="checkbox"
                checked={newUserGroupIds.includes(group.id)}
                onChange={(event) =>
                  setNewUserGroupIds((current) => toggleId(current, group.id, event.target.checked))
                }
              />
              {group.name}
            </label>
          ))}
        </div>
        {profile ? (
          <dl className="ad-profile-preview">
            <div><dt>Account</dt><dd>{profile.dc}\{profile.sAMAccountName}</dd></div>
            <div><dt>Display name</dt><dd>{profile.displayName || "-"}</dd></div>
            <div><dt>Department</dt><dd>{profile.department || "-"}</dd></div>
            <div><dt>Company</dt><dd>{profile.company || "-"}</dd></div>
            <div><dt>Mail</dt><dd>{profile.mail || "-"}</dd></div>
          </dl>
        ) : null}
      </section>

      <div className="user-table-wrap">
        <table className="user-table">
          <thead>
            <tr>
              <th>User</th>
              <th>Directory profile</th>
              <th>Groups</th>
              <th>Permission</th>
              <th>Status</th>
              <th>Last login</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="muted">Loading users...</td></tr>
            ) : users.length === 0 ? (
              <tr><td colSpan={7} className="muted">No users</td></tr>
            ) : users.map((user) => (
              <tr key={user.id}>
                <td>
                  <strong>{user.dc}\{user.name}</strong>
                  <small>{user.display_name || "-"}</small>
                  {user.is_local_admin ? <span className="user-badge">Local admin</span> : null}
                  {!user.provisioned ? <span className="user-badge warning">Needs AD refresh</span> : null}
                </td>
                <td>
                  <span>{user.department || "-"}</span>
                  <small>{user.company || "-"}</small>
                  <small>{user.mail || "-"}</small>
                </td>
                <td>
                  <div className="permission-options vertical">
                    {groups.map((group) => (
                      <label className="checkbox-label" key={group.id}>
                        <input
                          type="checkbox"
                          checked={user.group_ids.includes(group.id)}
                          disabled={busyId === user.id}
                          onChange={(event) =>
                            updateDraft(user.id, { group_ids: toggleId(user.group_ids, group.id, event.target.checked) })
                          }
                        />
                        {group.name}
                      </label>
                    ))}
                  </div>
                </td>
                <td>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={user.is_dev}
                      disabled={user.is_local_admin || busyId === user.id}
                      onChange={(event) => updateDraft(user.id, { is_dev: event.target.checked })}
                    />
                    Dev
                  </label>
                </td>
                <td>
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={user.enabled}
                      disabled={user.is_local_admin || busyId === user.id}
                      onChange={(event) => updateDraft(user.id, { enabled: event.target.checked })}
                    />
                    Enabled
                  </label>
                </td>
                <td>{formatDate(user.last_login_at)}</td>
                <td>
                  {user.is_local_admin ? (
                    <div className="local-admin-actions">
                      <div className="local-password-row">
                        <input
                          type="password"
                          value={localPassword}
                          placeholder="New password"
                          minLength={8}
                          onChange={(event) => setLocalPassword(event.target.value)}
                        />
                        <button
                          type="button"
                          disabled={localPassword.length < 8 || busyId === user.id}
                          onClick={() => void changeLocalPassword(user)}
                        >
                          Change password
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={busyId === user.id || user.group_ids.length === 0}
                        onClick={() => void saveUser(user)}
                      >
                        Save groups
                      </button>
                    </div>
                  ) : (
                    <div className="button-row">
                      <button
                        type="button"
                        disabled={busyId === user.id || user.group_ids.length === 0}
                        onClick={() => void saveUser(user)}
                      >
                        Save
                      </button>
                      <button type="button" disabled={busyId === user.id} onClick={() => void refreshProfile(user)}>
                        Refresh AD
                      </button>
                      <button className="danger" type="button" disabled={busyId === user.id} onClick={() => void removeUser(user)}>
                        Delete
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
