import { describe, expect, it } from "vitest";

import { en, ru } from "./admin-dictionaries";

// The admin panel's copy that is BUILT, not typed (#512): functions that
// interpolate a name, a number or a clock. The page and component tests run
// in Russian (the panel's default), so the English twin of a function — and
// the Russian forms only a paid-mode or rarely-shown block reaches — would
// otherwise ship unread. Each case pins what the admin is told: the thing
// named, the count in the right grammatical form, the fact that must not get
// lost in translation ("cannot be undone", "the video file stays").

/** Thin and non-breaking spaces (what Intl prints as a thousands separator
 *  in Russian) as a plain space, so an expectation can be typed. */
const plain = (s: string) => s.replace(/[  ]/g, " ");

describe("counts — Russian plural forms and digit grouping", () => {
  const ta = ru.analytics;

  it("viewers, browsers and sessions take one / few / many", () => {
    expect([1, 3, 5, 21].map((n) => ta.efViewers(n))).toEqual([
      "1 зритель",
      "3 зрителя",
      "5 зрителей",
      "21 зритель",
    ]);
    expect([1, 2, 11].map((n) => ta.kpiFreeSessionsSub(n))).toEqual([
      "1 браузер",
      "2 браузера",
      "11 браузеров",
    ]);
    expect([1, 4, 12].map((n) => ta.sourceSessionsCount(n))).toEqual([
      "1 сессия",
      "4 сессии",
      "12 сессий",
    ]);
    expect(ta.sourceRowSub(2)).toBe("2 браузера");
  });

  it("groups thousands the Russian way, never with a comma", () => {
    expect(plain(ta.efViewers(1500))).toBe("1 500 зрителей");
    expect(plain(ta.sourceSessionsCount(2001))).toBe("2 001 сессия");
    expect(plain(ta.showDepthHint(12000, "последние 7 дней"))).toBe(
      "12 000 сессий · последние 7 дней",
    );
    expect(plain(ta.sfSourceRowSub(1234))).toBe("стену увидели: 1 234");
    expect(ta.efViewers(1500)).not.toContain(",");
  });
});

describe("counts — the English panel", () => {
  const ta = en.analytics;

  it("singular for one, plural otherwise, thousands with a comma", () => {
    expect([ta.muxByShowViews(1), ta.muxByShowViews(1500)]).toEqual(["1 view", "1,500 views"]);
    expect([ta.efViewers(1), ta.efViewers(2)]).toEqual(["1 viewer", "2 viewers"]);
    expect([ta.kpiFreeSessionsSub(1), ta.kpiFreeSessionsSub(40)]).toEqual([
      "1 browser",
      "40 browsers",
    ]);
    expect([ta.sourceSessionsCount(1), ta.sourceSessionsCount(1200)]).toEqual([
      "1 session",
      "1,200 sessions",
    ]);
    expect([ta.sourceRowSub(1), ta.sourceRowSub(3)]).toEqual(["1 browser", "3 browsers"]);
    expect(ta.showDepthHint(1, "last 7 days")).toBe("1 session · last 7 days");
    expect(ta.showDepthHint(2500, "last 7 days")).toBe("2,500 sessions · last 7 days");
    expect(ta.sfSourceRowSub(1234)).toBe("saw the wall: 1,234");
  });

  it("says what the Mux watch-time panel leaves out, in plain words", () => {
    expect(ta.sectionWatchTimeMuxHint("last 30 days")).toBe(
      "real playback · last 30 days · home banner video excluded · consenting viewers only",
    );
    // No "hero" in either language: the owner calls that slot the home banner.
    expect(ru.analytics.sectionWatchTimeMuxHint("30 дней")).toContain("главном баннере");
    expect(ru.analytics.sectionWatchTimeMuxHint("30 дней")).not.toMatch(/hero/i);
  });

  it("the spec dashboard's built labels", () => {
    const ts = en.analyticsSpec;
    expect(ts.kpiConversion("4.2%")).toBe("4.2% of visitors");
    expect(ts.kpiNorthStarSub(1, 1)).toBe("1 of 1 new account");
    expect(ts.kpiNorthStarSub(3, 12)).toBe("3 of 12 new accounts");
    expect(ts.pulseWau(7)).toBe("Active over 7 days");
    // The line and the bars count different things; the hint says which.
    expect(ts.pulseHint(7)).toContain("in the last 7 days");
    expect(ts.pulseHint(7)).toContain("lost (7 days without watching)");
    expect(ts.matrixCellTitle(120, 8)).toBe("visitors: 120, registrations: 8");
    expect(ts.windowOption(14)).toBe("14 days");
    expect(en.timeSeriesChart.chartAria("Signups", "5 Nov", "5 Dec", "120", "14")).toBe(
      "Signups from 5 Nov to 5 Dec: total 120, peak 14",
    );
  });
});

describe("deleting — the English dialogs say what the Russian ones say", () => {
  it("an episode: names it, says what goes with it and what stays", () => {
    for (const text of [
      en.season.deleteEpisodeConfirm(3, "Test Episode"),
      en.episode.deleteConfirm(3, "Test Episode"),
    ]) {
      expect(text).toContain('Delete episode 3 "Test Episode"?');
      expect(text).toContain("watch progress and the watch statistics");
      expect(text).toContain("The video file stays in Mux");
      expect(text).toContain("This cannot be undone.");
    }
    // The same facts in Russian — a correction to one must reach the other.
    for (const text of [
      ru.season.deleteEpisodeConfirm(3, "Test Episode"),
      ru.episode.deleteConfirm(3, "Test Episode"),
    ]) {
      expect(text).toContain("Test Episode");
      expect(text).toContain("Mux");
    }
    // A fork parent's branches outlive it as ordinary listed episodes.
    for (const text of [
      en.season.deleteEpisodeConfirm(3, "Test Episode", 2),
      en.episode.deleteConfirm(3, "Test Episode", 2),
      en.episode.deleteDescription(2),
    ]) {
      expect(text).toContain(
        "This episode has 2 branches: the fork disappears and the branches become ordinary episodes listed on the site.",
      );
      expect(text).toContain("This cannot be undone.");
    }
    expect(en.episode.deleteConfirm(3, "Test Episode", 1)).toContain(
      "This episode has 1 branch: the fork disappears and the branch becomes an ordinary episode listed on the site.",
    );
    expect(ru.episode.deleteDescription(5)).toContain(
      "У эпизода 5 веток: развилка исчезнет, а ветки станут обычными эпизодами",
    );
    for (const text of [
      en.episode.deleteConfirm(3, "Test Episode"),
      en.episode.deleteDescription(),
      ru.season.deleteEpisodeConfirm(3, "Test Episode", 0),
    ]) {
      expect(text).not.toMatch(/branch|ветк/u);
    }
    expect(en.season.deleteEpisodeTitle(3)).toBe("Delete episode 3?");
    expect(en.episode.deleteTitle(3)).toBe("Delete episode 3?");
  });

  it("an idea and a job application: name the record and the personal data erased with it", () => {
    for (const text of [
      en.ideasList.deleteConfirm("Test Title"),
      en.ideaDetail.deleteConfirm("Test Title"),
    ]) {
      expect(text).toBe(
        "Delete the idea “Test Title”? The story text and the author’s name and email will be erased. This cannot be undone.",
      );
    }
    expect(en.careerDetail.deleteConfirm("Test Candidate", "AI Creator")).toBe(
      "Delete the application: Test Candidate, AI Creator? The candidate’s contacts, links and text will be erased. This cannot be undone.",
    );
  });
});

describe("episode and season screens — English labels", () => {
  it("names the episode a control belongs to", () => {
    expect(en.season.episodeLinkAria(4, "Test Episode")).toBe('Open episode 4 "Test Episode"');
    expect(en.accessSelect.rowAria(4)).toBe("Who can watch episode 4");
    expect(en.episode.neighbourLabel(5)).toBe("Episode 5");
    expect(en.fork.removeChoiceAria(2)).toBe("Remove option 2");
  });

  it("says where branch numbers start and how long the video is", () => {
    expect(en.season.numberHint(900)).toBe(
      "The next free number is filled in. Number branches from 900.",
    );
    expect(ru.season.numberHint(900)).toContain("с 900");
    expect(en.episode.introPastDuration("12:30")).toBe(
      "End must be before the end of the video (12:30).",
    );
    expect(en.episode.introDurationNote("12:30")).toBe("The video is 12:30 long.");
  });
});

describe("links and actors — English", () => {
  it("the manual-copy fallback names the link", () => {
    expect(en.links.copyManualLabel("July reel")).toBe("Link “July reel” — select and copy");
    expect(ru.links.copyManualLabel("July reel")).toContain("«July reel»");
  });

  it("an actor's address change says the old address dies, and where it was listed only if it was", () => {
    const bare = en.actorForm.slugChangeWarning("/actors/test-actor", false);
    const indexed = en.actorForm.slugChangeWarning("/actors/test-actor", true);
    expect(bare).toBe(
      "The address will change: /actors/test-actor will stop opening, and there is no redirect to the new one.",
    );
    expect(indexed.startsWith(bare)).toBe(true);
    expect(indexed).toContain("sitemap");
    // Russian: the same two-part shape.
    expect(ru.actorForm.slugChangeWarning("/actors/test-actor", false)).not.toContain("карте сайта");
    expect(ru.actorForm.slugChangeWarning("/actors/test-actor", true)).toContain("карте сайта");
  });
});
