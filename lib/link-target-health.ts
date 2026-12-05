// Does a tracked link still land on something? (#512) Universal and pure —
// the /admin/links table and its form share it.
//
// The public show page and player open only a PUBLISHED show that is not
// deleted (lib/show-query.ts, app/watch/[showSlug]). A link made to a draft,
// or to a show that was unpublished, deleted or given a new slug later
// ("missing" cannot tell those last two apart), does not open — and
// the table used to show it exactly like a working one. Only show paths are
// checked; any other path (/, /ideas, …) is taken as it is.
//
// Deliberately not "404": a dead slug that happens to be a prefix of a live
// one is redirected by the #469 rule — "not published" is the fact, what the
// visitor then sees is not ours to promise here.

export type ShowStatus = "draft" | "published";
export type LinkTargetHealth = "ok" | "unpublished" | "missing";

const SHOW_PATH = /^\/(?:watch|shows)\/([^/?#]+)\/?$/;

/** `statusBySlug` holds every show that is NOT deleted. */
export function linkTargetHealth(
  targetPath: string,
  statusBySlug: ReadonlyMap<string, ShowStatus>,
): LinkTargetHealth {
  const match = SHOW_PATH.exec(targetPath);
  if (!match) return "ok";
  const status = statusBySlug.get(match[1]);
  if (status === undefined) return "missing";
  return status === "published" ? "ok" : "unpublished";
}
