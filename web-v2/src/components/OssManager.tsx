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
import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  deleteOssInstance, deleteOssObject, disconnectOss,
  downloadOssObject, getOssInstances, getOssObjectDetails, getOssObjects, saveOssInstance, uploadOssObject,
} from "../shared/api";
import type { OssInstanceInput, OssInstances, OssObjectDetails, OssObjects } from "../shared/types";
import { formatFileSize } from "../shared/remoteFileUtils";
import { showUiConfirm } from "../dialogs";
import { OssBatchActions } from "./OssBatchActions";

const emptyObjects: OssObjects = { prefixes: [], objects: [], continuation: "" };
const newInstance = (): OssInstanceInput => ({
  endpoint: "", bucket: "", region: "", path_style: true, verify_ssl: true, access_key: "", secret_key: "",
});

function objectName(key: string) {
  const path = key.endsWith("/") ? key.slice(0, -1) : key;
  return path.slice(path.lastIndexOf("/") + 1) + (key.endsWith("/") ? "/" : "");
}

export function OssManager({ site, onConfigChange, targetWindow }: {
  site: string; onConfigChange: () => Promise<void>; targetWindow?: Window;
}) {
  const [data, setData] = useState<OssInstances>();
  const [instance, setInstance] = useState("");
  const [connected, setConnected] = useState(false);
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [pathInput, setPathInput] = useState("");
  const [objects, setObjects] = useState<OssObjects>(emptyObjects);
  const [directoryPages, setDirectoryPages] = useState(new Map<string, string[]>());
  const [collapsedDirectories, setCollapsedDirectories] = useState(new Set<string>());
  const [pageSize, setPageSize] = useState(20);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editor, setEditor] = useState<{ name: string; original: string | null; input: OssInstanceInput }>();
  const [file, setFile] = useState<File>();
  const [uploadName, setUploadName] = useState("");
  const [folderUpload, setFolderUpload] = useState<{ completed: number; total: number }>();
  const [details, setDetails] = useState<OssObjectDetails>();
  const [selected, setSelected] = useState<string[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);
  const activeInstance = useRef("");
  const mounted = useRef(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const detailsDialog = useRef<HTMLDialogElement>(null);
  const editorDialog = useRef<HTMLDialogElement>(null);
  const visibleKeys = [...new Set([...objects.prefixes, ...objects.objects.map((object) => object.key)])];

  function selectKey(key: string, checked: boolean) {
    setSelected((value) => checked ? [...new Set([...value, key])] : value.filter((item) => item !== key));
  }

  useEffect(() => {
    if (details) detailsDialog.current?.showModal();
  }, [details]);

  useEffect(() => {
    if (editor && !editorDialog.current?.open) editorDialog.current?.showModal();
  }, [Boolean(editor)]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    getOssInstances(site).then((value) => {
      if (!active) return;
      setData(value);
      setInstance(Object.keys(value.instances)[0] || "");
    }).catch((reason) => { if (active) setError(String(reason)); });
    return () => {
      mounted.current = false;
      active = false;
      if (activeInstance.current) {
        void disconnectOss(site, activeInstance.current, true)
          .catch((reason) => console.error("Failed to disconnect OSS session", reason));
      }
    };
  }, [site]);

  function confirm(message: string, options: NonNullable<Parameters<typeof showUiConfirm>[1]>) {
    return showUiConfirm(message, { ...options, targetWindow });
  }

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  function resetConnection() {
    activeInstance.current = "";
    setConnected(false);
    setBucket("");
    setPrefix("");
    setPathInput("");
    setObjects(emptyObjects);
    setDirectoryPages(new Map());
    setCollapsedDirectories(new Set());
    setFile(undefined);
    setUploadName("");
    setDetails(undefined);
    setSelected([]);
    if (uploadInput.current) uploadInput.current.value = "";
  }

  async function loadObjects(selectedBucket = bucket, selectedPrefix = prefix, continuation = "", size = pageSize) {
    const value = await getOssObjects(site, instance, selectedBucket, selectedPrefix, continuation, size);
    setBucket(selectedBucket);
    setPrefix(selectedPrefix);
    setPathInput(selectedPrefix);
    setObjects(value);
    setSelected([]);
    setDirectoryPages((current) => {
      const next = new Map(current);
      const previous = continuation ? current.get(selectedPrefix) ?? [] : [];
      next.set(selectedPrefix, [...new Set([...previous, ...value.prefixes])]);
      return next;
    });
    setCollapsedDirectories((current) => {
      const next = new Set(current);
      for (let slash = selectedPrefix.indexOf("/"); slash >= 0; slash = selectedPrefix.indexOf("/", slash + 1)) {
        next.delete(selectedPrefix.slice(0, slash + 1));
      }
      return next;
    });
  }

  async function connectInstance() {
    await perform(async () => {
      const configuredBucket = data?.instances[instance]?.bucket || "";
      if (!configuredBucket) throw new Error("请先在编辑实例中配置 Bucket，再连接。");
      activeInstance.current = instance;
      try {
        const initialObjects = await getOssObjects(site, instance, configuredBucket, "", "", pageSize);
        if (!mounted.current) return;
        setConnected(true);
        setBucket(configuredBucket);
        setPrefix("");
        setPathInput("");
        setObjects(initialObjects);
        setDirectoryPages(new Map([["", initialObjects.prefixes]]));
        setCollapsedDirectories(new Set());
        setSelected([]);
      } finally {
        if (!mounted.current) await disconnectOss(site, instance, true);
      }
    });
  }

  async function submitPath(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const path = pathInput === "/" ? "" : pathInput;
    await perform(() => loadObjects(bucket, path && !path.endsWith("/") ? `${path}/` : path));
  }

  async function submitUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || !(await confirm(`上传到 ${bucket}/${prefix}${uploadName}？同名对象将被替换。`, { context: `${site} / ${instance}` }))) return;
    await perform(async () => {
      await uploadOssObject(site, instance, bucket, `${prefix}${uploadName}`, file);
      await loadObjects();
      setMessage("上传成功");
      setFile(undefined);
      setUploadName("");
      if (uploadInput.current) uploadInput.current.value = "";
    });
  }

  async function uploadFolder(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (!files.length || busy || batchRunning || data?.read_only) return;

    const folder = files[0].webkitRelativePath.split("/")[0];
    const entries = files.map((file) => {
      const path = file.webkitRelativePath;
      return { file, path, key: `${prefix}${path.slice(folder.length + 1)}` };
    });
    const encoder = new TextEncoder();
    const invalid = entries.find(({ path, key }) => {
      const parts = path.split("/");
      return parts.length < 2 || parts[0] !== folder || parts.some((part) => !part || part === "." || part === "..")
        || encoder.encode(key).length > 1024;
    });
    if (invalid) {
      setMessage("");
      setError(`无法上传文件夹：文件路径无效或对象路径超过 1024 字节（${invalid.path || invalid.file.name}）。`);
      return;
    }
    if (!(await confirm(
      `将「${folder}」中的 ${entries.length} 个文件上传到 ${bucket}/${prefix}？不创建最外层文件夹，保留子目录结构，覆盖同名对象，忽略空目录。`,
      { context: `${site} / ${instance}` },
    )) || !mounted.current) return;

    await perform(async () => {
      let completed = 0;
      let failure = "";
      try {
        setFolderUpload({ completed, total: entries.length });
        for (const { key, file } of entries) {
          if (!mounted.current) return;
          try {
            await uploadOssObject(site, instance, bucket, key, file);
          } catch (reason) {
            failure = `文件夹上传中止（已上传 ${completed}/${entries.length} 个文件）：${key}：${reason instanceof Error ? reason.message : String(reason)}`;
            break;
          }
          completed++;
          if (mounted.current) setFolderUpload({ completed, total: entries.length });
        }
        if (!mounted.current) return;
        if (completed) {
          try {
            await loadObjects();
          } catch (reason) {
            throw new Error(`${failure || `已上传 ${completed} 个文件`}；刷新列表失败：${reason instanceof Error ? reason.message : String(reason)}`);
          }
        }
        if (failure) throw new Error(failure);
        setMessage(`文件夹上传成功（${completed} 个文件）`);
      } finally {
        if (mounted.current) setFolderUpload(undefined);
      }
    });
  }

  async function submitInstance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    await perform(async () => {
      await saveOssInstance(site, editor.name.trim(), editor.input);
      resetConnection();
      const value = await getOssInstances(site);
      setData(value);
      setInstance(editor.name.trim());
      setEditor(undefined);
      await onConfigChange();
      setMessage("OSS 实例已保存");
    });
  }

  async function removeInstance() {
    if (!(await confirm(`删除 OSS 实例配置 ${instance}？这不会删除远端数据。`, { danger: true, context: site }))) return;
    await perform(async () => {
      await deleteOssInstance(site, instance);
      resetConnection();
      const value = await getOssInstances(site);
      setData(value);
      setInstance(Object.keys(value.instances)[0] || "");
      await onConfigChange();
      setMessage("OSS 实例配置已删除");
    });
  }

  function renderDirectories(parent: string) {
    const children = directoryPages.get(parent) ?? [];
    const slash = prefix.startsWith(parent) ? prefix.indexOf("/", parent.length) : -1;
    const activeBranch = slash >= 0 ? prefix.slice(0, slash + 1) : "";
    const directories = activeBranch && !children.includes(activeBranch) ? [...children, activeBranch] : children;
    if (!directories.length) return null;
    return <ul>{directories.map((directory) => {
      const hasChildren = Boolean(directoryPages.get(directory)?.length) || prefix.startsWith(directory) && prefix !== directory;
      const expanded = hasChildren && !collapsedDirectories.has(directory);
      return <li key={directory}>
        <div className={`file-tree-node oss-directory-node${prefix === directory ? " active" : ""}`}>
          {hasChildren ? <button className="oss-directory-toggle" type="button" aria-expanded={expanded}
            aria-label={`${expanded ? "折叠" : "展开"}目录 ${directory}`} onClick={() => setCollapsedDirectories((current) => {
              const next = new Set(current);
              if (next.has(directory)) next.delete(directory); else next.add(directory);
              return next;
            })}>{expanded ? "▾" : "▸"}</button> : <span aria-hidden="true" />}
          <span className="file-tree-icon" aria-hidden="true">▰</span>
          <button className="oss-directory-link file-tree-name" type="button" title={directory}
            aria-label={`打开目录 ${directory}`} aria-current={prefix === directory ? "location" : undefined}
            onClick={() => void perform(() => loadObjects(bucket, directory))}>{objectName(directory)}</button>
        </div>
        {expanded && renderDirectories(directory)}
      </li>;
    })}</ul>;
  }

  return <section className="panel oss-manager" aria-label="OSS 管理">
    <div className="panel-heading oss-heading">
      <div><h2>MinIO / OSS 管理</h2><p>{site} · 当前登录会话独立连接</p></div>
      <span className={`oss-connection-state${connected ? " connected" : ""}`}>{connected ? "已连接" : "未连接"}</span>
    </div>
    {error && <p className="danger-copy" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!data && !error && <p role="status">正在加载 OSS 实例…</p>}
    {data?.read_only && <p className="inline-message">OSS 只读：仅可浏览和下载，不能上传、删除或修改。</p>}
    <fieldset disabled={busy || batchRunning} className="oss-controls">
      <section className="oss-section oss-connection-section" aria-label="连接与实例">
        <div className="oss-section-heading"><h3>连接与实例</h3></div>
        <div className="oss-connection-toolbar">
          <label>OSS 实例<select aria-label="OSS 实例" value={instance} onChange={(event) => {
            const next = event.target.value;
            void perform(async () => {
              if (activeInstance.current) await disconnectOss(site, activeInstance.current);
              resetConnection();
              setInstance(next);
              setEditor(undefined);
            });
          }}><option value="" disabled>选择实例</option>{Object.keys(data?.instances || {}).map((name) => <option key={name}>{name}</option>)}</select></label>
          <div className="oss-actions">
            <button className="button primary" disabled={!instance} onClick={() => void connectInstance()}>连接 / 刷新</button>
            <button className="button" disabled={!connected} onClick={() => void perform(async () => {
              await disconnectOss(site, instance);
              resetConnection();
              setMessage("当前会话已断开");
            })}>断开连接</button>
          </div>
          {data?.can_manage_instances && <div className="oss-actions oss-instance-actions">
            <button className="button" onClick={() => setEditor({ name: "", original: null, input: newInstance() })}>添加 OSS 实例</button>
            <button className="button" disabled={!instance} onClick={() => setEditor({ name: instance, original: instance, input: { ...data.instances[instance], access_key: "", secret_key: "" } })}>编辑实例</button>
            <button className="button danger-text" disabled={!instance} onClick={() => void removeInstance()}>删除实例配置</button>
          </div>}
        </div>
        {data && !Object.keys(data.instances).length && <p>暂无 OSS 实例{data.can_manage_instances ? "，请先添加。" : "，请联系开发者配置。"}</p>}
        {instance && data?.instances[instance] && <p className="muted-text oss-endpoint">{data.instances[instance].endpoint}{data.instances[instance].bucket && ` · ${data.instances[instance].bucket}`}</p>}
        {editor && <dialog ref={editorDialog} className="oss-instance-dialog" aria-label={editor.original === null ? "添加 OSS 实例" : "编辑 OSS 实例"}
          onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => setEditor(undefined)}>
        <form onSubmit={(event) => void submitInstance(event)} className="oss-instance-form">
          <h3>{editor.original === null ? "添加 OSS 实例" : "编辑 OSS 实例"}</h3>
          {error && <p role="alert" className="danger-copy">{error}</p>}
          <div className="form-grid">
            <label>实例名称<input required maxLength={100} disabled={editor.original !== null} value={editor.name} onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></label>
            <label>Bucket<input required minLength={3} maxLength={63} placeholder="指定此实例使用的 Bucket" value={editor.input.bucket} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, bucket: event.target.value } })} /></label>
            <label className="oss-field-wide">Endpoint<input required type="url" placeholder="https://s3.example.com" value={editor.input.endpoint} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, endpoint: event.target.value } })} /></label>
            <label>Access Key<input type="password" autoComplete="new-password" required={editor.original === null} placeholder={editor.original === null ? "" : "留空保留现有凭据"} value={editor.input.access_key} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, access_key: event.target.value } })} /></label>
            <label>Secret Key<input type="password" autoComplete="new-password" required={editor.original === null} placeholder={editor.original === null ? "" : "留空保留现有凭据"} value={editor.input.secret_key} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, secret_key: event.target.value } })} /></label>
          </div>
          <details><summary>高级设置（可选）</summary><div className="form-grid">
            <label>Region<input placeholder="留空使用默认签名区域" value={editor.input.region} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, region: event.target.value } })} /></label>
            <label className="checkbox-control"><input type="checkbox" checked={editor.input.path_style} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, path_style: event.target.checked } })} />Path-style（MinIO）</label>
            <label className="checkbox-control"><input type="checkbox" checked={editor.input.verify_ssl} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, verify_ssl: event.target.checked } })} />校验 TLS 证书</label>
          </div></details>
          <div className="button-row"><button className="button primary" type="submit">保存实例</button><button className="button" type="button" onClick={() => setEditor(undefined)}>取消编辑</button></div>
        </form></dialog>}
      </section>
    </fieldset>
        {connected && bucket && <div className="oss-file-workspace">
          <nav className="panel file-browser oss-directory-pane" aria-label="OSS 目录树">
            <div className="file-tree-heading"><div><h3>目录</h3><p title={bucket}>{bucket}</p></div></div>
            <div className="file-tree-scroll">
              <fieldset disabled={busy || batchRunning} className="oss-directory-controls">
                <div className={`file-tree-node file-tree-root oss-directory-node${!prefix ? " active" : ""}`}>
                  <span aria-hidden="true" />
                  <span className="file-tree-icon" aria-hidden="true">▰</span>
                  <button className="oss-directory-link file-tree-name" type="button"
                    aria-current={!prefix ? "location" : undefined} onClick={() => void perform(() => loadObjects(bucket, ""))}>
                    Bucket 根目录
                  </button>
                </div>
                {renderDirectories("")}
              </fieldset>
            </div>
            <small className="oss-directory-hint muted-text">目录随右侧对象列表分页加载</small>
          </nav>
          <section className="oss-file-pane" aria-label="OSS 文件列表">
          <fieldset disabled={busy || batchRunning} className="oss-controls">
          <form className="oss-section oss-path-toolbar" aria-label="路径导航" onSubmit={(event) => void submitPath(event)}>
            <label>路径<input className="monospace" placeholder="/（Bucket 根目录）" value={pathInput} onChange={(event) => setPathInput(event.target.value)} /></label>
            <div className="oss-actions">
              <button className="button primary" type="submit">打开 / 刷新对象</button>
              <button className="button" type="button" disabled={!prefix} onClick={() => void perform(() => loadObjects(bucket, prefix.slice(0, prefix.slice(0, -1).lastIndexOf("/") + 1)))}>上一级</button>
              <button className="button" type="button" disabled={!prefix} onClick={() => void perform(() => loadObjects(bucket, ""))}>根目录</button>
            </div>
          </form>
          {!data?.read_only && <form className="oss-upload-toolbar" onSubmit={(event) => void submitUpload(event)}>
            <label>上传文件<input ref={uploadInput} type="file" required onChange={(event) => {
              const next = event.target.files?.[0];
              setFile(next);
              setUploadName(next?.name || "");
            }} /></label>
            <label><span>文件名 <small id="oss-upload-location" className="muted-text oss-upload-location">上传位置：{bucket}/{prefix}</small></span>
              <input required aria-label="文件名" aria-describedby="oss-upload-location" pattern="[^/]+" title="只填写文件名，目录请在路径栏中打开" value={uploadName} onChange={(event) => setUploadName(event.target.value)} /></label>
            <div className="oss-actions oss-upload-actions">
              <button className="button primary" type="submit" disabled={!file || !uploadName}>上传 / 替换</button>
              <button className="button" type="button" onClick={() => folderInput.current?.click()}>上传文件夹</button>
              <input ref={folderInput} type="file" hidden aria-label="选择上传文件夹" {...{ webkitdirectory: "" }}
                onChange={(event) => void uploadFolder(event.currentTarget)} />
            </div>
            {folderUpload && <small className="muted-text oss-upload-progress" role="status">
              正在上传文件夹：{folderUpload.completed}/{folderUpload.total} 个文件
            </small>}
          </form>}
          </fieldset>
          <OssBatchActions key={`${instance}:${bucket}`} site={site} instance={instance} bucket={bucket} prefix={prefix}
            selected={selected} readOnly={Boolean(data?.read_only)} disabled={busy} targetWindow={targetWindow}
            onRunningChange={setBatchRunning} onDeleted={() => perform(() => loadObjects())} />
          <fieldset disabled={busy || batchRunning} className="oss-controls">
          <div className="oss-actions oss-pagination">
            <label>每页条数<select value={pageSize} onChange={(event) => {
              const size = Number(event.target.value);
              void perform(async () => {
                await loadObjects(bucket, prefix, "", size);
                setPageSize(size);
              });
            }}>
              {[10, 20, 50, 100].map((size) => <option key={size} value={size}>{size} 条</option>)}
            </select></label>
            <span className="muted-text">文件夹也计入条数</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th className="oss-select-cell"><input type="checkbox" aria-label="全选当前页" disabled={!visibleKeys.length}
              checked={visibleKeys.length > 0 && visibleKeys.every((key) => selected.includes(key))}
              ref={(input) => { if (input) input.indeterminate = selected.length > 0 && selected.length < visibleKeys.length; }}
              onChange={(event) => setSelected(event.target.checked ? visibleKeys : [])} /></th><th>名称</th><th>大小</th><th>修改时间</th><th>操作</th></tr></thead>
            <tbody>
              {objects.prefixes.map((folder) => <tr key={`prefix:${folder}`}><td className="oss-select-cell"><input type="checkbox" aria-label={`选择 ${objectName(folder)}`} title={folder} checked={selected.includes(folder)} onChange={(event) => selectKey(folder, event.target.checked)} /></td><td><button className="text-button" title={folder} onClick={() => void perform(() => loadObjects(bucket, folder))}>{objectName(folder)}</button></td><td colSpan={3}>目录</td></tr>)}
              {objects.objects.map((object) => <tr key={object.key}><td className="oss-select-cell"><input type="checkbox" aria-label={`选择 ${objectName(object.key)}`} title={object.key} checked={selected.includes(object.key)} onChange={(event) => selectKey(object.key, event.target.checked)} /></td><td className="oss-object-key" title={object.key}>{objectName(object.key)}</td><td>{formatFileSize(object.size)}</td><td>{new Date(object.modified_at).toLocaleString()}</td><td><div className="button-row">
                <button className="button" aria-label={`详情 ${objectName(object.key)}`} onClick={() => void perform(async () => {
                  const value = await getOssObjectDetails(site, instance, bucket, object.key);
                  if (mounted.current) setDetails(value);
                })}>详情</button>
                <button className="button" aria-label={`下载 ${objectName(object.key)}`} onClick={() => void perform(async () => { await downloadOssObject(site, instance, bucket, object.key); setMessage("下载完成"); })}>下载</button>
                {!data?.read_only && <button className="button danger-text" onClick={async () => {
                  if (!(await confirm(`永久删除对象 ${bucket}/${object.key}？`, { danger: true, context: `${site} / ${instance}` }))) return;
                  await perform(async () => {
                    await deleteOssObject(site, instance, bucket, object.key);
                    await loadObjects();
                    setMessage("对象已删除");
                  });
                }} aria-label={`删除 ${objectName(object.key)}`}>删除</button>}
              </div></td></tr>)}
              {!objects.prefixes.length && !objects.objects.length && <tr><td colSpan={5}>暂无对象</td></tr>}
            </tbody>
          </table></div>
          {objects.continuation && <button className="button" onClick={() => void perform(() => loadObjects(bucket, prefix, objects.continuation))}>下一页</button>}
          </fieldset>
          </section>
        </div>}
    {busy && !folderUpload && <p role="status">正在处理 OSS 请求…</p>}
    {details && <dialog ref={detailsDialog} className="oss-object-details" aria-label={`文件详情：${objectName(details.key)}`} onClose={() => setDetails(undefined)}>
      <div className="oss-details-heading">
        <h2>{objectName(details.key)} · 文件详情</h2>
        <button className="button" onClick={() => detailsDialog.current?.close()}>关闭详情</button>
      </div>
      <dl className="oss-details-properties">
        {Object.entries({
          Bucket: details.bucket,
          Key: details.key,
          大小: `${formatFileSize(details.size)} (${details.size} B)`,
          修改时间: details.modified_at ? new Date(details.modified_at).toLocaleString() : "未提供",
          "Content-Type": details.content_type,
          ETag: details.etag,
          "Content-Disposition": details.content_disposition,
          "Content-Encoding": details.content_encoding,
          "Cache-Control": details.cache_control,
          Expires: details.expires ? new Date(details.expires).toLocaleString() : "",
          "Storage Class": details.storage_class,
          "Version ID": details.version_id,
          "Server-side Encryption": details.server_side_encryption,
        }).filter(([, value]) => value !== "").map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
      <h3>自定义 Metadata</h3>
      {Object.keys(details.metadata).length ? <div className="table-wrap">
        <table className="oss-metadata-table">
          <thead><tr><th>键</th><th>值</th></tr></thead>
          <tbody>{Object.entries(details.metadata).map(([name, value]) => <tr key={name}><td>{name}</td><td>{value}</td></tr>)}</tbody>
        </table>
      </div> : <p className="muted-text">无自定义 Metadata</p>}
    </dialog>}
  </section>;
}
