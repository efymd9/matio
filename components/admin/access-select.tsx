"use client";

import { useRef, useState, useTransition } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EpisodeAccess } from "@/db/schema";
import type { EpisodeAccessResult } from "@/app/admin/actions";
import { useAdminT } from "@/lib/i18n/admin-client";
import type { AdminDict } from "@/lib/i18n/admin-dictionaries";

// Who can watch an episode. Labels mirror the viewer-facing tiers (Free =
// anonymous trial viewers, Members = any signed-in account, Subscribers =
// active subscription only) and resolve from the admin dictionary at render
// — only the enum keys live at module scope.
const ACCESS_ORDER: EpisodeAccess[] = ["free", "member", "subscriber"];

// value → label for Base UI's Select.Root `items`. Without it the closed
// trigger prints the raw enum (`subscriber`) instead of «По подписке»: the
// popup's <Select.Item> children are not mounted until it opens, so
// <Select.Value> has nothing else to read a label from (#512). The options
// render from this same map so the trigger and the list cannot disagree.
function accessItems(t: AdminDict): Record<EpisodeAccess, string> {
  return {
    free: t.accessSelect.free,
    member: t.accessSelect.member,
    subscriber: t.accessSelect.subscriber,
  };
}

// Instant-apply variant for the season page's episode rows: changing the
// value fires the server action immediately (no Save button). This is the
// paywall setting, so the row says what happened (#512): «Сохранено» after a
// write that took, and on a failure — a typed `ok: false`, or a thrown
// action, which production would otherwise turn into the masked error page —
// the select goes BACK to the tier that is really stored and says it was
// not saved. A pick while a write is in flight is ignored, so two picks
// cannot race — the trigger is NOT disabled for it: a native button that
// turns disabled under focus drops focus to <body>, and a keyboard admin
// would start the next Tab from the top of the page on every row.
export function EpisodeAccessSelect({
  value,
  onChange,
  label,
}: {
  value: EpisodeAccess;
  /** The server action, bound to its episode by the page. */
  onChange: (access: EpisodeAccess) => Promise<EpisodeAccessResult>;
  /** Accessible name — the rows all look alike, so it names the episode. */
  label: string;
}) {
  const [current, setCurrent] = useState<EpisodeAccess>(value);
  // The server's value wins whenever it changes under us (the revalidated
  // render after a save, another tab): adjusted during render, not in an
  // effect — useState alone ignores a new `value` prop.
  const [serverValue, setServerValue] = useState<EpisodeAccess>(value);
  if (serverValue !== value) {
    setServerValue(value);
    setCurrent(value);
  }
  const [outcome, setOutcome] = useState<"idle" | "saved" | "failed">("idle");
  const [pending, startTransition] = useTransition();
  // Set synchronously on a pick, so a second pick in the same tick — before
  // `pending` has re-rendered — is ignored too.
  const writing = useRef(false);
  const t = useAdminT();
  const items = accessItems(t);
  return (
    <div className="flex flex-col items-end gap-1">
      <Select
        items={items}
        value={current}
        onValueChange={(v) => {
          if (writing.current) return;
          writing.current = true;
          const next = v as EpisodeAccess;
          const previous = current;
          setCurrent(next);
          setOutcome("idle");
          startTransition(async () => {
            let saved = false;
            try {
              saved = (await onChange(next)).ok;
            } catch {
              saved = false;
            }
            writing.current = false;
            if (saved) {
              setOutcome("saved");
            } else {
              setCurrent(previous);
              setOutcome("failed");
            }
          });
        }}
      >
        <SelectTrigger
          className="h-9 w-40 text-xs"
          aria-label={label}
          aria-busy={pending}
        >
          <SelectValue />
        </SelectTrigger>
        {/* The popup is portaled out of the admin shell: it needs the
            panel's lang (else Russian is voiced as English) and dark scheme
            again. */}
        <SelectContent lang={t.language.lang} className="scheme-dark">
          {ACCESS_ORDER.map((a) => (
            <SelectItem key={a} value={a}>
              {items[a]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {outcome === "saved" && !pending ? (
        <p role="status" className="text-xs font-medium text-admin-green">
          {t.accessSelect.saved}
        </p>
      ) : null}
      {outcome === "failed" && !pending ? (
        <p role="alert" className="max-w-40 text-right text-xs text-admin-red">
          {t.accessSelect.notSaved}
        </p>
      ) : null}
    </div>
  );
}

// Form-embedded variant for the episode edit page — submits with the form
// via a hidden input (same pattern as StatusSelect).
export function AccessFormSelect({
  id,
  name,
  defaultValue,
}: {
  /** Goes on the trigger, so a <Field htmlFor> label names the control. */
  id?: string;
  name: string;
  defaultValue: EpisodeAccess;
}) {
  const [value, setValue] = useState<EpisodeAccess>(defaultValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const t = useAdminT();
  const items = accessItems(t);
  return (
    <>
      <input ref={inputRef} type="hidden" name={name} value={value} />
      <Select
        items={items}
        value={value}
        onValueChange={(v) => {
          setValue(v as EpisodeAccess);
          // A Base UI select emits no `input` event of its own, so the host
          // form never hears a pick — and its "Saved" line would go on
          // standing over a tier that has been changed since. Say it for
          // the select: one bubbling `input` from the field that carries
          // the value.
          inputRef.current?.dispatchEvent(new Event("input", { bubbles: true }));
        }}
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        {/* The popup is portaled out of the admin shell: it needs the
            panel's lang (else Russian is voiced as English) and dark scheme
            again. */}
        <SelectContent lang={t.language.lang} className="scheme-dark">
          {ACCESS_ORDER.map((a) => (
            <SelectItem key={a} value={a}>
              {items[a]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
