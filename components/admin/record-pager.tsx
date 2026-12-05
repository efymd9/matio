import Link from "next/link";
import { Icon } from "@/components/site/icon";
import { adminButton } from "@/components/admin/ui";
import { cn } from "@/lib/utils";

// "← Newer · Older →" on an inbox detail page (ideas, applications — #512),
// so triage is open → read → next instead of list → open → back → open.
// The list is newest first, so "newer" is the row above (rel=prev) and
// "older" the row below (rel=next). The hrefs carry ids only — the page
// builds them; nothing a person typed goes into a URL.
//
// Universal (no hooks, no dictionary): server pages pass the labels.
export function RecordPager({
  label,
  newerHref,
  olderHref,
  newerLabel,
  olderLabel,
}: {
  /** Accessible name of the nav landmark. */
  label: string;
  newerHref: string | null;
  olderHref: string | null;
  newerLabel: string;
  olderLabel: string;
}) {
  const button = adminButton({ variant: "secondary", size: "sm" });
  // At either end the missing side keeps its place (no layout jump) but is
  // not a control: hidden from assistive tech, dimmed for the eye.
  const placeholder = cn(button, "pointer-events-none opacity-35");
  return (
    <nav aria-label={label} className="flex items-center gap-2">
      {newerHref ? (
        <Link href={newerHref} rel="prev" className={button}>
          <Icon name="back" size={14} />
          {newerLabel}
        </Link>
      ) : (
        <span aria-hidden className={placeholder}>
          <Icon name="back" size={14} />
          {newerLabel}
        </span>
      )}
      {olderHref ? (
        <Link href={olderHref} rel="next" className={button}>
          {olderLabel}
          <Icon name="chevron-right" size={14} />
        </Link>
      ) : (
        <span aria-hidden className={placeholder}>
          {olderLabel}
          <Icon name="chevron-right" size={14} />
        </span>
      )}
    </nav>
  );
}
