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
import { showUiConfirm, showUiPrompt } from "../dialogs";
import { fixedContext } from "../resourceContext";

interface AccessManagementProps {
  sites: string[];
}

function toggle<T>(values: T[], value: T, checked: boolean) {
  return checked ? [...new Set([...values, value])] : values.filter((item) => item !== value);
}

function formatDate(value?: string | null) {
  if (!value) return "从未登录";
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
    allow_remote_access: false,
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
      setMessage(`已保存 ${user.dc}\\${user.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function removeUser(user: ManagedUser) {
    const context = fixedContext("系统管理", `用户：${user.dc}\\${user.name}`);
    if (!(await showUiConfirm(`确认删除用户 ${user.dc}\\${user.name}？`, { danger: true, context }))) return;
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
    const password = await showUiPrompt("输入至少 8 位的新密码", "", {
      inputType: "password",
      placeholder: "新密码",
      context: fixedContext("系统管理", `用户：${user.dc}\\${user.name}`),
    });
    if (!password) return;
    setBusy(user.id);
    try {
      await updateUser(user.id, { password });
      setMessage("本地管理员密码已更新，请重新登录。");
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
      setMessage("用户已授权。");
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
      setNewGroup({ name: "", all_sites: false, sites: [], allow_remote_access: false });
      setMessage("权限组已创建。");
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
      }));
      setMessage(`已保存权限组 ${group.name}`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function removeGroup(group: AccessGroup) {
    if (!(await showUiConfirm(`确认删除权限组 ${group.name}？`, {
      danger: true,
      context: fixedContext("系统管理", `权限组：${group.name}`),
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
          <h1>用户与权限</h1>
          <p>开发权限拥有全部管理能力，忽略权限组限制；站点范围、文件和 SSH 授权仅对普通用户生效。</p>
        </div>
        <button className="button" type="button" onClick={() => void load()} disabled={loading}>刷新</button>
      </div>

      {message && <div className="notice">{message}</div>}

      <div className="tabs" role="tablist">
        <button className={tab === "users" ? "active" : ""} type="button" onClick={() => setTab("users")}>用户</button>
        <button className={tab === "groups" ? "active" : ""} type="button" onClick={() => setTab("groups")}>权限组</button>
      </div>

      {tab === "users" ? (
        <>
          <section className="panel compact-form-panel">
            <div className="panel-heading">
              <div><h3>授权 AD 用户</h3><p>先查询目录资料，再分配至少一个权限组。</p></div>
            </div>
            <div className="form-grid four-columns">
              <label>AD 域<input value={newUser.dc} onChange={(event) => { setNewUser({ ...newUser, dc: event.target.value }); setProfile(undefined); }} /></label>
              <label>用户名<input value={newUser.name} onChange={(event) => { setNewUser({ ...newUser, name: event.target.value }); setProfile(undefined); }} /></label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newUser.isDev} onChange={(event) => setNewUser({ ...newUser, isDev: event.target.checked })} />开发权限</label>
              <div className="button-row form-actions">
                <button className="button" type="button" onClick={() => void lookupUser()} disabled={!newUser.dc.trim() || !newUser.name.trim()}>查询</button>
                <button className="button primary" type="button" onClick={() => void addUser()} disabled={!newUser.dc.trim() || !newUser.name.trim() || newUser.groupIds.length === 0}>授权</button>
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
                <thead><tr><th>用户</th><th>目录资料</th><th>权限组</th><th>权限</th><th>状态</th><th>最近登录</th><th>操作</th></tr></thead>
                <tbody>
                  {loading ? <tr><td colSpan={7} className="empty-cell">正在加载用户...</td></tr> : users.map((user) => (
                    <tr key={user.id}>
                      <td><strong>{user.dc}\{user.name}</strong><small>{user.display_name || "—"}</small>{user.is_local_admin && <span className="mini-badge">本地管理员</span>}</td>
                      <td><span>{user.department || "—"}</span><small>{user.company || "—"}</small><small>{user.mail || "—"}</small></td>
                      <td>
                        <div className="stacked-options">
                          {groups.map((group) => <label className="checkbox-control" key={group.id}><input type="checkbox" checked={user.group_ids.includes(group.id)} disabled={busy === user.id} onChange={(event) => patchUser(user.id, { group_ids: toggle(user.group_ids, group.id, event.target.checked) })} />{group.name}</label>)}
                        </div>
                      </td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={user.is_dev} disabled={user.is_local_admin || busy === user.id} onChange={(event) => patchUser(user.id, { is_dev: event.target.checked })} />开发</label></td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={user.enabled} disabled={user.is_local_admin || busy === user.id} onChange={(event) => patchUser(user.id, { enabled: event.target.checked })} />启用</label></td>
                      <td>{formatDate(user.last_login_at)}</td>
                      <td><div className="row-actions">
                        <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void saveUser(user)}>保存</button>
                        {!user.is_local_admin && <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void refreshUser(user.id).then((updated) => patchUser(user.id, updated)).catch((error) => setMessage(error instanceof Error ? error.message : String(error)))}>刷新资料</button>}
                        {user.is_local_admin ? <button className="text-button" type="button" disabled={busy === user.id} onClick={() => void resetPassword(user)}>改密码</button> : <button className="text-button danger-text" type="button" disabled={busy === user.id} onClick={() => void removeUser(user)}>删除</button>}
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
            <div className="panel-heading"><div><h3>新建权限组</h3><p>权限键完全对应后端现有的站点范围与远程访问开关。</p></div></div>
            <div className="form-grid four-columns">
              <label>组名<input value={newGroup.name} onChange={(event) => setNewGroup({ ...newGroup, name: event.target.value })} /></label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.all_sites} onChange={(event) => setNewGroup({ ...newGroup, all_sites: event.target.checked })} />全部站点</label>
              <label className="checkbox-control form-checkbox"><input type="checkbox" checked={newGroup.allow_remote_access} onChange={(event) => setNewGroup({ ...newGroup, allow_remote_access: event.target.checked })} />文件与独立 SSH</label>
              <div className="form-actions"><button className="button primary" type="button" onClick={() => void addGroup()} disabled={!newGroup.name.trim() || (!newGroup.all_sites && newGroup.sites.length === 0)}>创建权限组</button></div>
            </div>
            {!newGroup.all_sites && <div className="permission-picker">{sites.map((site) => <label className="checkbox-control" key={site}><input type="checkbox" checked={newGroup.sites.includes(site)} onChange={(event) => setNewGroup({ ...newGroup, sites: toggle(newGroup.sites, site, event.target.checked) })} />{site}</label>)}</div>}
          </section>
          <section className="panel">
            <div className="table-wrap">
              <table>
                <thead><tr><th>权限组</th><th>用户数</th><th>站点访问</th><th>远程访问</th><th>操作</th></tr></thead>
                <tbody>
                  {groups.map((group) => (
                    <tr key={group.id}>
                      <td><input value={group.name} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { name: event.target.value })} /></td>
                      <td>{group.user_count}</td>
                      <td>
                        <label className="checkbox-control"><input type="checkbox" checked={group.all_sites} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { all_sites: event.target.checked })} />全部站点</label>
                        {!group.all_sites && <div className="permission-picker table-picker">{sites.map((site) => <label className="checkbox-control" key={site}><input type="checkbox" checked={group.sites.includes(site)} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { sites: toggle(group.sites, site, event.target.checked) })} />{site}</label>)}</div>}
                      </td>
                      <td><label className="checkbox-control"><input type="checkbox" checked={group.allow_remote_access} disabled={busy === group.id} onChange={(event) => patchGroup(group.id, { allow_remote_access: event.target.checked })} />文件浏览 + 独立 SSH</label></td>
                      <td><div className="row-actions"><button className="text-button" type="button" disabled={busy === group.id} onClick={() => void saveGroup(group)}>保存</button><button className="text-button danger-text" type="button" disabled={busy === group.id} onClick={() => void removeGroup(group)}>删除</button></div></td>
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
