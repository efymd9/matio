"use client";

import { useState, useTransition } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EpisodeAccess } from "@/db/schema";
import { updateEpisodeAccess } from "@/app/admin/actions";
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
// value fires the server action immediately (no Save button). Optimistic
// local state + disabled-while-pending keeps double-fires out; the row's
// server value wins on the revalidated render.
export function EpisodeAccessSelect({
  episodeId,
  seasonId,
  showId,
  value,
}: {
  episodeId: string;
  seasonId: string;
  showId: string;
  value: EpisodeAccess;
}) {
  const [current, setCurrent] = useState<EpisodeAccess>(value);
  const [pending, startTransition] = useTransition();
  const t = useAdminT();
  const items = accessItems(t);
  return (
    <Select
      items={items}
      value={current}
      onValueChange={(v) => {
        const access = v as EpisodeAccess;
        setCurrent(access);
        startTransition(async () => {
          await updateEpisodeAccess(episodeId, seasonId, showId, access);
        });
      }}
      disabled={pending}
    >
      <SelectTrigger
        className="h-8 w-40 text-xs"
        aria-label={t.accessSelect.whoCanWatch}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ACCESS_ORDER.map((a) => (
          <SelectItem key={a} value={a}>
            {items[a]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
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
  const t = useAdminT();
  const items = accessItems(t);
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <Select
        items={items}
        value={value}
        onValueChange={(v) => setValue(v as EpisodeAccess)}
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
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
