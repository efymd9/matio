import { describe, expect, it } from "vitest";

import { en, ru } from "./admin-dictionaries";

// The admin panel has no locale negotiation: a key missing from one of the
// two blocks is a hole the owner hits on the next RU|EN toggle. `en: AdminDict`
// already pins the KEYS at compile time; what it cannot pin is that a
// template still interpolates its argument, or that a value was pasted
// rather than translated. The branching section (#143) is the newest and
// the most template-heavy, so it gets the full sweep.

type Leaf = string | ((...args: never[]) => string);

function leaves(dict: object, prefix = ""): Array<[string, Leaf]> {
  return Object.entries(dict).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null) return leaves(value, path);
    return [[path, value as Leaf]];
  });
}

describe("admin dictionaries — fork section", () => {
  it("interpolates its arguments in both locales", () => {
    for (const t of [ru, en]) {
      expect(t.fork.branchOfHint(900)).toContain("900");
      expect(t.fork.windowHint(3, 30)).toMatch(/3.*30/);
      expect(t.fork.choiceN(2)).toContain("2");
      expect(t.fork.previewTimer(12)).toContain("12");
      expect(t.fork.previewAuto("E3 · Third")).toContain("E3 · Third");
      expect(t.fork.branchOfBadge(3)).toContain("E3");
    }
  });

  it("is translated, not pasted, between RU and EN", () => {
    const enLeaves = new Map(leaves(en.fork));
    for (const [path, value] of leaves(ru.fork)) {
      const counterpart = enLeaves.get(path);
      expect(counterpart, path).toBeDefined();
      if (typeof value === "string") {
        expect(value.trim().length, path).toBeGreaterThan(0);
        // The two prompt placeholders are the viewer-facing EN/ES examples
        // and are identical by design; everything else must differ.
        if (!path.startsWith("promptPlaceholder")) {
          expect(counterpart, path).not.toBe(value);
        }
      }
    }
  });

  it("carries copy for every typed fork and publish-guard code", () => {
    const codes = [
      "forkWindowOutOfRange",
      "branchParentInvalid",
      "tooManyChoices",
      "choiceTargetRequired",
      "choiceTargetInvalid",
      "choiceTargetNotReady",
      "duplicateChoiceTarget",
      "forkNeedsTwoChoices",
      "forkPromptRequired",
      "choiceLabelRequired",
      "choiceTargetNotBranch",
      "publishForkIncomplete",
      "publishBranchNotReady",
      "publishChoiceTargetNotBranch",
      "publishBranchCycle",
    ] as const;
    for (const code of codes) {
      expect(ru.formErrors[code].length).toBeGreaterThan(0);
      expect(en.formErrors[code].length).toBeGreaterThan(0);
      expect(en.formErrors[code]).not.toBe(ru.formErrors[code]);
    }
  });
});

describe("admin dictionaries — story ideas (#297)", () => {
  it("counts ideas with the three Russian plural forms", () => {
    expect(ru.ideasList.countLine(1, 1)).toBe("всего 1 идея");
    expect(ru.ideasList.countLine(3, 3)).toBe("всего 3 идеи");
    expect(ru.ideasList.countLine(5, 5)).toBe("всего 5 идей");
    expect(ru.ideasList.countLine(11, 11)).toBe("всего 11 идей");
    expect(ru.ideasList.countLine(21, 21)).toBe("всего 21 идея");
    expect(ru.ideasList.countLine(0, 0)).toBe("всего 0 идей");
  });

  it("says when the list is capped, in both locales", () => {
    expect(ru.ideasList.countLine(500, 1234)).toBe(
      "показаны последние 500 · всего 1234 идеи",
    );
    expect(en.ideasList.countLine(500, 1234)).toBe(
      "showing the latest 500 of 1234",
    );
    expect(en.ideasList.countLine(7, 7)).toBe("7 total");
    expect(ru.ideaDetail.received("2026-09-27 10:15 UTC")).toContain(
      "2026-09-27 10:15 UTC",
    );
    expect(en.ideaDetail.received("2026-09-27 10:15 UTC")).toContain(
      "2026-09-27 10:15 UTC",
    );
  });

  it("is translated, not pasted, between RU and EN", () => {
    // "Email" and "Id" read the same in both panels by design.
    const same = new Set(["colEmail", "emailLabel", "idLabel"]);
    for (const section of ["ideasList", "ideaDetail"] as const) {
      const enLeaves = new Map(leaves(en[section]));
      for (const [path, value] of leaves(ru[section])) {
        const counterpart = enLeaves.get(path);
        expect(counterpart, path).toBeDefined();
        if (typeof value === "string" && !same.has(path)) {
          expect(value.trim().length, path).toBeGreaterThan(0);
          expect(counterpart, path).not.toBe(value);
        }
      }
    }
    expect(ru.nav.ideas).not.toBe(en.nav.ideas);
  });
});

describe("admin dictionaries — the shared shell (#512)", () => {
  // The sections every admin page now leans on: tab titles, the admin 404,
  // the confirmation dialog, the save bar, the pending/saved labels, the
  // breadcrumb and loading words. A blank or pasted value here is not one
  // page's typo — it shows on every screen of one of the two panels.
  const SECTIONS = [
    "pageTitle",
    "notFound",
    "confirm",
    "saveBar",
    "formSubmit",
    "adminUi",
    "errorBoundary",
  ] as const;

  it.each(SECTIONS)("%s: every key exists in both locales, non-empty and translated", (section) => {
    const enLeaves = new Map(leaves(en[section]));
    const ruLeaves = leaves(ru[section]);
    expect(ruLeaves.length).toBeGreaterThan(0);
    expect(enLeaves.size).toBe(ruLeaves.length);
    for (const [path, value] of ruLeaves) {
      const counterpart = enLeaves.get(path);
      expect(counterpart, `${section}.${path}`).toBeDefined();
      expect(typeof value, `${section}.${path}`).toBe("string");
      expect((value as string).trim().length, `${section}.${path}`).toBeGreaterThan(0);
      expect((counterpart as string).trim().length, `${section}.${path}`).toBeGreaterThan(0);
      expect(counterpart, `${section}.${path}`).not.toBe(value);
    }
  });

  it("has a tab title for every admin page the layout's template wraps", () => {
    const pages = [
      "shows",
      "showNew",
      "show",
      "season",
      "episode",
      "actors",
      "actorNew",
      "actor",
      "analytics",
      "sessions",
      "links",
      "ideas",
      "idea",
      "careers",
      "application",
    ] as const;
    for (const page of pages) {
      expect(ru.pageTitle[page].length, page).toBeGreaterThan(0);
      expect(en.pageTitle[page].length, page).toBeGreaterThan(0);
    }
    // The suffix the layout template appends must not repeat a page title.
    for (const t of [ru, en]) {
      const titles = new Set(pages.map((page) => t.pageTitle[page]));
      expect(titles.has(t.pageTitle.suffix)).toBe(false);
    }
  });

  it("names the brand in the tab suffix in both panels", () => {
    expect(ru.pageTitle.suffix).toContain("Matio");
    expect(en.pageTitle.suffix).toContain("Matio");
  });

  it("the pending labels read as in-progress and the done label does not", () => {
    for (const t of [ru, en]) {
      expect(t.formSubmit.savingDefault.endsWith("…")).toBe(true);
      expect(t.formSubmit.deletingDefault.endsWith("…")).toBe(true);
      expect(t.saveBar.saving.endsWith("…")).toBe(true);
      expect(t.formSubmit.saved.endsWith("…")).toBe(false);
      expect(t.adminUi.loading.endsWith("…")).toBe(true);
    }
  });

  it("the nav has a label for every section and the strip's landmark name", () => {
    const keys = [
      "shows",
      "actors",
      "analytics",
      "trackedLinks",
      "ideas",
      "careers",
      "sectionsAria",
      "homeAria",
      "backToApp",
    ] as const;
    for (const key of keys) {
      expect(ru.nav[key].length, key).toBeGreaterThan(0);
      expect(en.nav[key], key).not.toBe(ru.nav[key]);
    }
  });

  it("copy follows the house style: no exclamation marks", () => {
    for (const section of [...SECTIONS, "nav"] as const) {
      for (const t of [ru, en]) {
        for (const [path, value] of leaves(t[section])) {
          if (typeof value === "string") expect(value, `${section}.${path}`).not.toContain("!");
        }
      }
    }
  });
});
