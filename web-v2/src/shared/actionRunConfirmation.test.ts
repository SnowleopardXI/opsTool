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

import { ACTION_RUN_CONFIRM_DELAY_SECONDS, actionRunConfirmationMessage } from "./actionRunConfirmation";

describe("action run confirmation", () => {
  it("requires a three-second safety delay", () => {
    expect(ACTION_RUN_CONFIRM_DELAY_SECONDS).toBe(3);
  });

  it("identifies the action and its site, VM, and service", () => {
    expect(
      actionRunConfirmationMessage({ site: "prod-cn", vm: "web-01", service: "api", action: "restart" }),
    ).toBe('Run action "restart" on this target?\n\nSite: prod-cn\nVM: web-01\nService: api');
  });
});
