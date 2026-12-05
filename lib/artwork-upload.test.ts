import { describe, expect, it } from "vitest";

import {
  ARTWORK_ACCEPT,
  ARTWORK_CONTENT_TYPES,
  ARTWORK_MAX_BYTES,
  checkArtworkFile,
} from "./artwork-upload";

// What an artwork upload may be, checked in the browser before the upload
// (#512). The token route binds the same two rules on the server.

describe("checkArtworkFile", () => {
  it("accepts every type the token route accepts, up to exactly 15 MB", () => {
    expect(ARTWORK_MAX_BYTES).toBe(15 * 1024 * 1024);
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"]) {
      expect(checkArtworkFile({ type, size: 1 })).toBeNull();
      expect(checkArtworkFile({ type, size: ARTWORK_MAX_BYTES })).toBeNull();
    }
  });

  it("refuses a file one byte over the cap", () => {
    expect(checkArtworkFile({ type: "image/png", size: ARTWORK_MAX_BYTES + 1 })).toBe(
      "too_large",
    );
  });

  it("refuses what is not an accepted image — an SVG, a video, a file with no type", () => {
    for (const type of ["image/svg+xml", "image/heic", "video/mp4", "application/pdf", ""]) {
      expect(checkArtworkFile({ type, size: 10 })).toBe("unsupported_type");
    }
  });

  it("names the type first when both are wrong", () => {
    expect(
      checkArtworkFile({ type: "video/mp4", size: ARTWORK_MAX_BYTES * 10 }),
    ).toBe("unsupported_type");
  });
});

describe("ARTWORK_ACCEPT", () => {
  it("is the file input's accept list, built from the same types", () => {
    expect(ARTWORK_ACCEPT).toBe(
      "image/png,image/jpeg,image/webp,image/avif,image/gif",
    );
    expect(ARTWORK_ACCEPT.split(",")).toEqual([...ARTWORK_CONTENT_TYPES]);
  });
});
