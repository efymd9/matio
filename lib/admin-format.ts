import type { AdminLocale } from "@/lib/i18n/admin-dictionaries";

// One formatter for every date, number and duration the admin panel prints
// (#512). Universal and PURE — server pages and client components both call
// it with the admin locale they already hold. Before this the panel had four
// pasted copies of an ISO-slice ("2026-09-27 10:15 UTC"), raw
// `toISOString().slice(0, 10)` dates, and ~60 bare `toLocaleString()` calls
// that formatted by the SERVER's locale, so the Russian panel printed
// English digit grouping.
//
// Everything is UTC and says so. The admin has no viewer timezone to honour,
// the GDPR runbooks quote `created_at` in UTC, and a time that silently
// meant "the server's zone" (Frankfurt) or "the browser's zone" would make
// the same row read differently in a log, a runbook and the panel.

const INTL_LOCALE: Record<AdminLocale, string> = { ru: "ru-RU", en: "en-GB" };

/** "27 сент. 2026 г., 10:15 UTC" / "27 Sept 2026, 10:15 UTC". */
export function formatAdminDateTime(date: Date, locale: AdminLocale): string {
  const text = new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
  return `${text} UTC`;
}

/** "27 сент. 2026 г." / "27 Sept 2026" — the UTC calendar day. */
export function formatAdminDate(date: Date, locale: AdminLocale): string {
  return new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}

/** "1 234 567" / "1,234,567". */
export function formatAdminNumber(value: number, locale: AdminLocale): string {
  return new Intl.NumberFormat(INTL_LOCALE[locale]).format(value);
}

/** A share as a percentage: 0.4567 → "45,7 %" / "45.7%". `null` for a
 *  share that does not exist (nothing in the denominator) — the caller
 *  prints a dash; "0%" there would claim a measurement nobody made. */
export function formatAdminPercent(
  share: number | null,
  locale: AdminLocale,
  fractionDigits = 1,
): string | null {
  if (share === null || !Number.isFinite(share)) return null;
  return new Intl.NumberFormat(INTL_LOCALE[locale], {
    style: "percent",
    maximumFractionDigits: fractionDigits,
  }).format(share);
}

const AGE_STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "3 дня назад" / "3 days ago" — how old a row is, to the largest whole
 *  unit. `now` is a parameter so a server component passes one clock for
 *  the whole list (and a test passes a fixed one). */
export function formatAdminAge(date: Date, now: Date, locale: AdminLocale): string {
  const rtf = new Intl.RelativeTimeFormat(INTL_LOCALE[locale], { numeric: "auto" });
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
  for (const [unit, size] of AGE_STEPS) {
    if (Math.abs(seconds) >= size) {
      return rtf.format(Math.trunc(seconds / size), unit);
    }
  }
  return rtf.format(0, "minute");
}

/** A video length as a clock: 75 → "1:15", 3725 → "1:02:05". `null` (no
 *  duration known yet) stays `null` — the caller decides what to print. */
export function formatClock(totalSeconds: number | null | undefined): string | null {
  if (totalSeconds === null || totalSeconds === undefined) return null;
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return null;
  const whole = Math.floor(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${ss}`;
  return `${minutes}:${ss}`;
}

/** The inverse of formatClock for the admin's time inputs: "1:15" → 75,
 *  "1:02:05" → 3725, and a bare "75" → 75 (what the fields accepted before).
 *  Anything else — "1:75", "abc", a negative — is `null`, never a guess. */
export function parseClock(input: string): number | null {
  const text = input.trim();
  if (text === "") return null;
  if (/^\d+$/.test(text)) return Number(text);
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) return null;
  const hours = match[1] === undefined ? 0 : Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (seconds > 59) return null;
  if (match[1] !== undefined && minutes > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}
