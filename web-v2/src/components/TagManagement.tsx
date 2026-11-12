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
import type { TagInfo } from "../shared/types";
import { tagTextColor } from "../sidebarTree";

const DEFAULT_TAG_COLOR = "#8b5cf6";

interface TagManagementProps {
  tags: TagInfo[];
  saving: boolean;
  onCreate: () => void;
  onRename: (tag: TagInfo) => void;
  onDelete: (tag: TagInfo) => void;
  onColor: (tag: string, color: string) => void;
}

function TagRow({ tag, saving, onRename, onDelete, onColor }: {
  tag: TagInfo;
  saving: boolean;
  onRename: () => void;
  onDelete: () => void;
  onColor: (color: string) => void;
}) {
  const [draft, setDraft] = useState(tag.color || DEFAULT_TAG_COLOR);
  useEffect(() => setDraft(tag.color || DEFAULT_TAG_COLOR), [tag.color]);

  return <div className="tag-management-row">
    <div className="tag-management-preview" style={tag.color ? { backgroundColor: tag.color, color: tagTextColor(tag.color) } : undefined}>
      <strong>{tag.name}</strong><small>{tag.site_count} sites</small>
    </div>
    <label>Color<input type="color" aria-label={`${tag.name} color`} value={draft} disabled={saving} onChange={(event) => setDraft(event.target.value)} /></label>
    <button className="button" type="button" disabled={saving || draft.toLowerCase() === tag.color.toLowerCase()} onClick={() => onColor(draft)}>Save Color</button>
    {tag.color && <button className="text-button" type="button" disabled={saving} onClick={() => onColor("")}>Reset to Default</button>}
    <button className="button" type="button" disabled={saving} onClick={onRename}>Rename</button>
    <button className="button danger-text" type="button" disabled={saving || tag.site_count > 0} title={tag.site_count ? "Tags assigned to sites cannot be deleted" : undefined} onClick={onDelete}>Delete</button>
  </div>;
}

export function TagManagement({ tags, saving, onCreate, onRename, onDelete, onColor }: TagManagementProps) {
  return <div className="tag-management">
    <div className="page-heading">
      <div><span className="eyebrow">Tag Management</span><h1>Tag Management</h1><p>Manage site categories, names, and colors in the resource tree.</p></div>
      <button className="button primary" type="button" disabled={saving} onClick={onCreate}>Add Tag</button>
    </div>
    <section className="panel tag-management-list">
      {tags.map((tag) => <TagRow key={tag.name} tag={tag} saving={saving}
        onRename={() => onRename(tag)} onDelete={() => onDelete(tag)} onColor={(color) => onColor(tag.name, color)} />)}
      {tags.length === 0 && <div className="empty-state">No tags yet. Click Add Tag to create one.</div>}
    </section>
  </div>;
}
