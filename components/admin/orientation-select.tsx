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

type Orientation = "horizontal" | "vertical";

// Per-show video shape. "horizontal" keeps the standard landscape player;
// "vertical" switches the watch page to the portrait/TikTok-style player on
// mobile-width viewports. Mirrors StatusSelect's hidden-input pattern so the
// uncontrolled <form> still submits the value via FormData.
const ORIENTATION_ORDER: Orientation[] = ["horizontal", "vertical"];

export function OrientationSelect({
  id,
  name,
  defaultValue,
  onValueChange,
}: {
  /** Goes on the trigger, so a <Field htmlFor> label names the control. */
  id?: string;
  name: string;
  defaultValue: Orientation;
  /** Lets the host form mark itself dirty (a select emits no `input`). */
  onValueChange?: (value: Orientation) => void;
}) {
  const t = useAdminT();
  const [value, setValue] = useState<Orientation>(defaultValue);
  // See StatusSelect: without `items` the closed trigger prints the raw
  // enum value (`horizontal`) instead of its label.
  const items = Object.fromEntries(
    ORIENTATION_ORDER.map((o) => [o, t.orientationSelect[o]]),
  ) as Record<Orientation, string>;
  return (
    <>
      <input type="hidden" name={name} value={value} />
      <Select
        items={items}
        value={value}
        onValueChange={(v) => {
          setValue(v as Orientation);
          onValueChange?.(v as Orientation);
        }}
      >
        <SelectTrigger id={id} className="w-56">
          <SelectValue />
        </SelectTrigger>
        {/* The popup is portaled out of the admin shell: it needs the
            panel's lang (else Russian is voiced as English) and dark scheme
            again. */}
        <SelectContent lang={t.language.lang} className="scheme-dark">
          {ORIENTATION_ORDER.map((o) => (
            <SelectItem key={o} value={o}>
              {items[o]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
