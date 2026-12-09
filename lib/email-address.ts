// The one lax shape check and canonical form for an address a visitor types
// on a public form — the /ideas form, the /careers form and the episode-
// reminder capture. Universal and pure: the client forms import it too.

// RFC 5322 would be 100+ characters and still not validate for real — reject
// obvious garbage here and let the mail provider judge deliverability.
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Trimmed and lowercased — the address as stored, compared, deduped and
 * erased. NUL is removed (Postgres text does not store it), so every
 * address reaches the database as text it accepts and gets an ordinary
 * answer. Anything that is not a string is empty.
 */
export function normalizeEmailAddress(s: unknown): string {
  // split/join rather than a /\u0000/ regex (no-control-regex) or
  // replaceAll (older iOS Safari).
  return typeof s === "string" ? s.split("\u0000").join("").trim().toLowerCase() : "";
}
