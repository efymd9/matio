// What an admin artwork upload (show poster, wide cover, actor avatar) may
// be — checked in the BROWSER before a single byte leaves it (#512).
//
// The token issuer (app/api/admin/upload-image/route.ts) enforces the same
// two rules on the server: its ALLOWED_CONTENT_TYPES and MAX_BYTES. Until
// this module the client accepted any `image/*`, so a 20 MB PNG or an SVG
// uploaded and then failed with the vendor's English text. The two lists
// must stay equal — the route's are the ones that bind; these exist so the
// admin is told in their own language, before waiting for an upload.
//
// UNIVERSAL and dependency-free.

export const ARTWORK_CONTENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;

export const ARTWORK_MAX_BYTES = 15 * 1024 * 1024;

/** The file input's `accept` attribute, from the same list. */
export const ARTWORK_ACCEPT = ARTWORK_CONTENT_TYPES.join(",");

export type ArtworkFileProblem = "unsupported_type" | "too_large";

/** `null` when the file may be uploaded. Type is checked first: for a file
 *  that is not an accepted image, its size is beside the point. A browser
 *  that cannot name the type (HEIC on Chrome reports "") is, correctly,
 *  "unsupported". */
export function checkArtworkFile(file: {
  type: string;
  size: number;
}): ArtworkFileProblem | null {
  if (!(ARTWORK_CONTENT_TYPES as readonly string[]).includes(file.type)) {
    return "unsupported_type";
  }
  if (file.size > ARTWORK_MAX_BYTES) return "too_large";
  return null;
}
