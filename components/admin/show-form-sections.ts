/** Anchor ids of the show form's panels — shared by the client form and the
 *  server page's section nav. Deliberately NOT in show-form.tsx: that module
 *  is "use client", and on the server every export of a client module is a
 *  client reference (a function), so `SHOW_FORM_SECTIONS.details` read in a
 *  Server Component would be `undefined` — the nav's links become
 *  `#undefined`. A module with no directive is the same object on both sides. */
export const SHOW_FORM_SECTIONS = {
  details: "details",
  artwork: "artwork",
  visibility: "visibility",
} as const;
