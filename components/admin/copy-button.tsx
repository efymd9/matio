"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/site/icon";
import { adminButton } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";
import { cn } from "@/lib/utils";

// Clipboard copy with a transient "copied" confirmation. Falls back to a
// hidden-textarea execCommand copy where the async Clipboard API is
// unavailable (non-secure contexts, older WebKit).
//
// Two rules (#512):
// - It never claims a copy that did not happen. execCommand answers false
//   when it fails; that used to be ignored, and the admin pasted whatever
//   was on the clipboard before into a social post. A failure says so and
//   shows the link in a selected field to copy by hand.
// - A screen reader hears the result. The button's name is fixed ("Copy
//   link …"), so the change of its visible word was never announced; a
//   polite live region now says "Copied".

type CopyState = "idle" | "copied" | "failed";

/** The pre-Clipboard-API route. True only when the browser says it copied. */
function legacyCopy(value: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  try {
    ta.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

export function CopyButton({ value, name }: { value: string; name: string }) {
  const t = useAdminT();
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualRef = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // A failed copy hands the link over focused and selected: one keystroke
  // (⌘C / Ctrl+C) copies it.
  useEffect(() => {
    if (state !== "failed") return;
    manualRef.current?.focus();
    manualRef.current?.select();
  }, [state]);

  const copy = async () => {
    let ok: boolean;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      ok = legacyCopy(value);
    }
    if (timer.current) clearTimeout(timer.current);
    setState(ok ? "copied" : "failed");
    // "Copied" fades; a failure stays until the next try — the admin still
    // has to copy the link from the field.
    if (ok) timer.current = setTimeout(() => setState("idle"), 1600);
  };

  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      <button
        type="button"
        onClick={copy}
        aria-label={t.links.copyAria(name)}
        className={cn(
          adminButton({ variant: "secondary", size: "sm" }),
          state === "copied" && "border-gold/40 text-gold hover:text-gold",
        )}
      >
        {state === "copied" ? (
          <>
            <Icon name="check" size={13} />
            {t.links.copied}
          </>
        ) : (
          t.links.copy
        )}
      </button>
      {/* Always mounted, so the next "Copied" is announced. */}
      <span role="status" aria-live="polite" className="sr-only">
        {state === "copied" ? t.links.copied : ""}
      </span>
      {state === "failed" ? (
        <span className="flex w-full min-w-[14rem] flex-col items-end gap-1.5">
          <span role="alert" className="text-right text-xs text-admin-red">
            {t.links.copyFailed}
          </span>
          <input
            ref={manualRef}
            readOnly
            value={value}
            aria-label={t.links.copyManualLabel(name)}
            onFocus={(e) => e.currentTarget.select()}
            className="h-8 w-full rounded-lg border border-white/15 bg-white/[0.04] px-2 font-mono text-xs text-cream outline-none focus-visible:border-gold/70 focus-visible:ring-2 focus-visible:ring-gold/40"
          />
        </span>
      ) : null}
    </span>
  );
}
