"use client";

import { useEffect, useRef } from "react";
import { Field } from "@/components/admin/ui";
import { Input } from "@/components/ui/input";
import { parseIntroMarkers } from "@/lib/admin-episodes";
import { formatClock } from "@/lib/admin-format";
import { useAdminT } from "@/lib/i18n/admin-client";

// The skip-intro pair of the episode form. Editors read timecodes off a
// player as m:ss, so each field takes "1:30" as well as "90" (#512); what
// the pair may hold is ONE rule, lib/admin-episodes.ts:parseIntroMarkers,
// run here on every keystroke and again by updateEpisode on the server.
//
// The rule can't be expressed with native min/max attributes, and the
// server's typed error names the whole pair, not the field. So this client
// leaf blocks the submit in the browser via setCustomValidity with a real,
// localized message on the field that is wrong: a lone value (it used to be
// saved as "no markers", silently), an end that is not after the start, an
// end at or past the end of the video. The rest of the episode edit form
// stays a server component.
export function IntroRangeFields({
  defaultStart,
  defaultEnd,
  durationSeconds,
}: {
  defaultStart: number | null;
  defaultEnd: number | null;
  /** The video's length; null until Mux reports the asset ready. */
  durationSeconds: number | null;
}) {
  const t = useAdminT();
  const startRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLInputElement>(null);
  const durationClock = formatClock(durationSeconds);

  // Both inputs re-validate on either change, and BOTH are cleared first:
  // the message moves between the fields as the admin types.
  const validate = () => {
    const start = startRef.current;
    const end = endRef.current;
    if (!start || !end) return;
    start.setCustomValidity("");
    end.setCustomValidity("");
    const result = parseIntroMarkers(start.value, end.value, durationSeconds);
    if (result.ok) return;
    const message =
      result.problem === "incomplete"
        ? t.episode.introIncomplete
        : result.problem === "not_a_time"
          ? t.episode.introNotATime
          : result.problem === "past_duration"
            ? t.episode.introPastDuration(durationClock ?? "")
            : t.episode.introRangeError;
    (result.field === "start" ? start : end).setCustomValidity(message);
  };

  // Not only on typing: markers saved earlier can be wrong NOW — a shorter
  // video uploaded since, or an end saved before the length was known. The
  // server would refuse the whole form with one general sentence; checked
  // on arrival (and again when the length changes), the browser points at
  // the field and says why. No state is set here, only the inputs' validity.
  useEffect(() => {
    validate();
  });

  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field
          label={t.episode.fieldStart}
          htmlFor="introStartSeconds"
          hint={t.episode.secondsHint}
        >
          <Input
            ref={startRef}
            id="introStartSeconds"
            name="introStartSeconds"
            // Text, not number: a number input refuses "1:30" outright. No
            // numeric inputMode either — a phone's digit pad has no colon.
            type="text"
            autoComplete="off"
            placeholder={t.episode.skipIntroPlaceholderStart}
            defaultValue={formatClock(defaultStart) ?? ""}
            onInput={validate}
          />
        </Field>
        <Field
          label={t.episode.fieldEnd}
          htmlFor="introEndSeconds"
          hint={t.episode.secondsHint}
        >
          <Input
            ref={endRef}
            id="introEndSeconds"
            name="introEndSeconds"
            type="text"
            autoComplete="off"
            placeholder={t.episode.skipIntroPlaceholderEnd}
            defaultValue={formatClock(defaultEnd) ?? ""}
            onInput={validate}
          />
        </Field>
      </div>
      {durationClock ? (
        <p className="mt-2 text-xs text-cream/60">
          {t.episode.introDurationNote(durationClock)}
        </p>
      ) : null}
    </>
  );
}
