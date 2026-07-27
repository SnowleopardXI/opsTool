import { useEffect, useState } from "react";

import {
  AUTH_REQUIRED_EVENT,
  createUser,
  deleteUser,
  getAdUserProfile,
  listUsers,
  refreshUser,
  updateUser,
} from "../api";
import type { AdUserProfile, ManagedUser } from "../types";
import { showConfirm } from "./Dialog";

function formatDate(value?: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function UserManagement() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [dc, setDc] = useState("");
  const [name, setName] = useState("");
  const [isDev, setIsDev] = useState(false);
  const [profile, setProfile] = useState<AdUserProfile>();
  const [localPassword, setLocalPassword] = useState("");

  async function loadUsers() {
    setLoading(true);
    setError("");
    try {
      setUsers(await listUsers());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadUsers();
  }, []);

  function updateDraft(userId: number, updates: Partial<ManagedUser>) {
    setUsers((current) => current.map((user) => (user.id === userId ? { ...user, ...updates } : user)));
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
      const created = await createUser(dc.trim(), name.trim(), isDev);
      setUsers((current) => [...current, created]);
      setDc("");
      setName("");
      setIsDev(false);
      setProfile(undefined);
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
      });
      updateDraft(user.id, updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await loadUsers();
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

  return (
    <section className="panel user-management-panel">
      <div className="panel-title">
        <div>
          <h2>Users</h2>
          <p className="muted">Authorize AD users and assign dev or non-dev access.</p>
        </div>
        <button type="button" onClick={() => void loadUsers()} disabled={loading}>
          Refresh
        </button>
      </div>

      {error ? <div className="error-banner compact">{error}</div> : null}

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
            <button className="primary" type="button" onClick={() => void addUser()} disabled={!dc.trim() || !name.trim()}>
              Add user
            </button>
          </div>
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
              <th>Permission</th>
              <th>Status</th>
              <th>Last login</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="muted">Loading users...</td></tr>
            ) : users.length === 0 ? (
              <tr><td colSpan={6} className="muted">No users</td></tr>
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
                  ) : (
                    <div className="button-row">
                      <button type="button" disabled={busyId === user.id} onClick={() => void saveUser(user)}>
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
