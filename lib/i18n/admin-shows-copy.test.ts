import { describe, expect, it } from "vitest";

import { en, ru } from "./admin-dictionaries";

// The copy of the admin's shows screens (#512) that carries FACTS: what a
// delete takes with it, what a rename breaks, what a send does. Each claim
// is pinned in both languages, so the English panel cannot keep an old,
// wrong sentence after the Russian one is corrected (or the reverse).

describe("deleting a show — a soft delete, in both languages", () => {
  const args = {
    title: "Test Show",
    slug: "test-show",
    seasons: 2,
    episodes: 5,
    published: false,
    onBanner: false,
  };

  it("never calls it irreversible or says the episodes are deleted", () => {
    for (const text of [
      ru.showsList.deleteConfirm(args),
      ru.showEdit.deleteShowDescription,
    ]) {
      expect(text).not.toContain("необратимо");
      expect(text).not.toContain("удаляются сезоны");
    }
    for (const text of [
      en.showsList.deleteConfirm(args),
      en.showEdit.deleteShowDescription,
    ]) {
      expect(text).not.toContain("cannot be undone");
      expect(text).not.toContain("go with it");
    }
  });

  it("names the show and what stays behind", () => {
    expect(ru.showsList.deleteConfirm(args)).toContain("2 сезона и 5 эпизодов останутся в базе");
    expect(en.showsList.deleteConfirm(args)).toContain(
      "2 seasons and 5 episodes stay in the database",
    );
    // One message for both places a show is deleted from — the list row and
    // the show page's danger block.
    expect(ru.showsList.deleteConfirm(args)).toContain("«Test Show»");
    expect(en.showsList.deleteConfirm(args)).toContain('"Test Show"');
    // The banner is never left empty while any show is published:
    // lib/hero-preview.ts:pickFeaturedShow falls back to another one.
    const onBanner = { ...args, published: true, onBanner: true };
    expect(en.showsList.deleteConfirm(onBanner)).toContain(
      "Another published show, if there is one, will take the home banner automatically.",
    );
    expect(ru.showsList.deleteConfirm(onBanner)).toContain(
      "Главный баннер автоматически займёт другой опубликованный сериал, если такой есть.",
    );
    expect(en.showsList.deleteConfirm(onBanner)).not.toContain("left empty");
    // …and the owner is told how to choose it instead.
    expect(en.showsList.deleteConfirm(onBanner)).toContain(
      "To choose which, feature it on its page.",
    );
    expect(ru.showsList.deleteConfirm(onBanner)).toContain(
      "поставьте нужный сериал на баннер на его странице",
    );
  });

  it("does not count \"0 episodes\" for a show whose seasons are empty", () => {
    const empty = { ...args, seasons: 2, episodes: 0 };
    expect(ru.showsList.deleteConfirm(empty)).toContain(
      "2 сезона останутся в базе, но открыть их будет нельзя.",
    );
    expect(en.showsList.deleteConfirm(empty)).toContain(
      "2 seasons stay in the database, but nothing will be able to open them.",
    );
    expect(ru.showsList.deleteConfirm({ ...empty, seasons: 1 })).toContain(
      "1 сезон останется в базе",
    );
    expect(en.showsList.deleteConfirm({ ...empty, seasons: 1 })).toContain(
      "1 season stays in the database, but nothing will be able to open it.",
    );
    for (const text of [ru.showsList.deleteConfirm(empty), en.showsList.deleteConfirm(empty)]) {
      expect(text).not.toMatch(/0 (эпизод|episode)/u);
    }
  });
});

describe("deleting a season — a hard delete, in both languages", () => {
  it("says it is for good and names everything the cascade takes", () => {
    const ruText = ru.showEdit.deleteSeasonConfirm(3, { episodes: 8, branches: 2 });
    const enText = en.showEdit.deleteSeasonConfirm(3, { episodes: 8, branches: 2 });

    expect(ruText).toContain("Сезон 3 будет удалён безвозвратно вместе с 8 эпизодами и 2 ветками.");
    expect(ruText).toContain("прогресс просмотра зрителей и статистика просмотров");
    expect(enText).toContain("Season 3 will be deleted for good, together with 8 episodes and 2 branches.");
    expect(enText).toContain("watch progress and the viewing statistics");
    expect(enText).toContain("This cannot be undone.");
    expect(en.showEdit.deleteSeasonConfirm(1, { episodes: 1, branches: 1 })).toContain(
      "together with 1 episode and 1 branch.",
    );
    expect(en.showEdit.deleteSeasonConfirm(1, { episodes: 4, branches: 0 })).toContain(
      "together with 4 episodes.",
    );
  });

  it("lists only the non-zero parts: a season of branches only", () => {
    expect(en.showEdit.deleteSeasonConfirm(2, { episodes: 0, branches: 2 })).toContain(
      "Season 2 will be deleted for good, together with 2 branches.",
    );
    expect(ru.showEdit.deleteSeasonConfirm(2, { episodes: 0, branches: 1 })).toContain(
      "Сезон 2 будет удалён безвозвратно вместе с 1 веткой.",
    );
  });

  it("warns about branches in other seasons that hang off this one", () => {
    const one = en.showEdit.deleteSeasonConfirm(1, { episodes: 3, branches: 0, orphanedBranches: 1 });
    expect(one).toContain(
      "1 branch stored in other seasons comes off this season's episodes: it becomes an ordinary episode listed on the site.",
    );
    expect(
      en.showEdit.deleteSeasonConfirm(1, { episodes: 3, branches: 0, orphanedBranches: 3 }),
    ).toContain("3 branches stored in other seasons come off this season's episodes: they become ordinary episodes");
    expect(
      ru.showEdit.deleteSeasonConfirm(1, { episodes: 3, branches: 0, orphanedBranches: 1 }),
    ).toContain(
      "От эпизодов этого сезона отходит 1 ветка из других сезонов: она станет обычным эпизодом и появится в списке эпизодов на сайте.",
    );
    // The warning sits before the last word, which stays "cannot be undone".
    expect(one.split("\n\n").at(-1)).toBe("This cannot be undone.");
    expect(en.showEdit.deleteSeasonConfirm(1, { episodes: 3, branches: 0 })).not.toContain(
      "other seasons",
    );
  });

  it("treats an empty season as an empty season", () => {
    expect(en.showEdit.deleteSeasonConfirm(4, { episodes: 0, branches: 0 })).toBe(
      "Season 4 is empty — it has no episodes. It will be deleted for good.",
    );
    expect(en.showEdit.deleteSeasonTitle(4)).toBe("Delete Season 4?");
    expect(ru.showEdit.deleteSeasonTitle(4)).toBe("Удалить сезон 4?");
  });
});

describe("season summaries", () => {
  it("count numbered episodes, the ready ones, and branches apart", () => {
    expect(en.showEdit.seasonSummary({ total: 8, ready: 6, branches: 0 })).toBe(
      "8 episodes · 6 ready",
    );
    expect(en.showEdit.seasonSummary({ total: 1, ready: 1, branches: 1 })).toBe(
      "1 episode · 1 ready · 1 branch",
    );
    expect(en.showEdit.seasonSummary({ total: 0, ready: 0, branches: 2 })).toBe(
      "no episodes · 2 branches",
    );
    expect(ru.showEdit.seasonSummary({ total: 5, ready: 0, branches: 5 })).toBe(
      "5 эпизодов · 0 готово · 5 веток",
    );
  });
});

describe("renaming a published show", () => {
  it("names both old addresses and says there is no redirect", () => {
    const ruText = ru.showForm.slugChangeWarning("old-slug");
    const enText = en.showForm.slugChangeWarning("old-slug");
    for (const text of [ruText, enText]) {
      expect(text).toContain("/shows/old-slug");
      expect(text).toContain("/watch/old-slug");
    }
    expect(ruText).toContain("перенаправления со старого адреса нет");
    expect(enText).toContain("no separate redirect from the old address");
  });
});

describe("artwork upload copy", () => {
  it("states every accepted format and the 15 MB cap, and never says «Blob»", () => {
    for (const dict of [ru, en]) {
      const hint = dict.imageUpload.formatHint;
      for (const format of ["PNG", "JPG", "WebP", "AVIF", "GIF"]) expect(hint).toContain(format);
      expect(hint).toContain("15");
      expect(JSON.stringify(dict.imageUpload)).not.toMatch(/blob/i);
    }
    expect(en.imageUpload.urlAria("Poster")).toBe("Poster: link to the picture");
    expect(ru.imageUpload.urlAria("Постер")).toBe("Постер: ссылка на картинку");
  });

  it("speaks plainly in the show form: no «hero», no «OG»", () => {
    for (const dict of [ru, en]) {
      const copy = [
        dict.showForm.artworkTitle,
        dict.showForm.heroLabel,
        dict.showForm.heroHint,
        dict.showForm.posterHint,
        dict.showForm.identityTitle,
        dict.showEdit.featured,
        dict.showEdit.featuredShowTitle,
        dict.showEdit.heroCurrentDescription,
        dict.showEdit.heroPromoteDescription,
        dict.showEdit.heroPublishFirstDescription,
        dict.showEdit.heroDraftDescription,
        dict.showEdit.removeFromHero,
        dict.showEdit.featureOnHome,
        dict.showsList.featured,
      ].join(" ");
      expect(copy).not.toMatch(/\bhero\b/i);
      expect(copy).not.toMatch(/\bOG\b/);
    }
    // The address field says what it is, and keeps "lowercase": the hint is
    // also the browser's message when the pattern does not match.
    expect(ru.showForm.slugHint).toContain("строчная латиница");
    expect(en.showForm.slugHint).toContain("lowercase");
  });
});

describe("reminder send copy in English", () => {
  it("names the show, the episode and the count, and says it cannot be undone", () => {
    const one = en.reminders.confirmSend({ count: 1, episode: "S1 · E2", show: "Test Show" });
    const many = en.reminders.confirmSend({ count: 30, episode: "S1 · E2", show: "Test Show" });

    expect(one).toContain('"Test Show" (S1 · E2) goes to 1 address.');
    expect(many).toContain("goes to 30 addresses.");
    expect(many).toContain("This cannot be undone");
  });

  it("reports what will be sent, what stays waiting, and what was rejected", () => {
    expect(en.reminders.summary({ count: 1, episode: "S1 · E2" })).toBe(
      "1 address gets an email about S1 · E2.",
    );
    expect(en.reminders.summary({ count: 30, episode: "S1 · E2" })).toBe(
      "30 addresses get an email about S1 · E2.",
    );
    expect(en.reminders.capNote(5000, 1)).toContain("1 more address stays waiting");
    expect(en.reminders.capNote(5000, 250)).toContain("250 more addresses stay waiting");
    expect(ru.reminders.capNote(5000, 250)).toContain("Ещё 250 адресов останутся ждать");
    expect(en.reminders.rejected(1)).toContain("1 address was rejected");
    expect(en.reminders.rejected(4)).toContain("4 addresses were rejected");
    expect(en.reminders.sentSoFar(7)).toBe("Addresses already notified: 7");
    expect(ru.reminders.sentSoFar(7)).toBe("Уже уведомлено адресов: 7");
  });
});

describe("a taken show address", () => {
  it("says a deleted show may be holding it — in the show form's own message", () => {
    expect(ru.formErrors.showSlugTaken).toContain("возможно, удалённым");
    expect(en.formErrors.showSlugTaken).toContain("possibly a deleted one");
    expect(en.formErrors.showSlugTaken).not.toBe(ru.formErrors.showSlugTaken);
  });
});
