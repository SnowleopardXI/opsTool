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

import { downloadOssJob, getCurrentOssJob, getOssJob, startOssBatch, stopOssJob } from "../shared/api";
import type { OssBatchInput, OssBatchJob } from "../shared/types";
import { formatFileSize } from "../shared/remoteFileUtils";
import { showUiConfirm } from "../dialogs";

const stateLabels = { running: "执行中", completed: "已完成", cancelled: "已停止", failed: "执行失败" };
const actionLabels = { query: "批量查询", download: "批量下载", delete: "批量删除" };

function resultLabel(item: OssBatchJob["results"][number], query: boolean) {
  if (item.status === "cancelled") return "已停止";
  if (query) {
    if (item.exists === false) return "不存在";
    return item.status === "success" ? "存在" : "查询失败";
  }
  return item.status === "success" ? "成功" : "失败";
}

export function OssBatchActions({ site, instance, bucket, prefix, selected, readOnly, disabled, targetWindow, onRunningChange, onDeleted }: {
  site: string; instance: string; bucket: string; prefix: string; selected: string[];
  readOnly: boolean; disabled: boolean; targetWindow?: Window;
  onRunningChange: (running: boolean) => void; onDeleted: () => Promise<void>;
}) {
  const [action, setAction] = useState<"query" | "download">();
  const [lines, setLines] = useState("");
  const [latestJson, setLatestJson] = useState(true);
  const [job, setJob] = useState<OssBatchJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  const [queryResultsOpen, setQueryResultsOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const resultsDialog = useRef<HTMLDialogElement>(null);
  const presentedQuery = useRef("");
  const callbacks = useRef({ onRunningChange, onDeleted });
  callbacks.current = { onRunningChange, onDeleted };
  const refreshed = useRef("");
  const active = useRef(true);
  const running = job?.state === "running";

  useEffect(() => {
    active.current = true;
    getCurrentOssJob(site, instance).then(async ({ job: value }) => {
      if (active.current && value) await accept(value);
    }).catch((reason) => { if (active.current) setError(String(reason)); })
      .finally(() => { if (active.current) setLoading(false); });
    return () => { active.current = false; callbacks.current.onRunningChange(false); };
  }, [site, instance]);

  useEffect(() => {
    callbacks.current.onRunningChange(running || busy || loading);
  }, [running, busy, loading]);

  useEffect(() => {
    if (action) dialog.current?.showModal();
  }, [action]);

  useEffect(() => {
    if (queryResultsOpen && !resultsDialog.current?.open) resultsDialog.current?.showModal();
  }, [queryResultsOpen]);

  async function accept(value: OssBatchJob) {
    if (!active.current) return;
    setJob(value);
    if (value.action === "query" && value.state !== "running" && presentedQuery.current !== value.id) {
      presentedQuery.current = value.id;
      setQueryResultsOpen(true);
    }
    if (value.action === "delete" && value.state !== "running" && refreshed.current !== value.id) {
      refreshed.current = value.id;
      await callbacks.current.onDeleted();
    }
  }

  useEffect(() => {
    if (!job || !running) return;
    const id = job.id;
    let cancelled = false;
    async function poll() {
      try {
        const value = await getOssJob(site, instance, id);
        if (cancelled) return;
        await accept(value);
      } catch (reason) {
        if (!cancelled) setError(`读取任务失败，请点击“刷新任务”重试：${reason instanceof Error ? reason.message : String(reason)}`);
      }
    }
    const timer = setTimeout(() => void poll(), 1000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [site, instance, job]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (reason) { if (active.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (active.current) setBusy(false); }
  }

  async function start(input: OssBatchInput) {
    await perform(async () => {
      const value = await startOssBatch(site, instance, input);
      setStopping(false);
      await accept(value);
      if (active.current) setAction(undefined);
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    const keys = lines.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (!keys.length || keys.length > 10000) {
      setError("请输入 1 至 10000 个文件或文件夹，每行一项。");
      return;
    }
    if (keys.some((key) => new TextEncoder().encode(key).length > 1024 || key.includes("\0"))) {
      setError("每项路径不能包含空字符，且 UTF-8 长度不能超过 1024 字节。");
      return;
    }
    await start({ action, bucket, prefix, keys, latest_json: action === "download" && latestJson, selection: false });
  }

  async function removeSelected() {
    if (!(await showUiConfirm(`永久删除选中的 ${selected.length} 项？所选文件夹及其中全部对象将递归删除，无法撤销。`, {
      danger: true, context: `${site} / ${instance} / ${bucket}`, targetWindow,
    }))) return;
    await start({ action: "delete", bucket, prefix, keys: selected, latest_json: false, selection: true });
  }

  const unavailable = disabled || busy || loading || running;
  const query = job?.action === "query";
  const missing = job?.results.filter((item) => item.exists === false).length || 0;
  const summary = job ? query
    ? `存在 ${job.success}，不存在 ${missing}，查询失败 ${job.failed - missing}`
    : `成功 ${job.success}，失败 ${job.failed}，对象 ${job.objects}，${formatFileSize(job.bytes)}` : "";
  const resultsTable = job && job.results.length > 0 ? <div className="table-wrap oss-batch-results">
    <table aria-label="批量操作结果">
      <thead><tr><th>输入路径</th><th>实际路径 / 结果</th>{query && <th>类型</th>}<th>{query ? "结果" : "状态"}</th>{!query && <><th>对象数</th><th>大小</th></>}</tr></thead>
      <tbody>{job.results.map((item, index) => <tr key={index}>
        <td className="monospace">{item.input}</td><td className="monospace">{item.key}{item.message && <small className="danger-copy">{item.message}</small>}</td>
        {query && <td>{item.kind === "folder" ? "目录" : item.kind === "file" ? "文件" : "—"}</td>}
        <td>{resultLabel(item, query)}</td>
        {!query && <><td>{item.objects}</td><td>{formatFileSize(item.bytes)}</td></>}
      </tr>)}</tbody>
    </table>
  </div> : null;
  return <section className="oss-section oss-batch-section" aria-label="批量操作">
    <div className="oss-batch-toolbar">
      <strong>批量操作</strong>
      <button className="button" disabled={unavailable} onClick={() => { setError(""); setAction("query"); }}>批量查询</button>
      <button className="button" disabled={unavailable} onClick={() => { setError(""); setAction("download"); }}>批量下载</button>
      <span className="muted-text">已选 {selected.length} 项</span>
      <button className="button" disabled={unavailable || !selected.length} onClick={() => void start({
        action: "download", bucket, prefix, keys: selected, latest_json: false, selection: true,
      })}>下载所选 ZIP</button>
      {!readOnly && <button className="button danger-text" disabled={unavailable || !selected.length} onClick={() => void removeSelected()}>删除所选</button>}
      <button className="button" disabled={disabled || busy || loading} onClick={() => void perform(async () => {
        const value = job ? await getOssJob(site, instance, job.id) : (await getCurrentOssJob(site, instance)).job;
        if (value) await accept(value);
      })}>刷新任务</button>
    </div>
    {error && !action && <p role="alert" className="danger-copy">{error}</p>}
    {loading && <p role="status">正在读取批量任务…</p>}
    {job && <div className="oss-batch-progress" aria-label="批量任务">
      <div className="oss-batch-toolbar">
        <strong>{actionLabels[job.action]} · {stateLabels[job.state]}</strong>
        <span>{job.current} / {job.total}</span>
        {job.action === "query" && !running && <button className="button primary" onClick={() => setQueryResultsOpen(true)}>查看查询结果</button>}
        {running && <button className="button danger-text" disabled={busy || stopping} onClick={() => void perform(async () => {
          await accept(await stopOssJob(site, instance, job.id));
          setStopping(true);
        })}>{stopping ? "正在停止…" : "停止任务"}</button>}
        {job.download && <button className="button primary" disabled={busy} onClick={() => void perform(() => downloadOssJob(site, instance, job.id))}>保存下载 ZIP</button>}
      </div>
      <progress aria-label="批量任务进度" value={job.current} max={job.total} />
      <p role="status">{stopping && running ? "已请求停止；正在等待已发起的网络请求结束。" : job.message} {summary}</p>
      {job.error && <p role="alert" className="danger-copy">{job.error}</p>}
      {job.state === "cancelled" && job.action !== "query" && <p className="muted-text">{job.action === "delete" ? "已完成的删除不会回滚；已刷新列表。" : "下载中止不会提供不完整 ZIP。"}</p>}
      {job.action !== "query" && resultsTable}
      <small className="muted-text">关闭工作区或断开连接会停止当前任务。任务及下载结果暂存一小时，服务重启后失效。</small>
    </div>}
    {action && <dialog ref={dialog} className="oss-instance-dialog oss-batch-dialog" aria-label={actionLabels[action]}
      onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => setAction(undefined)}>
      <form onSubmit={(event) => void submit(event)}>
        <h3>{actionLabels[action]}</h3>
        {error && <p role="alert" className="danger-copy">{error}</p>}
        <fieldset disabled={busy} className="oss-controls">
          <label>每行一个文件或文件夹<textarea required rows={8} maxLength={10240000} className="monospace" value={lines}
            onChange={(event) => setLines(event.target.value)} placeholder={"reports\nfile.json\ns3://bucket/path/"} /></label>
          <p className="muted-text">当前目录：{bucket}/{prefix}。相对路径基于当前目录；以 /、{bucket}/ 或 s3://{bucket}/ 开头则基于 Bucket 根目录。最多 10000 项。</p>
          <p className="muted-text">文件夹可直接填写名称（例如 reports），无需末尾 /，仅查找当前目录下的对应文件夹，不跨目录搜索同名文件夹。</p>
          {action === "download" ? <>
            <label className="checkbox-control"><input type="checkbox" checked={latestJson} onChange={(event) => setLatestJson(event.target.checked)} />文件夹仅处理最新 JSON</label>
            <p className="muted-text">递归按修改时间选择最新 JSON；取消勾选则将整个文件夹打包为 ZIP 后合并下载。</p>
          </> : <p className="muted-text">仅检查目录或文件是否存在，不读取目录内文件，也不按 JSON 筛选。</p>}
          <div className="button-row"><button type="submit" className="button primary" disabled={!lines.trim()}>执行{actionLabels[action]}</button>
            <button type="button" className="button" onClick={() => setAction(undefined)}>取消</button></div>
        </fieldset>
      </form>
    </dialog>}
    {queryResultsOpen && job?.action === "query" && <dialog ref={resultsDialog} className="oss-instance-dialog oss-query-results-dialog"
      aria-label="批量查询结果" onClose={() => setQueryResultsOpen(false)}>
      <div className="oss-details-heading">
        <h2>批量查询结果 · {stateLabels[job.state]}</h2>
        <button className="button" onClick={() => resultsDialog.current?.close()}>关闭查询结果</button>
      </div>
      <p className="muted-text">查询位置：{job.bucket}/{job.prefix}</p>
      <p>{summary}</p>
      {job.error && <p role="alert" className="danger-copy">{job.error}</p>}
      {job.state === "cancelled" && <p role="status">查询已停止，仅显示停止前得到的结果。</p>}
      {resultsTable || <p className="muted-text">暂无查询结果。</p>}
    </dialog>}
  </section>;
}
