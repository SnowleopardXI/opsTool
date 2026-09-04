import { describe, expect, it } from "vitest";

import { countdownRemaining } from "./countdownTimer";

describe("countdown timer", () => {
  it("derives remaining time from the absolute deadline", () => {
    expect(countdownRemaining(60_000, 5_000)).toBe(55_000);
    expect(countdownRemaining(60_000, 26_000)).toBe(34_000);
  });

  it("never reports a negative remaining duration", () => {
    expect(countdownRemaining(60_000, 60_001)).toBe(0);
  });
});
