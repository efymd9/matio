"use client";

import { useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAdminT } from "@/lib/i18n/admin-client";

type Status = "draft" | "published";

const STATUS_ORDER: Status[] = ["draft", "published"];

export function StatusSelect({
  id,
  name,
  defaultValue,
  onValueChange,
}: {
  /** Goes on the trigger, so a <Field htmlFor> label names the control. */
  id?: string;
  name: string;
  defaultValue: Status;
  /** Lets the host form mark itself dirty — a select emits no `input`
   *  event of its own, so the form's onChange never hears a pick. */
  onValueChange?: (value: Status) => void;
}) {
  const t = useAdminT();
  const [value, setValue] = useState<Status>(defaultValue);
  // `items` is what makes the closed trigger show «Опубликован» instead of
  // the raw `published`: Base UI's <Select.Value> cannot read the label off
  // the <Select.Item> children (the popup is not mounted until it opens)
  // and falls back to the VALUE when Root has no items (#512). The options
  // below render from the same map, so the two cannot drift.
  const items = Object.fromEntries(
    STATUS_ORDER.map((s) => [s, t.statusSelect[s]]),
  ) as Record<Status, string>;
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <Select
        items={items}
        value={value}
        onValueChange={(v) => {
          setValue(v as Status);
          onValueChange?.(v as Status);
        }}
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        {/* The popup is portaled out of the admin shell: it needs the
            panel's lang (else Russian is voiced as English) and dark scheme
            again. */}
        <SelectContent lang={t.language.lang} className="scheme-dark">
          {STATUS_ORDER.map((s) => (
            <SelectItem key={s} value={s}>
              {items[s]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
