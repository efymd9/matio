import { describe, expect, it, vi } from "vitest";

// reminder-email.ts is guarded by `import "server-only"`, which throws outside
// a server-component graph. The guard's job is keeping the module out of
// CLIENT bundles; a node test is neither, so the stub is honest.
vi.mock("server-only", () => ({}));

import { renderShowReminderEmail } from "./reminder-email";

// The sender-identification footer is a legal requirement (UK PECR): every
// marketing email must name who sent it. Since 2026-08-16 that is the
// company, not the sole trader — and regressing this line is a compliance
// bug, not cosmetics, which is why the test pins the exact identity.
describe("renderShowReminderEmail sender identification", () => {
  const input = {
    showTitle: "Thunder Lady",
    seasonNumber: 1,
    episodeNumber: 4,
    episodeTitle: "The Storm Breaks",
    genre: ["drama"],
    durationSeconds: 754,
    logline: null,
    heroImageUrl: null,
    watchUrl: "https://matio.tv/watch/thunder-lady?ep=x&utm_source=email",
    unsubscribePageUrl: "https://matio.tv/unsubscribe?e=x&t=y",
    siteUrl: "https://matio.tv",
    freeOfCharge: true,
  };

  it("carries the company identity in both html and text bodies", () => {
    const { html, text } = renderShowReminderEmail(input);

    for (const body of [html, text]) {
      expect(body).toContain("DEEP ORDINARY LTD");
      expect(body).toContain("66 Paul Street, London EC2A 4NA");
      // The pre-2026-08-16 sole-trader identity must never resurface.
      expect(body).not.toContain("Dobrovolskii");
    }
  });

});

// #445 — the site is English-only, and so is the email: the renderer takes no
// language at all, so a row captured in Spanish before then gets this too.
describe("renderShowReminderEmail is English for every row", () => {
  it("renders the English subject, body and unsubscribe line", () => {
    const { subject, html, text } = renderShowReminderEmail({
      showTitle: "Thunder Lady",
      seasonNumber: 1,
      episodeNumber: 4,
      episodeTitle: "The Storm Breaks",
      genre: ["drama"],
      durationSeconds: 754,
      logline: null,
      heroImageUrl: null,
      watchUrl: "https://matio.tv/watch/thunder-lady?ep=x&utm_source=email",
      unsubscribePageUrl: "https://matio.tv/unsubscribe?e=x&t=y",
      siteUrl: "https://matio.tv",
      freeOfCharge: true,
    });

    expect(subject).toBe("New episode of Thunder Lady — out now");
    expect(html).toContain('<html lang="en"');
    expect(text).toContain("Thunder Lady · Episode 4");
    expect(text).toContain("Unsubscribe: https://matio.tv/unsubscribe?e=x&t=y");
    for (const body of [html, text]) {
      expect(body).not.toContain("Nuevo episodio");
      expect(body).not.toContain("Darse de baja");
    }
  });
});

// #513 — "free" is a price claim in a commercial email. The renderer does not
// guess it: the sender says whether the episode costs nothing, and the CTA —
// the gold button AND the plain-text line — follows.
describe("renderShowReminderEmail — the CTA's «free»", () => {
  const base = {
    showTitle: "Thunder Lady",
    seasonNumber: 1,
    episodeNumber: 4,
    episodeTitle: "The Storm Breaks",
    genre: ["drama"],
    durationSeconds: 754,
    logline: "She finally answers the storm.",
    heroImageUrl: null,
    watchUrl: "https://matio.tv/watch/thunder-lady?ep=x&utm_source=email",
    unsubscribePageUrl: "https://matio.tv/unsubscribe?e=x&t=y",
    siteUrl: "https://matio.tv",
  };

  it("says «Watch now — free» when watching costs nothing", () => {
    const { html, text } = renderShowReminderEmail({ ...base, freeOfCharge: true });

    expect(html).toContain("&#9654;&nbsp;&nbsp;Watch now — free</a>");
    expect(text).toContain(
      "Watch now — free: https://matio.tv/watch/thunder-lady?ep=x&utm_source=email",
    );
  });

  it("says plain «Watch now», and «free» nowhere, when the episode is paid", () => {
    const { subject, html, text } = renderShowReminderEmail({
      ...base,
      freeOfCharge: false,
    });

    expect(html).toContain("&#9654;&nbsp;&nbsp;Watch now</a>");
    expect(text).toContain(
      "Watch now: https://matio.tv/watch/thunder-lady?ep=x&utm_source=email",
    );
    for (const body of [subject, html, text]) expect(body).not.toMatch(/\bfree\b/i);
  });
});
