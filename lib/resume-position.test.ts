import { describe, expect, it } from "vitest";

import { RESUME_END_MARGIN_SECONDS, clampResumeToDuration } from "./resume-position";

describe("clampResumeToDuration — never resume at or past the end", () => {
  it("leaves a position inside the video alone", () => {
    expect(clampResumeToDuration(0, 600)).toBe(0);
    expect(clampResumeToDuration(300, 600)).toBe(300);
    expect(clampResumeToDuration(598.9, 600)).toBe(598.9);
  });

  it("moves a position past the end of a shorter cut to just before the end", () => {
    expect(clampResumeToDuration(900, 600)).toBe(600 - RESUME_END_MARGIN_SECONDS);
    expect(clampResumeToDuration(599, 600)).toBe(595);
  });

  it("never goes below zero on a very short video", () => {
    expect(clampResumeToDuration(10, 3)).toBe(0);
  });

  it("leaves the position alone while the length is unknown", () => {
    expect(clampResumeToDuration(900, Number.NaN)).toBe(900);
    expect(clampResumeToDuration(900, Number.POSITIVE_INFINITY)).toBe(900);
    expect(clampResumeToDuration(900, 0)).toBe(900);
  });
});
