import { describe, expect, it } from "vitest";

import { groupSiteSummariesByTag, siteTagLabel } from "./siteTags";
import type { ConfigSummary } from "./types";

function summary(site: string, tag: string): ConfigSummary {
  return { site, tag, vm_count: 0, service_count: 0, action_count: 0 };
}

describe("site tags", () => {
  it("uses the untagged label for blank and legacy values", () => {
    expect(siteTagLabel("")).toBe("Untagged");
    expect(siteTagLabel("   ")).toBe("Untagged");
    expect(siteTagLabel(undefined)).toBe("Untagged");
  });

  it("groups sites by tag, sorts groups, and leaves untagged last", () => {
    expect(
      groupSiteSummariesByTag([
        summary("zeta", "Production"),
        summary("legacy", ""),
        summary("alpha", "Production"),
        summary("test", "Development"),
      ]),
    ).toEqual([
      { tag: "Development", summaries: [summary("test", "Development")] },
      { tag: "Production", summaries: [summary("alpha", "Production"), summary("zeta", "Production")] },
      { tag: "Untagged", summaries: [summary("legacy", "")] },
    ]);
  });
});
