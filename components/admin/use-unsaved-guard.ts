"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Asks before the admin leaves a form with unsaved edits (#512). The show
// form tracked "dirty" but only its save bar read it: a click on a season
// link, the breadcrumb, any nav item, a reload or a closed tab threw the
// typed title or the status change away without a word.
//
// Two exits are covered, with no provider and no wrapper around <Link>:
//
// - Leaving the DOCUMENT (reload, close, a typed URL): `beforeunload`. The
//   browser shows its own generic box — a page cannot word that one.
// - Leaving through a LINK: one capture-phase `click` listener on the
//   document. It runs before React's root listener, so a held click is
//   already `defaultPrevented` when next/link's own handler looks at it —
//   and next/link does nothing with a prevented click. Every anchor on the
//   page is covered, the ones added later included. The click is HELD, not
//   answered on the spot: the hook reports where it was going, the form
//   shows the admin panel's own dialog (components/admin/unsaved-guard.tsx
//   — the browser's window.confirm() put an untranslated "OK / Cancel"
//   under a Russian question), and `leave()` then goes there.
//
// Not covered: the browser's Back / Forward buttons (the App Router gives a
// page no way to refuse a popstate), and navigations a script starts
// (router.push). Neither is how an admin leaves this form by accident.

/** Is this click a plain same-tab navigation to ANOTHER page? Modified
 *  clicks open a new tab (nothing is lost); `target` and `download` do not
 *  navigate this tab; a link that only changes the #fragment stays on the
 *  page (the show page's own section nav). */
export function leavesThePage(
  event: Pick<
    MouseEvent,
    "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented"
  >,
  anchor: Pick<HTMLAnchorElement, "href" | "target" | "hasAttribute">,
  current: string,
): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  if (anchor.hasAttribute("download")) return false;
  if (anchor.target && anchor.target !== "_self") return false;
  let next: URL;
  let here: URL;
  try {
    next = new URL(anchor.href);
    here = new URL(current);
  } catch {
    return false;
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") return false;
  return (
    next.origin !== here.origin ||
    next.pathname !== here.pathname ||
    next.search !== here.search
  );
}

export type UnsavedGuard = {
  /** Where the held click was going; null while nothing is being asked. */
  leaving: string | null;
  /** The admin chose to stay: forget the held click. */
  stay: () => void;
  /** The admin chose to leave: go where the click was going. */
  leave: () => void;
};

/** A confirmed leave is a DOCUMENT load, never a client-side transition:
 *  some admin links are plain <a>s on purpose (the header's "to the site" —
 *  the public layout must re-render with its own switches), and a held
 *  click no longer says which kind it was. */
export function loadDocument(
  href: string,
  location: Pick<Location, "assign"> = window.location,
): void {
  location.assign(href);
}

export function useUnsavedGuard(
  active: boolean,
  navigate: (href: string) => void = (href) => loadDocument(href),
): UnsavedGuard {
  const [leaving, setLeaving] = useState<string | null>(null);
  // Set once the admin has agreed to leave. The document then unloads, and
  // without this the browser would ask the same question a second time.
  const agreedRef = useRef(false);

  useEffect(() => {
    if (!active) return;

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (agreedRef.current) return;
      event.preventDefault();
      // Chrome shows its box only when returnValue is set as well.
      event.returnValue = "";
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (!leavesThePage(event, anchor, window.location.href)) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving(anchor.href);
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [active]);

  const stay = useCallback(() => setLeaving(null), []);
  const leave = useCallback(() => {
    if (leaving === null) return;
    agreedRef.current = true;
    setLeaving(null);
    navigate(leaving);
  }, [leaving, navigate]);

  // Saved (or the upload finished) while the question was open: there is
  // nothing left to ask about.
  return { leaving: active ? leaving : null, stay, leave };
}
