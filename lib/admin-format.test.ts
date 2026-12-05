import { describe, expect, it } from "vitest";

import {
  formatAdminAge,
  formatAdminDate,
  formatAdminDateTime,
  formatAdminNumber,
  formatAdminPercent,
  formatClock,
  parseClock,
} from "./admin-format";

// The admin's one formatter for dates, numbers and durations (#512). What is
// pinned here is the contract the pages rely on — the admin's locale, not the
// server's, decides the grouping and the month name; every timestamp is UTC
// and says so; a missing value stays missing instead of turning into "0".
//
// ICU output differs slightly between Node builds (CI is Linux Node 24, a
// laptop may be a different 24.x): Russian groups digits with U+00A0 in one
// version and U+202F in another, en-GB has said both "Sep" and "Sept". So
// separators are normalised to a plain space before comparing, and month
// names are matched by their stable stem.
const spaces = (text: string) => text.replace(/[  ]/g, " ");

const SEPT_27 = new Date("2026-09-27T10:15:00Z");

describe("formatAdminDateTime", () => {
  it("prints the UTC wall time with a UTC marker, in Russian", () => {
    const text = spaces(formatAdminDateTime(SEPT_27, "ru"));
    expect(text).toMatch(/^27 сент\. 2026/);
    expect(text).toContain("10:15");
    expect(text.endsWith(" UTC")).toBe(true);
  });

  it("prints the UTC wall time with a UTC marker, in English", () => {
    const text = spaces(formatAdminDateTime(SEPT_27, "en"));
    expect(text).toMatch(/^27 Sept? 2026/);
    expect(text).toContain("10:15");
    expect(text.endsWith(" UTC")).toBe(true);
  });

  it("does not follow the machine's zone: 23:30 UTC stays on the same day", () => {
    const late = new Date("2026-09-27T23:30:00Z");
    expect(spaces(formatAdminDateTime(late, "en"))).toMatch(/^27 Sept? 2026.*23:30 UTC$/);
  });
});

describe("formatAdminDate", () => {
  it("is the UTC calendar day without a time", () => {
    expect(spaces(formatAdminDate(SEPT_27, "ru"))).toMatch(/^27 сент\. 2026/);
    expect(spaces(formatAdminDate(SEPT_27, "en"))).toMatch(/^27 Sept? 2026$/);
    expect(formatAdminDate(SEPT_27, "en")).not.toContain("10:15");
  });

  it("an instant just after midnight UTC is still the UTC day", () => {
    const early = new Date("2026-01-01T00:05:00Z");
    expect(spaces(formatAdminDate(early, "en"))).toMatch(/^1 Jan 2026$/);
  });
});

describe("formatAdminNumber", () => {
  it("groups thousands the Russian way in the Russian panel", () => {
    expect(spaces(formatAdminNumber(1234567, "ru"))).toBe("1 234 567");
    expect(spaces(formatAdminNumber(1234.5, "ru"))).toBe("1 234,5");
  });

  it("groups thousands with commas in the English panel", () => {
    expect(formatAdminNumber(1234567, "en")).toBe("1,234,567");
    expect(formatAdminNumber(1234.5, "en")).toBe("1,234.5");
  });

  it("leaves small numbers and zero alone", () => {
    expect(formatAdminNumber(0, "ru")).toBe("0");
    expect(formatAdminNumber(999, "en")).toBe("999");
  });

  it("keeps the sign of a negative number", () => {
    // The minus glyph itself (ASCII or U+2212) is an ICU detail.
    expect(spaces(formatAdminNumber(-1234, "ru"))).toMatch(/^[-−]1 234$/);
    expect(formatAdminNumber(-1234, "en")).toMatch(/^[-−]1,234$/);
  });
});

describe("formatAdminPercent", () => {
  it("turns a share into a percentage with one decimal by default", () => {
    expect(spaces(formatAdminPercent(0.4567, "ru")!)).toBe("45,7 %");
    expect(formatAdminPercent(0.4567, "en")).toBe("45.7%");
  });

  it("honours a narrower precision", () => {
    expect(spaces(formatAdminPercent(0.4567, "ru", 0)!)).toBe("46 %");
    expect(formatAdminPercent(0.4567, "en", 0)).toBe("46%");
  });

  it("prints a real zero as 0%", () => {
    expect(formatAdminPercent(0, "en")).toBe("0%");
  });

  it("has no answer for a share nobody measured — null, never 0%", () => {
    expect(formatAdminPercent(null, "ru")).toBeNull();
    // 0 / 0 and n / 0, as a page would compute them for an empty denominator.
    expect(formatAdminPercent(0 / 0, "en")).toBeNull();
    expect(formatAdminPercent(5 / 0, "en")).toBeNull();
    expect(formatAdminPercent(-5 / 0, "ru")).toBeNull();
  });
});

describe("formatAdminAge", () => {
  const NOW = new Date("2026-09-27T12:00:00Z");
  const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
  const MIN = 60;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  it("under a minute is 'this minute'", () => {
    expect(formatAdminAge(ago(0), NOW, "en")).toBe("this minute");
    expect(formatAdminAge(ago(59), NOW, "en")).toBe("this minute");
    expect(formatAdminAge(ago(59), NOW, "ru")).toBe("в эту минуту");
  });

  it("switches unit exactly at each boundary", () => {
    expect(formatAdminAge(ago(MIN), NOW, "en")).toBe("1 minute ago");
    expect(formatAdminAge(ago(HOUR - 1), NOW, "en")).toBe("59 minutes ago");
    expect(formatAdminAge(ago(HOUR), NOW, "en")).toBe("1 hour ago");
    expect(formatAdminAge(ago(DAY - 1), NOW, "en")).toBe("23 hours ago");
    expect(formatAdminAge(ago(DAY), NOW, "en")).toBe("yesterday");
    expect(formatAdminAge(ago(30 * DAY - 1), NOW, "en")).toBe("29 days ago");
    expect(formatAdminAge(ago(30 * DAY), NOW, "en")).toBe("last month");
    expect(formatAdminAge(ago(365 * DAY - 1), NOW, "en")).toBe("12 months ago");
    expect(formatAdminAge(ago(365 * DAY), NOW, "en")).toBe("last year");
    expect(formatAdminAge(ago(2 * 365 * DAY), NOW, "en")).toBe("2 years ago");
  });

  it("rounds DOWN to the largest whole unit", () => {
    // 1 h 59 min is "1 hour ago", not "2 hours ago".
    expect(formatAdminAge(ago(2 * HOUR - 1), NOW, "en")).toBe("1 hour ago");
    expect(formatAdminAge(ago(3 * DAY + 23 * HOUR), NOW, "en")).toBe("3 days ago");
  });

  it("speaks Russian with the right plural forms", () => {
    expect(formatAdminAge(ago(MIN), NOW, "ru")).toBe("1 минуту назад");
    expect(formatAdminAge(ago(5 * MIN), NOW, "ru")).toBe("5 минут назад");
    expect(formatAdminAge(ago(HOUR), NOW, "ru")).toBe("1 час назад");
    expect(formatAdminAge(ago(23 * HOUR), NOW, "ru")).toBe("23 часа назад");
    expect(formatAdminAge(ago(DAY), NOW, "ru")).toBe("вчера");
    expect(formatAdminAge(ago(3 * DAY), NOW, "ru")).toBe("3 дня назад");
    expect(formatAdminAge(ago(29 * DAY), NOW, "ru")).toBe("29 дней назад");
    expect(formatAdminAge(ago(30 * DAY), NOW, "ru")).toBe("в прошлом месяце");
    expect(formatAdminAge(ago(365 * DAY), NOW, "ru")).toBe("в прошлом году");
  });

  it("a date in the future reads forward, not as an age", () => {
    const ahead = new Date(NOW.getTime() + 3 * DAY * 1000);
    expect(formatAdminAge(ahead, NOW, "en")).toBe("in 3 days");
    expect(formatAdminAge(ahead, NOW, "ru")).toBe("через 3 дня");
  });

  it("is computed from the clock it is handed, not from the machine's", () => {
    const row = new Date("2020-01-01T00:00:00Z");
    expect(formatAdminAge(row, new Date("2020-01-01T03:00:00Z"), "en")).toBe(
      "3 hours ago",
    );
  });
});

describe("formatClock", () => {
  it("prints minutes and zero-padded seconds under an hour", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(75)).toBe("1:15");
    expect(formatClock(3599)).toBe("59:59");
  });

  it("adds hours, with zero-padded minutes, from one hour up", () => {
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(36000 + 59)).toBe("10:00:59");
  });

  it("drops fractions of a second rather than rounding up", () => {
    expect(formatClock(59.9)).toBe("0:59");
  });

  it("has no clock for an unknown, negative or non-finite duration", () => {
    expect(formatClock(null)).toBeNull();
    expect(formatClock(undefined)).toBeNull();
    expect(formatClock(-1)).toBeNull();
    expect(formatClock(Number.NaN)).toBeNull();
    expect(formatClock(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("parseClock", () => {
  it("reads m:ss and h:mm:ss", () => {
    expect(parseClock("1:15")).toBe(75);
    expect(parseClock("0:05")).toBe(5);
    expect(parseClock("59:59")).toBe(3599);
    expect(parseClock("1:02:05")).toBe(3725);
    expect(parseClock("01:02:05")).toBe(3725);
  });

  it("still accepts a bare number of seconds, as the fields did before", () => {
    expect(parseClock("75")).toBe(75);
    expect(parseClock("0")).toBe(0);
  });

  it("ignores surrounding whitespace", () => {
    expect(parseClock("  1:15 ")).toBe(75);
  });

  it("is the inverse of formatClock", () => {
    for (const seconds of [0, 9, 75, 3599, 3600, 3725, 7322]) {
      expect(parseClock(formatClock(seconds)!)).toBe(seconds);
    }
  });

  it("refuses anything it would have to guess at", () => {
    expect(parseClock("")).toBeNull();
    expect(parseClock("   ")).toBeNull();
    expect(parseClock("1:75")).toBeNull(); // 75 seconds is not a clock
    expect(parseClock("1:60:00")).toBeNull(); // nor is 60 minutes past an hour
    expect(parseClock("1:5")).toBeNull(); // seconds are always two digits
    expect(parseClock("-5")).toBeNull();
    expect(parseClock("-0:05")).toBeNull();
    expect(parseClock("1.5")).toBeNull();
    expect(parseClock("abc")).toBeNull();
    expect(parseClock("1:15abc")).toBeNull();
  });
});
