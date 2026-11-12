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
import { describe, expect, it } from "vitest";
import { fixedContext, resourceContext, siteCategory } from "./resourceContext";

describe("resource context", () => {
  it("uses the configured category and complete resource hierarchy", () => {
    expect(resourceContext(
      { site: "site-a", tag: "Production" },
      { vm: "vm-01", service: "api", action: "restart", path: "/srv/api" },
    )).toBe(
      "分类：Production / 站点：site-a / VM：vm-01 / 服务：api / 动作：restart / 路径：/srv/api",
    );
  });

  it("identifies sites without a category", () => {
    expect(siteCategory({ tag: "   " })).toBe("未分类");
    expect(resourceContext({ site: "lab", tag: "" })).toBe("分类：未分类 / 站点：lab");
  });

  it("creates fixed contexts for non-resource management dialogs", () => {
    expect(fixedContext("系统管理", "用户：LOCAL\\admin")).toBe(
      "分类：系统管理 / 用户：LOCAL\\admin",
    );
  });
});
