// In-page section links for a long admin page (#512): the show page stacks
// six panels, and the one the owner opens the page FOR — seasons and
// episodes — used to sit below the whole metadata form.
//
// Plain anchors, no state and no script, so a server page renders it as is.
// The targets are the panels' `id`s; Panel carries `scroll-mt-28`, which
// keeps a jumped-to heading clear of the admin header and of this strip.
//
// Sticky only from `md` up: below that the admin header wraps onto two rows
// of unknown height, and a strip pinned under it would hide beneath.
// `top-16` (64px) clears the one-row header — py-3 around its tallest
// control, the 38px language switch, plus the 1px border: 63px. Header (63)
// + this strip (45) stay under Panel's scroll-mt-28 (112px).

export type SectionLink = { id: string; label: string };

export function SectionNav({
  label,
  sections,
}: {
  /** Accessible name of the landmark ("Sections of the show page"). */
  label: string;
  sections: SectionLink[];
}) {
  return (
    <nav
      aria-label={label}
      className="-mx-1 overflow-x-auto border-b border-white/[0.08] bg-background/90 px-1 backdrop-blur-xl md:sticky md:top-16 md:z-20"
    >
      <ul className="flex items-center gap-1 py-1.5">
        {sections.map((section) => (
          <li key={section.id} className="shrink-0">
            <a
              href={`#${section.id}`}
              className="inline-flex h-8 items-center rounded-lg px-3 text-sm font-semibold text-cream/70 transition-colors hover:bg-white/[0.06] hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
            >
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
