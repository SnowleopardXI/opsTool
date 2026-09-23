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
      <strong>{tag.name}</strong><small>{tag.site_count} 个 Site</small>
    </div>
    <label>颜色<input type="color" aria-label={`${tag.name} 的颜色`} value={draft} disabled={saving} onChange={(event) => setDraft(event.target.value)} /></label>
    <button className="button" type="button" disabled={saving || draft.toLowerCase() === tag.color.toLowerCase()} onClick={() => onColor(draft)}>保存颜色</button>
    {tag.color && <button className="text-button" type="button" disabled={saving} onClick={() => onColor("")}>恢复默认</button>}
    <button className="button" type="button" disabled={saving} onClick={onRename}>重命名</button>
    <button className="button danger-text" type="button" disabled={saving || tag.site_count > 0} title={tag.site_count ? "已关联 Site 的 TAG 不可删除" : undefined} onClick={onDelete}>删除</button>
  </div>;
}

export function TagManagement({ tags, saving, onCreate, onRename, onDelete, onColor }: TagManagementProps) {
  return <div className="tag-management">
    <div className="page-heading">
      <div><span className="eyebrow">Tag Management</span><h1>TAG 管理</h1><p>集中管理站点分类、名称与左侧资源树的显示颜色。</p></div>
      <button className="button primary" type="button" disabled={saving} onClick={onCreate}>新增 TAG</button>
    </div>
    <section className="panel tag-management-list">
      {tags.map((tag) => <TagRow key={tag.name} tag={tag} saving={saving}
        onRename={() => onRename(tag)} onDelete={() => onDelete(tag)} onColor={(color) => onColor(tag.name, color)} />)}
      {tags.length === 0 && <div className="empty-state">暂无 TAG，点击「新增 TAG」创建。</div>}
    </section>
  </div>;
}
