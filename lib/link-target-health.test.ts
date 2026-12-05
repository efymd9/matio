import { describe, expect, it } from "vitest";

import { linkTargetHealth, type ShowStatus } from "./link-target-health";

const shows = new Map<string, ShowStatus>([
  ["the-scarlet-oath", "published"],
  ["next-big-thing", "draft"],
]);

describe("linkTargetHealth", () => {
  it.each(["/watch/the-scarlet-oath", "/shows/the-scarlet-oath", "/shows/the-scarlet-oath/"])(
    "%s → ok (a published show)",
    (path) => {
      expect(linkTargetHealth(path, shows)).toBe("ok");
    },
  );

  it.each(["/watch/next-big-thing", "/shows/next-big-thing"])(
    "%s → unpublished (a draft does not open)",
    (path) => {
      expect(linkTargetHealth(path, shows)).toBe("unpublished");
    },
  );

  it("a show that is gone (deleted, or a typo in a custom path) is missing", () => {
    expect(linkTargetHealth("/watch/old-show", shows)).toBe("missing");
  });

  it.each(["/", "/ideas", "/careers", "/watch", "/watch/the-scarlet-oath/extra"])(
    "%s is not a show page and is not judged",
    (path) => {
      expect(linkTargetHealth(path, shows)).toBe("ok");
    },
  );
});
