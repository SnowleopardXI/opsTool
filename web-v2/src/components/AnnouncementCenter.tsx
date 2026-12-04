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
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { getAnnouncements, publishAnnouncement, readAnnouncement } from "../shared/api";
import type { Announcement, AuthUser } from "../shared/types";

function Markdown({ body }: { body: string }) {
  return <div className="announcement-markdown"><ReactMarkdown skipHtml remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown></div>;
}

function PublicationTime({ announcement }: { announcement: Announcement }) {
  return <p className="muted-text announcement-meta">发布于 <time dateTime={announcement.created_at}>{new Date(announcement.created_at).toLocaleString()}</time> · {announcement.author_name}</p>;
}

function AnnouncementDetails({ announcement, primary = false }: { announcement: Announcement; primary?: boolean }) {
  const Heading = primary ? "h2" : "h3";
  const isRead = Boolean(announcement.read_at);

  return <>
    <header className="announcement-entry-heading">
      <div className="announcement-title-group">
        <p className="announcement-field-label">公告标题</p>
        <Heading className="announcement-title" tabIndex={primary ? -1 : undefined}>{announcement.title}</Heading>
      </div>
      <div className="announcement-status-group">
        <span className="announcement-field-label">阅读状态</span>
        <span className={`announcement-status ${isRead ? "is-read" : "is-unread"}`}>{isRead ? "已读" : "未读"}</span>
      </div>
    </header>
    <PublicationTime announcement={announcement} />
    <section className="announcement-body" aria-label="公告正文">
      <p className="announcement-field-label">公告正文</p>
      <Markdown body={announcement.body} />
    </section>
  </>;
}

export function AnnouncementCenter({ user }: { user: Pick<AuthUser, "id" | "is_dev" | "is_local_admin"> }) {
  const [unread, setUnread] = useState<Announcement[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>();
  const [mode, setMode] = useState<"inbox" | "board" | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const current = unread[0];
  const canPublish = user.is_dev || user.is_local_admin;

  useEffect(() => {
    let active = true;
    getAnnouncements(true).then((items) => {
      if (!active) return;
      setUnread(items);
      if (items.length) setMode("inbox");
    }).catch((reason) => {
      if (active) setError(`加载公告失败：${reason instanceof Error ? reason.message : String(reason)}`);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const currentId = mode === "inbox" ? current?.id : undefined;
  useEffect(() => {
    if (!mode || !dialog.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    dialog.current.scrollTop = 0;
    dialog.current.querySelector("h2")?.focus();
  }, [mode, currentId]);

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function openBoard() {
    await perform(async () => {
      setMode("board");
      setAnnouncements(undefined);
      setAnnouncements(await getAnnouncements());
    });
  }

  async function acknowledge(item: Announcement) {
    await perform(async () => {
      const { read_at } = await readAnnouncement(item.id);
      setUnread((items) => items.filter((value) => value.id !== item.id));
      setAnnouncements((items) => items?.map((value) => value.id === item.id ? { ...value, read_at } : value));
      if (mode === "inbox" && unread.length === 1) setMode(null);
    });
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await perform(async () => {
      const value = await publishAnnouncement(title.trim(), body);
      setAnnouncements((items) => [...(items || []), value]);
      setTitle("");
      setBody("");
      setMessage("公告已发布，其他用户登录时将按顺序看到。");
    });
  }

  return <>
    <button className="button" type="button" disabled={busy || loading} onClick={() => void openBoard()}>
      公告栏{unread.length > 0 && `（${unread.length} 未读）`}
    </button>
    {!mode && error && <span className="announcement-error" role="alert">{error}
      <button className="text-button" disabled={busy} onClick={() => void perform(async () => {
        const items = await getAnnouncements(true);
        setUnread(items);
        if (items.length) setMode("inbox");
      })}>重试加载公告</button>
    </span>}
    {mode && <dialog ref={dialog} className="announcement-dialog" aria-label={mode === "inbox" ? "未读公告" : "公告栏"}
      onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={() => setMode(null)}>
      {mode === "inbox" && current ? <>
        <p className="muted-text">未读公告 · 剩余 {unread.length} 条，按发布时间顺序展示</p>
        <article className="announcement-entry announcement-entry-inbox">
          <AnnouncementDetails announcement={current} primary />
        </article>
        {error && <p role="alert" className="danger-copy">{error}</p>}
        <div className="button-row">
          <button className="button primary" disabled={busy} onClick={() => void acknowledge(current)}>{unread.length > 1 ? "已读，下一条" : "已读，关闭"}</button>
          <button className="button" disabled={busy} onClick={() => dialog.current?.close()}>稍后阅读</button>
        </div>
      </> : <>
        <div className="announcement-heading"><h2 tabIndex={-1}>公告栏</h2>
          <button className="button" disabled={busy} onClick={() => dialog.current?.close()}>关闭公告栏</button></div>
        {error && <p role="alert" className="danger-copy">{error}</p>}
        {message && <p role="status">{message}</p>}
        {!announcements && <p>{busy ? "正在加载公告…" : <button className="button" onClick={() => void openBoard()}>重试加载公告</button>}</p>}
        {canPublish && <form className="announcement-form" onSubmit={(event) => void publish(event)}>
          <fieldset disabled={busy || !announcements}>
            <legend>发布公告</legend>
            <label>公告标题<input required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <label>公告内容（Markdown）<textarea required rows={8} maxLength={20000} value={body} onChange={(event) => setBody(event.target.value)} /></label>
            {body.trim() && <details><summary>Markdown 预览</summary><Markdown body={body} /></details>}
            <button type="submit" className="button primary" disabled={!title.trim() || !body.trim()}>发布公告</button>
          </fieldset>
        </form>}
        {announcements?.length === 0 && <p>暂无公告。</p>}
        {announcements?.map((item) => <article className="announcement-entry" key={item.id}>
          <AnnouncementDetails announcement={item} />
          {!item.read_at && <button className="button" disabled={busy} onClick={() => void acknowledge(item)}>标记已读：{item.title}</button>}
        </article>)}
      </>}
    </dialog>}
  </>;
}
