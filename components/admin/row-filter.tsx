"use client";

import { createContext, useContext, useId, useMemo, useState } from "react";
import { Icon } from "@/components/site/icon";
import { Input } from "@/components/ui/input";
import { useAdminT } from "@/lib/i18n/admin-client";

// In-page search for the admin lists (ideas, applications, actors — #512).
//
// It filters the rows ALREADY ON THE PAGE and never leaves the browser: no
// query string, no fetch, no state anywhere but this component. That is the
// point — the lists hold people's names and addresses, and a `?q=` or
// `?email=` would land in the request logs (docs/registry.md, the ideas and
// careers rows). The input has no `name`, so it is never part of a form
// submission, and autocomplete is off so the browser does not keep a
// history of the names typed into it.
//
// React-driven, not DOM-driven: the server page renders each row inside a
// <FilterItem>, which reads the current matches from context and sets
// `hidden` itself. Hiding rows from an effect would be undone the moment a
// delete revalidates the list and React reconciles fresh rows.
//
// Every prop is plain data on purpose: the list pages are SERVER components,
// and a server component cannot hand a function to a client one (Next
// refuses the render). So the "3 of 38" counter — the one piece of copy that
// is a function — comes from the admin dictionary here, not from a prop.

/** Lowercase, accents and "ё" folded, whitespace collapsed. */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim();
}

/** Every word of the query appears somewhere in the text. An empty query
 *  matches everything. */
export function matchesQuery(text: string, query: string): boolean {
  const words = fold(query).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(text);
  return words.every((word) => haystack.includes(word));
}

export type FilterableRow = { id: string; text: string };

// null = no query: every row is shown.
const MatchesContext = createContext<ReadonlySet<string> | null>(null);

export function RowFilter({
  items,
  label,
  placeholder,
  emptyLabel,
  children,
}: {
  /** One entry per row: its id and the text the search looks through. */
  items: FilterableRow[];
  label: string;
  placeholder: string;
  /** Shown instead of the rows when nothing matches. */
  emptyLabel: string;
  children: React.ReactNode;
}) {
  const t = useAdminT();
  const inputId = useId();
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    if (fold(query) === "") return null;
    return new Set(items.filter((i) => matchesQuery(i.text, query)).map((i) => i.id));
  }, [items, query]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        <div className="relative w-full sm:max-w-sm">
          <Icon
            name="search"
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cream/55"
          />
          <Input
            id={inputId}
            type="search"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            className="h-10 bg-white/[0.04] pl-9 text-sm text-cream placeholder:text-cream/55 focus-visible:border-gold/70 focus-visible:ring-gold/40"
          />
        </div>
        {/* Mounted while empty so the next count is announced. */}
        <p role="status" aria-live="polite" className="text-xs text-cream/65">
          {matches ? t.rowFilter.count(matches.size, items.length) : null}
        </p>
      </div>
      {/* The list's own frame goes too when no row is left in it. */}
      <div hidden={matches !== null && matches.size === 0}>
        <MatchesContext.Provider value={matches}>{children}</MatchesContext.Provider>
      </div>
      {matches && matches.size === 0 ? (
        <p className="rounded-xl border border-dashed border-white/12 px-6 py-8 text-center text-sm text-cream/65">
          {emptyLabel}
        </p>
      ) : null}
    </div>
  );
}

/** One row of a filtered list; hidden while the search excludes it. */
export function FilterItem({
  id,
  as: Tag = "li",
  className,
  children,
}: {
  id: string;
  as?: "li" | "div" | "tr";
  className?: string;
  children: React.ReactNode;
}) {
  const matches = useContext(MatchesContext);
  const hidden = matches !== null && !matches.has(id);
  return (
    <Tag hidden={hidden} className={className}>
      {children}
    </Tag>
  );
}
