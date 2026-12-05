"use client";

import { useState } from "react";
import { adminButton } from "@/components/admin/ui";

// The custom date range of both analytics filter bars (#512). The inputs used
// to navigate on every `input` event: typing a year digit by digit sent
// "0002-…" to the server (a crash before the data layers clamped dates) and
// re-ran every block of the dashboard per keystroke. Now the two dates are a
// local draft, committed by the Apply button or Enter — picking a date from
// the native calendar then pressing Apply is one deliberate step.
//
// The parent remounts this with `key={`${from}|${to}`}` when the URL changes,
// so the draft always starts from what the server rendered.

/** The draft can be applied: both dates are complete and something changed. */
export function rangeDraftReady(
  draft: { from: string; to: string },
  applied: { from: string; to: string },
): boolean {
  const complete = /^\d{4}-\d{2}-\d{2}$/.test(draft.from) && /^\d{4}-\d{2}-\d{2}$/.test(draft.to);
  return complete && (draft.from !== applied.from || draft.to !== applied.to);
}

export function DateRangeInputs({
  from,
  to,
  labels,
  onApply,
  pending = false,
  inputClassName,
}: {
  /** The applied range (YYYY-MM-DD), as the URL has it. */
  from: string;
  to: string;
  labels: { from: string; to: string; apply: string };
  onApply: (from: string, to: string) => void;
  pending?: boolean;
  inputClassName: string;
}) {
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const ready = rangeDraftReady({ from: draftFrom, to: draftTo }, { from, to });

  return (
    <form
      className="flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !pending) onApply(draftFrom, draftTo);
      }}
    >
      <input
        type="date"
        value={draftFrom}
        max={draftTo || undefined}
        onChange={(e) => setDraftFrom(e.target.value)}
        className={inputClassName}
        aria-label={labels.from}
      />
      <span aria-hidden className="text-cream/55">
        →
      </span>
      <input
        type="date"
        value={draftTo}
        min={draftFrom || undefined}
        onChange={(e) => setDraftTo(e.target.value)}
        className={inputClassName}
        aria-label={labels.to}
      />
      <button
        type="submit"
        disabled={!ready || pending}
        className={adminButton({ variant: "secondary", size: "sm" })}
      >
        {labels.apply}
      </button>
    </form>
  );
}
