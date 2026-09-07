import { describe, expect, it } from "vitest";

import { matchesFuzzySearch } from "./fuzzySearch";

describe("fuzzy search", () => {
  it("matches non-contiguous characters without case sensitivity", () => {
    expect(matchesFuzzySearch(["Production"], "prdctn")).toBe(true);
    expect(matchesFuzzySearch(["API-02"], "ap2")).toBe(true);
  });

  it("allows search tokens to match different resource fields", () => {
    expect(matchesFuzzySearch(["Production", "api-02", "restart"], "prod rstrt")).toBe(true);
    expect(matchesFuzzySearch(["Production", "api-02", "restart"], "prod missing")).toBe(false);
  });
});
