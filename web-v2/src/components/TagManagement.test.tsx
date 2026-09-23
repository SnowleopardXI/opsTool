import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { TagManagement } from "./TagManagement";

describe("TAG management page", () => {
  it("lists assigned and unassigned tags with color previews and guarded deletion", () => {
    const html = renderToStaticMarkup(<TagManagement
      tags={[
        { name: "Production", color: "#ffffff", site_count: 2 },
        { name: "New", color: "", site_count: 0 },
      ]}
      saving={false}
      onCreate={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      onColor={vi.fn()}
    />);

    expect(html).toContain("TAG 管理");
    expect(html).toContain("background-color:#ffffff;color:#000000");
    expect(html).toContain("2 个 Site");
    expect(html).toMatch(/disabled="" title="已关联 Site 的 TAG 不可删除">删除/);
    expect(html).toContain("新增 TAG");
  });
});
