import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  createOssBucket, deleteOssBucket, deleteOssInstance, deleteOssObject, disconnectOss,
  downloadOssObject, getOssBuckets, getOssInstances, getOssObjects, saveOssInstance, uploadOssObject,
} from "../shared/api";
import type { OssInstanceInput, OssInstances, OssObjects } from "../shared/types";
import { formatFileSize } from "../shared/remoteFileUtils";
import { showUiConfirm } from "../dialogs";

const emptyObjects: OssObjects = { prefixes: [], objects: [], continuation: "" };
const newInstance = (): OssInstanceInput => ({
  endpoint: "", region: "us-east-1", path_style: true, verify_ssl: true, access_key: "", secret_key: "",
});

export function OssManager({ site, onConfigChange }: { site: string; onConfigChange: () => Promise<void> }) {
  const [data, setData] = useState<OssInstances>();
  const [instance, setInstance] = useState("");
  const [connected, setConnected] = useState(false);
  const [buckets, setBuckets] = useState<string[]>([]);
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("");
  const [objects, setObjects] = useState<OssObjects>(emptyObjects);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editor, setEditor] = useState<{ name: string; original: string | null; input: OssInstanceInput }>();
  const [bucketName, setBucketName] = useState("");
  const [file, setFile] = useState<File>();
  const [objectKey, setObjectKey] = useState("");
  const activeInstance = useRef("");
  const uploadInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    getOssInstances(site).then((value) => {
      if (!active) return;
      setData(value);
      setInstance(Object.keys(value.instances)[0] || "");
    }).catch((reason) => { if (active) setError(String(reason)); });
    return () => {
      active = false;
      if (activeInstance.current) {
        void disconnectOss(site, activeInstance.current, true)
          .catch((reason) => console.error("Failed to disconnect OSS session", reason));
      }
    };
  }, [site]);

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
    setBuckets([]);
    setBucket("");
    setPrefix("");
    setObjects(emptyObjects);
    setFile(undefined);
    setObjectKey("");
    if (uploadInput.current) uploadInput.current.value = "";
  }

  async function loadObjects(selectedBucket = bucket, selectedPrefix = prefix, continuation = "") {
    const value = await getOssObjects(site, instance, selectedBucket, selectedPrefix, continuation);
    setBucket(selectedBucket);
    setPrefix(selectedPrefix);
    setObjects(value);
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
    if (!(await showUiConfirm(`删除 OSS 实例配置 ${instance}？这不会删除远端数据。`, { danger: true, context: site }))) return;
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

  return <section className="panel oss-manager" aria-label="OSS 管理">
    <div className="panel-heading">
      <div><h2>OSS 管理</h2><p>{site} · 每个用户的登录会话独立连接，不影响其他用户。</p></div>
      {data?.can_manage_instances && <button className="button" disabled={busy} onClick={() => setEditor({ name: "", original: null, input: newInstance() })}>添加 OSS 实例</button>}
    </div>
    {error && <p className="danger-copy" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!data && !error && <p role="status">正在加载 OSS 实例…</p>}
    {data?.read_only && <p className="inline-message">OSS 只读：仅可浏览和下载，不能上传、删除或修改。</p>}
    <fieldset disabled={busy} className="oss-controls">
      {editor && <form onSubmit={(event) => void submitInstance(event)} className="oss-instance-form">
        <h3>{editor.original === null ? "添加 OSS 实例" : "编辑 OSS 实例"}</h3>
        <div className="form-grid">
          <label>实例名称<input required maxLength={100} disabled={editor.original !== null} value={editor.name} onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></label>
          <label>Endpoint<input required type="url" placeholder="https://s3.example.com" value={editor.input.endpoint} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, endpoint: event.target.value } })} /></label>
          <label>Region<input required value={editor.input.region} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, region: event.target.value } })} /></label>
          <label>Access Key<input type="password" autoComplete="new-password" required={editor.original === null} placeholder={editor.original === null ? "" : "留空保留现有凭据"} value={editor.input.access_key} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, access_key: event.target.value } })} /></label>
          <label>Secret Key<input type="password" autoComplete="new-password" required={editor.original === null} placeholder={editor.original === null ? "" : "留空保留现有凭据"} value={editor.input.secret_key} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, secret_key: event.target.value } })} /></label>
          <label className="checkbox-control"><input type="checkbox" checked={editor.input.path_style} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, path_style: event.target.checked } })} />Path-style（MinIO）</label>
          <label className="checkbox-control"><input type="checkbox" checked={editor.input.verify_ssl} onChange={(event) => setEditor({ ...editor, input: { ...editor.input, verify_ssl: event.target.checked } })} />校验 TLS 证书</label>
        </div>
        <div className="button-row"><button className="button primary" type="submit">保存实例</button><button className="button" type="button" onClick={() => setEditor(undefined)}>取消编辑</button></div>
      </form>}
      <div className="button-row">
        <label>OSS 实例<select aria-label="OSS 实例" value={instance} onChange={(event) => {
          const next = event.target.value;
          void perform(async () => {
            if (activeInstance.current) await disconnectOss(site, activeInstance.current);
            resetConnection();
            setInstance(next);
            setEditor(undefined);
          });
        }}><option value="" disabled>选择实例</option>{Object.keys(data?.instances || {}).map((name) => <option key={name}>{name}</option>)}</select></label>
        <button className="button primary" disabled={!instance} onClick={() => void perform(async () => {
          const value = await getOssBuckets(site, instance);
          activeInstance.current = instance;
          setBuckets(value.buckets);
          setConnected(true);
          setBucket("");
          setObjects(emptyObjects);
          setMessage("已连接");
        })}>连接 / 刷新 Bucket</button>
        <button className="button" disabled={!connected} onClick={() => void perform(async () => {
          await disconnectOss(site, instance);
          resetConnection();
          setMessage("当前会话已断开");
        })}>断开连接</button>
        {data?.can_manage_instances && instance && <>
          <button className="button" onClick={() => setEditor({ name: instance, original: instance, input: { ...data.instances[instance], access_key: "", secret_key: "" } })}>编辑实例</button>
          <button className="button danger-text" onClick={() => void removeInstance()}>删除实例配置</button>
        </>}
      </div>
      {data && !Object.keys(data.instances).length && <p>暂无 OSS 实例{data.can_manage_instances ? "，请先添加。" : "，请联系开发者配置。"}</p>}
      {instance && data?.instances[instance] && <p className="muted-text">{data.instances[instance].endpoint} · {data.instances[instance].region}</p>}
      {connected && <>
        <div className="button-row">
          <label>Bucket<select aria-label="Bucket" value={bucket} onChange={(event) => {
            const next = event.target.value;
            setObjects(emptyObjects);
            setBucket(next);
            setPrefix("");
            void perform(() => loadObjects(next, ""));
          }}><option value="" disabled>选择 Bucket</option>{buckets.map((name) => <option key={name}>{name}</option>)}</select></label>
          {!data?.read_only && <>
            <label>新 Bucket 名称<input value={bucketName} onChange={(event) => setBucketName(event.target.value)} /></label>
            <button className="button" disabled={!bucketName.trim()} onClick={() => void perform(async () => {
              await createOssBucket(site, instance, bucketName.trim());
              setBuckets((await getOssBuckets(site, instance)).buckets);
              setBucketName("");
              setMessage("Bucket 已创建");
            })}>创建 Bucket</button>
            <button className="button danger-text" disabled={!bucket} onClick={async () => {
              if (!(await showUiConfirm(`删除空 Bucket ${bucket}？非空 Bucket 将由服务端拒绝。`, { danger: true, context: `${site} / ${instance}` }))) return;
              await perform(async () => {
                await deleteOssBucket(site, instance, bucket);
                setBucket("");
                setObjects(emptyObjects);
                setBuckets((await getOssBuckets(site, instance)).buckets);
                setMessage("Bucket 已删除");
              });
            }}>删除 Bucket</button>
          </>}
        </div>
        {bucket && <>
          <div className="button-row">
            <label>对象前缀<input value={prefix} onChange={(event) => setPrefix(event.target.value)} /></label>
            <button className="button" onClick={() => void perform(() => loadObjects())}>打开 / 刷新对象</button>
            <button className="button" disabled={!prefix} onClick={() => void perform(() => loadObjects(bucket, prefix.replace(/[^/]+\/?$/, "")))}>上一级</button>
          </div>
          {!data?.read_only && <div className="button-row">
            <label>上传文件<input ref={uploadInput} type="file" onChange={(event) => {
              const next = event.target.files?.[0];
              setFile(next);
              setObjectKey(next ? `${prefix}${next.name}` : "");
            }} /></label>
            <label>对象 Key<input value={objectKey} onChange={(event) => setObjectKey(event.target.value)} /></label>
            <button className="button primary" disabled={!file || !objectKey} onClick={async () => {
              if (!file || !(await showUiConfirm(`上传到 ${bucket}/${objectKey}？同名对象将被替换。`, { context: `${site} / ${instance}` }))) return;
              await perform(async () => {
                await uploadOssObject(site, instance, bucket, objectKey, file);
                await loadObjects();
                setMessage("上传成功");
                setFile(undefined);
                if (uploadInput.current) uploadInput.current.value = "";
              });
            }}>上传 / 替换</button>
          </div>}
          <div className="table-wrap"><table>
            <thead><tr><th>对象</th><th>大小</th><th>修改时间</th><th>操作</th></tr></thead>
            <tbody>
              {objects.prefixes.map((folder) => <tr key={`prefix:${folder}`}><td><button className="text-button" onClick={() => void perform(() => loadObjects(bucket, folder))}>{folder}</button></td><td colSpan={3}>目录前缀</td></tr>)}
              {objects.objects.map((object) => <tr key={object.key}><td className="oss-object-key">{object.key}</td><td>{formatFileSize(object.size)}</td><td>{new Date(object.modified_at).toLocaleString()}</td><td><div className="button-row">
                <button className="button" onClick={() => void perform(async () => { await downloadOssObject(site, instance, bucket, object.key); setMessage("下载完成"); })}>下载 {object.key}</button>
                {!data?.read_only && <button className="button danger-text" onClick={async () => {
                  if (!(await showUiConfirm(`永久删除对象 ${bucket}/${object.key}？`, { danger: true, context: `${site} / ${instance}` }))) return;
                  await perform(async () => {
                    await deleteOssObject(site, instance, bucket, object.key);
                    await loadObjects();
                    setMessage("对象已删除");
                  });
                }}>删除 {object.key}</button>}
              </div></td></tr>)}
              {!objects.prefixes.length && !objects.objects.length && <tr><td colSpan={4}>暂无对象</td></tr>}
            </tbody>
          </table></div>
          {objects.continuation && <button className="button" onClick={() => void perform(() => loadObjects(bucket, prefix, objects.continuation))}>下一页</button>}
        </>}
      </>}
    </fieldset>
    {busy && <p role="status">正在处理 OSS 请求…</p>}
  </section>;
}
