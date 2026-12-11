// The video greetings of the Premium and Superfan plans (#555) — the facts
// /terms §5 promises and /privacy + /support repeat, in ONE place so the
// owner's numbers change everywhere at once. Universal and pure.
//
// Owner decision 2026-12-11: greetings are part of the plans from the Terms
// edition that names them and are delivered BY HAND — the owner records the
// video and emails it to the member's account address; requests arrive by
// email at REQUEST_EMAIL. No code sends, stores or tracks a greeting
// (docs/registry.md). The chooser lists them only with
// TIER_GREETINGS_ENABLED=1 (lib/tier-offer.ts); the Terms promise them
// regardless, because the plans include them whether or not the chooser says so.
//
// Adrian & Victoria are fictional characters of Matio's shows (AI-assisted
// virtual actors): every surface says "characters", never a real person —
// and wherever a greeting is SOLD or described (the chooser, /support) it also
// says what they are, from `charactersAre` below, not only the Terms.

export const GREETINGS = {
  /** The characters who appear in a greeting — the chooser's spelling. */
  characters: "Adrian & Victoria",
  /** What the characters are — said next to every greeting a page offers. */
  charactersAre: "fictional, AI-assisted characters from our shows",
  /** Where a member sends a request — from their account address. */
  requestEmail: "maksym@matio.tv",
  /** A request is normally fulfilled within this many days. */
  fulfilWithinDays: 30,
  /** A request email is deleted within this many months of arriving. */
  requestRetentionMonths: 12,
} as const;

/** The chooser's line under the plans when it lists greetings (#555). */
export const GREETINGS_DISCLOSURE = `Greetings come from ${GREETINGS.characters}, ${GREETINGS.charactersAre} — not from real people.`;
