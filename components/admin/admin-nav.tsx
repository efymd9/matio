"use client";

import { Fragment } from "react";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useAdminT } from "@/lib/i18n/admin-client";
import type { AdminDict } from "@/lib/i18n/admin-dictionaries";
import { cn } from "@/lib/utils";

// The admin's section strip (#512). A client component because the admin
// layout is NOT re-rendered when the admin moves between its children — a
// pathname read on the server would name the section the tab was opened on
// for the rest of the visit. useSelectedLayoutSegment() is the segment one
// level under app/admin, kept current by the router.

export type AdminSection =
  | "shows"
  | "actors"
  | "analytics"
  | "links"
  | "ideas"
  | "careers";

type Item = {
  id: AdminSection;
  href: string;
  label: (t: AdminDict) => string;
};

// Grouped by what the owner is doing — the catalog, the audience, the inbox —
// with a hairline between groups, so six links read as three short lists.
const GROUPS: Item[][] = [
  [
    { id: "shows", href: "/admin", label: (t) => t.nav.shows },
    { id: "actors", href: "/admin/actors", label: (t) => t.nav.actors },
  ],
  [
    { id: "analytics", href: "/admin/analytics", label: (t) => t.nav.analytics },
    { id: "links", href: "/admin/links", label: (t) => t.nav.trackedLinks },
  ],
  [
    { id: "ideas", href: "/admin/ideas", label: (t) => t.nav.ideas },
    { id: "careers", href: "/admin/careers", label: (t) => t.nav.careers },
  ],
];

const SECTION_IDS = new Set<string>(GROUPS.flat().map((item) => item.id));

/** Which section a layout segment belongs to. `/admin` itself has no
 *  segment and IS the shows list; `/admin/shows/…` is the same section. An
 *  unknown segment (the not-found page) lights nothing. */
export function sectionForSegment(segment: string | null): AdminSection | null {
  if (segment === null) return "shows";
  return SECTION_IDS.has(segment) ? (segment as AdminSection) : null;
}

export function AdminNav() {
  return <AdminNavView active={sectionForSegment(useSelectedLayoutSegment())} />;
}

/** Presentational half — the Lab and the tests render this with an explicit
 *  `active` instead of mocking the router. */
export function AdminNavView({ active }: { active: AdminSection | null }) {
  const t = useAdminT();
  return (
    <nav
      aria-label={t.nav.sectionsAria}
      className="scrollbar-hidden -mx-2 flex min-w-0 items-center gap-1 overflow-x-auto px-2"
    >
      {GROUPS.map((group, i) => (
        <Fragment key={group[0].id}>
          {i > 0 ? (
            <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-white/12" />
          ) : null}
          {group.map((item) => {
            const current = item.id === active;
            return (
              <Link
                key={item.id}
                href={item.href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  "shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70",
                  current
                    ? "bg-gold/15 text-gold"
                    : "text-cream/70 hover:bg-white/[0.06] hover:text-cream",
                )}
              >
                {item.label(t)}
              </Link>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}
