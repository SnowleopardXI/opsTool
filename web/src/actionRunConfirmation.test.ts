import { describe, expect, it } from "vitest";

import { actionRunConfirmationMessage } from "./actionRunConfirmation";

describe("action run confirmation", () => {
  it("identifies the action and its site, VM, and service", () => {
    expect(
      actionRunConfirmationMessage({ site: "prod-cn", vm: "web-01", service: "api", action: "restart" }),
    ).toBe('Run action "restart" on this target?\n\nSite: prod-cn\nVM: web-01\nService: api');
  });
});
