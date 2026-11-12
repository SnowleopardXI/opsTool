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

    expect(html).toContain("Tag Management");
    expect(html).toContain("background-color:#ffffff;color:#000000");
    expect(html).toContain("2 sites");
    expect(html).toMatch(/disabled="" title="Tags assigned to sites cannot be deleted">Delete/);
    expect(html).toContain("Add Tag");
  });
});
