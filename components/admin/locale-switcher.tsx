"use client";

import {
  useAdminLocale,
  useAdminSetLocale,
  useAdminT,
} from "@/lib/i18n/admin-client";
import {
  ADMIN_SUPPORTED_LOCALES,
  type AdminLocale,
} from "@/lib/i18n/admin-dictionaries";
import { cn } from "@/lib/utils";

// Compact RU | EN segmented toggle for the admin nav — the only language
// switch left in the web app since #445 (the public site is English-only).
// Flips are optimistic — the
// AdminLocaleProvider updates context + the client-visible cookie
// synchronously; the server action + router.refresh reconciles in the
// background.
export function AdminLocaleSwitcher() {
  const locale = useAdminLocale();
  const { setLocale, isPending } = useAdminSetLocale();
  const t = useAdminT();

  return (
    <div
      role="group"
      aria-label={t.language.switchAria}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full border border-white/10 bg-white/[0.04] p-0.5",
        isPending && "opacity-70",
      )}
    >
      {ADMIN_SUPPORTED_LOCALES.map((opt: AdminLocale) => (
        <button
          key={opt}
          type="button"
          onClick={() => setLocale(opt)}
          aria-pressed={locale === opt}
          title={t.language[opt]}
          // h-8: a 32px target (it was ~19px — a mis-tap on a phone flips
          // the whole panel's language).
          className={cn(
            "inline-flex h-8 min-w-9 items-center justify-center rounded-full px-2.5 text-[11px] font-bold uppercase tracking-[0.06em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70",
            locale === opt
              ? "bg-white/15 text-cream"
              : "text-cream/65 hover:text-cream",
          )}
        >
          {opt}
        </button>
      ))}
    </div>
  );
}
