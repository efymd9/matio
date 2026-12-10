import Link from "next/link";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// The season page, /admin/shows/[id]/seasons/[seasonId] (#512). The tree is
// expanded the way the RSC renderer would and inspected: what each episode
// row shows, where its controls lead, what the delete dialog says, what the
// add-episode form starts with, and that the season itself can be edited.
const h = vi.hoisted(() => ({
  results: [] as unknown[][],
  selects: 0,
  thumbFails: false,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/i18n/admin-server", async () => {
  const dicts = await import("@/lib/i18n/admin-dictionaries");
  return { getAdminDict: async () => ({ locale: "ru", t: dicts.ru }) };
});
vi.mock("@/lib/mux-token", () => ({
  muxThumbnailUrl: (playbackId: string) => {
    if (h.thumbFails) throw new Error("MUX_SIGNING_KEY_ID is not set");
    return `https://image.example/${playbackId}/thumbnail.jpg`;
  },
}));
// Queue-driven: the n-th select resolves to the n-th queued result.
vi.mock("@/db", () => ({
  db: {
    select: () => {
      const index = h.selects++;
      const chain = {
        from: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        then: (resolve: (v: unknown) => unknown) =>
          Promise.resolve(h.results[index] ?? []).then(resolve),
      };
      return chain;
    },
  },
}));
// Bound server actions are opaque; these stand-ins keep name and arguments.
vi.mock("@/app/admin/actions", () => {
  const action = (name: string) => ({
    bind: (...args: unknown[]) => ({ action: name, boundArgs: args.slice(1) }),
  });
  return Object.fromEntries(
    ["createEpisode", "deleteEpisode", "updateEpisodeAccess", "updateSeason"].map(
      (name) => [name, action(name)],
    ),
  );
});

import { EpisodeAccessSelect } from "@/components/admin/access-select";
import { AddEpisodeForm } from "@/components/admin/add-episode-form";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import { Input } from "@/components/ui/input";
import {
  elements,
  expandTree,
  texts,
  type AnyElement,
} from "@/lib/test-support/server-tree";
import SeasonPage, { generateMetadata } from "./page";

const ts = ru.season;

const SHOW_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const SEASON_ID = "9b2d7c1a-5e6f-4a3b-8c9d-0e1f2a3b4c5d";
const SEASON_HREF = `/admin/shows/${SHOW_ID}/seasons/${SEASON_ID}`;

const SHOW = { id: SHOW_ID, title: "Test Show", slug: "test-show", status: "published" };
const SEASON = { id: SEASON_ID, showId: SHOW_ID, number: 2, title: "Second act" };

const LONG_TITLE = "One Night Changed Everything They Thought They Knew";

function episode(overrides: Record<string, unknown>) {
  return {
    id: "ep",
    number: 1,
    title: "Pilot",
    description: null,
    status: "processing",
    access: "subscriber",
    durationSeconds: null,
    muxAssetId: null,
    muxPlaybackId: null,
    muxPlaybackPolicy: null,
    muxPendingUploadId: null,
    muxPendingAssetId: null,
    muxResolutionTier: null,
    branchOfEpisodeId: null,
    ...overrides,
  };
}

const EPISODES = [
  episode({
    id: "ep-1",
    number: 1,
    title: LONG_TITLE,
    description: "How it started.",
    status: "ready",
    access: "free",
    durationSeconds: 125,
    muxAssetId: "asset-1",
    muxPlaybackId: "pb-1",
    muxPlaybackPolicy: "signed",
  }),
  // Transcoding: status processing WITH an asset.
  episode({ id: "ep-2", number: 2, title: "Second", muxAssetId: "asset-2" }),
  // Never had a video: status processing (the column's default), no asset.
  episode({ id: "ep-3", number: 3, title: "Third" }),
  episode({
    id: "b-1",
    number: 901,
    title: "Kiss",
    status: "errored",
    muxAssetId: "asset-9",
    branchOfEpisodeId: "ep-2",
  }),
  episode({ id: "b-2", number: 902, title: "Elsewhere", branchOfEpisodeId: "other-season-ep" }),
];

// Client components stay as elements: their props are what the page decides.
const STOP = new Set<unknown>([
  Link,
  Input,
  EpisodeAccessSelect,
  AddEpisodeForm,
  ConfirmDeleteButton,
  FormSubmitButton,
  TypedActionForm,
]);

async function page(
  params: { id: string; seasonId: string } = { id: SHOW_ID, seasonId: SEASON_ID },
) {
  return expandTree(SeasonPage({ params: Promise.resolve(params) }), STOP);
}

const ofType = (tree: ReactNode, type: unknown) =>
  elements(tree).filter((el) => el.type === type);
// No separator: `E{n}` is two text nodes, and must read "E1".
const said = (node: ReactNode) => texts(node).join("");
const classOf = (el: AnyElement) => String(el.props.className ?? "");
// The episode rows — the breadcrumb trail is a list of <li> too.
const rows = (tree: ReactNode) =>
  elements(tree).filter((el) => el.type === "li" && classOf(el).includes("rounded-xl"));

beforeEach(() => {
  h.selects = 0;
  h.thumbFails = false;
  h.results = [[SHOW], [SEASON], EPISODES];
});

describe("/admin/shows/[id]/seasons/[seasonId]", () => {
  it("titles the tab from the dictionary", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.season });
  });

  it.each([
    ["the show id", { id: "not-a-uuid", seasonId: SEASON_ID }],
    ["the season id", { id: SHOW_ID, seasonId: "9b2d7c1a" }],
  ])("answers the admin 404 for a malformed %s, before any read", async (_label, params) => {
    // `uuid = 'garbage'` is a 22P02 in Postgres — the error page with a
    // digest, and an event in the error tracker — where a 404 is meant.
    await expect(page(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.selects).toBe(0);
  });

  it("answers 404 for a show or a season that does not exist", async () => {
    h.results = [[]];
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");

    h.selects = 0;
    h.results = [[SHOW], []];
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("heads the page with the season, under the show in the breadcrumb trail", async () => {
    const tree = await page();
    const crumbs = ofType(tree, Link).map((l) => [said(l), l.props.href]);
    expect(crumbs).toContainEqual([ru.nav.shows, "/admin"]);
    expect(crumbs).toContainEqual(["Test Show", `/admin/shows/${SHOW_ID}`]);
    const h1 = elements(tree).find((el) => el.type === "h1")!;
    expect(said(h1)).toBe("Second act");
    // Numbered episodes, how many are ready, and the branches apart.
    expect(said(tree)).toContain(
      ru.showEdit.seasonSummary({ total: 3, ready: 1, branches: 2 }),
    );
  });

  it("names a season without a title by its number", async () => {
    h.results = [[SHOW], [{ ...SEASON, title: null }], EPISODES];
    const h1 = elements(await page()).find((el) => el.type === "h1")!;
    expect(said(h1)).toBe(ts.seasonN(2));
  });

  describe("an episode row", () => {
    it("shows the number, the state of the video, the length and the full title", async () => {
      const [first] = rows(await page());
      const text = said(first);
      expect(text).toContain("E1");
      expect(text).toContain(ru.adminUi.ready);
      // 125 seconds, as a clock.
      expect(text).toContain("2:05");
      expect(text).toContain(LONG_TITLE);
      expect(text).toContain("How it started.");
    });

    it("lets a long title wrap instead of cutting it off", async () => {
      // The title used to share ~200px with three controls and ellipsize:
      // «One Night Changed Everyth…».
      const [first] = rows(await page());
      const titleLink = ofType(first, Link).find((l) => said(l) === LONG_TITLE)!;
      expect(classOf(titleLink)).toContain("break-words");
      expect(classOf(titleLink)).not.toContain("truncate");
    });

    it("opens the episode from the title — the whole row — and from «Изменить»", async () => {
      const [first] = rows(await page());
      const links = ofType(first, Link);
      const titleLink = links.find((l) => said(l) === LONG_TITLE)!;
      expect(titleLink.props.href).toBe(`${SEASON_HREF}/episodes/ep-1`);
      // Its ::after covers the row.
      expect(classOf(titleLink)).toContain("after:absolute");

      const edit = links.find((l) => said(l) === ts.edit)!;
      expect(edit.props.href).toBe(`${SEASON_HREF}/episodes/ep-1`);
      // Five rows, five identical "Edit" — each is named after its episode.
      expect(edit.props["aria-label"]).toBe(ts.episodeLinkAria(1, LONG_TITLE));
    });

    it("tells 'transcoding' from 'no video yet' — both rows are `processing` in the database", async () => {
      const [, second, third] = rows(await page());
      expect(said(second)).toContain(ru.adminUi.processing);
      expect(said(second)).not.toContain(ru.adminUi.noVideo);
      expect(said(third)).toContain(ru.adminUi.noVideo);
      expect(said(third)).not.toContain(ru.adminUi.processing);
    });

    it("shows the quality the site serves a ready video at — and none for a video not served (#542)", async () => {
      h.results = [
        [SHOW],
        [SEASON],
        [
          { ...EPISODES[0], muxResolutionTier: "2160p" },
          { ...EPISODES[0], id: "ep-1b", number: 4, muxResolutionTier: null },
          EPISODES[1],
        ],
      ];
      const [fourK, unknown, transcoding] = rows(await page());
      expect(said(fourK)).toContain("4K");
      expect(said(unknown)).toContain(ru.adminUi.qualityUnknown);
      expect(said(transcoding)).not.toContain(ru.adminUi.qualityUnknown);
      expect(said(transcoding)).not.toContain("4K");
    });

    it("marks a new version in flight on a live episode's row — next to its «Готово» (#542)", async () => {
      h.results = [
        [SHOW],
        [SEASON],
        [
          { ...EPISODES[0], muxPendingUploadId: "u", muxPendingAssetId: "b" },
          { ...EPISODES[0], id: "ep-1b", number: 4, muxPendingAssetId: "b" },
          { ...EPISODES[0], id: "ep-1c", number: 5 },
        ],
      ];
      const [processing, failed, plain] = rows(await page());
      expect(said(processing)).toContain(ru.adminUi.replacementProcessing);
      expect(said(processing)).toContain(ru.adminUi.ready);
      expect(said(failed)).toContain(ru.adminUi.replacementFailed);
      expect(said(plain)).not.toContain(ru.adminUi.replacementProcessing);
      expect(said(plain)).not.toContain(ru.adminUi.replacementFailed);
    });

    it("shows no length for an episode whose video is not ready", async () => {
      const [, second] = rows(await page());
      expect(said(second)).not.toMatch(/\d:\d\d/);
    });

    it("marks a branch with its parent's number, or as a bare branch when the parent is elsewhere", async () => {
      const all = rows(await page());
      expect(said(all[3])).toContain(ru.fork.branchOfBadge(2));
      expect(said(all[3])).toContain(ru.adminUi.error);
      expect(said(all[4])).toContain(ru.fork.branchBadge);
      expect(said(all[4])).not.toContain(ru.fork.branchOfBadge(2));
      // A regular episode carries no branch mark.
      expect(said(all[0])).not.toContain(ru.fork.branchBadge);
    });

    it("draws the frame of a ready video, and the number where there is none", async () => {
      const all = rows(await page());
      const img = elements(all[0]).find((el) => el.type === "img")!;
      expect(img.props.src).toBe("https://image.example/pb-1/thumbnail.jpg");
      expect(elements(all[2]).some((el) => el.type === "img")).toBe(false);
    });

    it("falls back to the number when the frame cannot be signed", async () => {
      h.thumbFails = true;
      const [first] = rows(await page());
      expect(elements(first).some((el) => el.type === "img")).toBe(false);
      expect(said(first)).toContain("E1");
    });

    it("hands the access select its tier, a name, and the action bound to THIS episode", async () => {
      const all = rows(await page());
      const select = ofType(all[0], EpisodeAccessSelect)[0];
      expect(select.props.value).toBe("free");
      expect(select.props.label).toBe(ru.accessSelect.rowAria(1));
      expect(select.props.onChange).toEqual({
        action: "updateEpisodeAccess",
        boundArgs: ["ep-1", SEASON_ID, SHOW_ID],
      });
      expect(ofType(all[1], EpisodeAccessSelect)[0].props.value).toBe("subscriber");
    });

    it("keeps Delete at the far end, behind a dialog that names the episode and what goes with it", async () => {
      const [first] = rows(await page());
      // The controls, in the order they sit in the row.
      const controls = elements(first).filter(
        (el) =>
          el.type === EpisodeAccessSelect ||
          el.type === ConfirmDeleteButton ||
          (el.type === Link && said(el) === ts.edit),
      );
      expect(controls.map((el) => el.type)).toEqual([
        EpisodeAccessSelect,
        Link,
        ConfirmDeleteButton,
      ]);

      const confirm = controls[2];
      expect(confirm.props.title).toBe(ts.deleteEpisodeTitle(1));
      expect(confirm.props.message).toBe(ts.deleteEpisodeConfirm(1, LONG_TITLE));
      expect(confirm.props.message).toContain(LONG_TITLE);
      // What the delete takes with it, and what it leaves.
      expect(confirm.props.message).toMatch(/прогресс просмотра/u);
      expect(confirm.props.message).toMatch(/Видеофайл в Mux останется/u);
    });

    it("tells the delete of a fork parent that its branches — in any season — become listed episodes", async () => {
      // The fourth select: branches of this season's episodes, wherever stored.
      h.results = [
        [SHOW],
        [SEASON],
        EPISODES,
        [
          { id: "b-1", branchOfEpisodeId: "ep-2" },
          { id: "b-elsewhere", branchOfEpisodeId: "ep-2" },
        ],
      ];
      const all = rows(await page());
      const parent = ofType(all[1], ConfirmDeleteButton)[0];
      expect(parent.props.message).toBe(ts.deleteEpisodeConfirm(2, "Second", 2));
      expect(parent.props.message).toContain(
        "У эпизода 2 ветки: развилка исчезнет, а ветки станут обычными эпизодами и появятся в списке эпизодов на сайте.",
      );
      // An episode with no branches says nothing about them.
      const plain = ofType(all[0], ConfirmDeleteButton)[0];
      expect(plain.props.message).toBe(ts.deleteEpisodeConfirm(1, LONG_TITLE));
      expect(plain.props.message).not.toMatch(/ветк/u);
    });

    it("deletes in place: the form is bound to the row's ids and told to STAY", async () => {
      // A redirect would remount the page and wipe the add-episode form.
      const all = rows(await page());
      const form = ofType(all[3], TypedActionForm)[0];
      expect(form.props.action).toEqual({
        action: "deleteEpisode",
        boundArgs: ["b-1", SEASON_ID, SHOW_ID, "stay"],
      });
    });
  });

  it("says once, above the list, that the access select saves at once — and what each tier means", async () => {
    const text = said(await page());
    expect(text).toContain(ts.accessHint);
    expect(text).toContain(ru.accessSelect.whoCanWatchHint);
    expect(text.split(ts.accessHint)).toHaveLength(2);
  });

  describe("the add-episode form", () => {
    it("starts at the next free number — past the numbered episodes, not up at the branches", async () => {
      const form = ofType(await page(), AddEpisodeForm)[0];
      // 1, 2, 3 are numbered; 901 and 902 are branches.
      expect(form.props.nextNumber).toBe(4);
      expect(form.props.branchFloor).toBe(900);
    });

    it("is bound to this season of this show", async () => {
      const form = ofType(await page(), AddEpisodeForm)[0];
      expect(form.props.action).toEqual({
        action: "createEpisode",
        boundArgs: [SEASON_ID, SHOW_ID],
      });
    });
  });

  describe("an empty season", () => {
    beforeEach(() => {
      h.results = [[SHOW], [SEASON], []];
    });

    it("says what is missing and where to add it — no list, no access note", async () => {
      const tree = await page();
      const text = said(tree);
      expect(text).toContain(ts.emptyEpisodesTitle);
      expect(text).toContain(ts.emptyEpisodesHint);
      expect(rows(tree)).toHaveLength(0);
      expect(text).not.toContain(ts.accessHint);
    });

    it("starts the first episode at 1", async () => {
      expect(ofType(await page(), AddEpisodeForm)[0].props.nextNumber).toBe(1);
    });
  });

  describe("the season's own number and title", () => {
    const seasonForm = (tree: ReactNode) =>
      ofType(tree, TypedActionForm).find(
        (f) => (f.props.action as { action: string }).action === "updateSeason",
      )!;

    it("can be edited: a form bound to (season, show) that says «Сохранено»", async () => {
      // Until this form existed a typo in a season title could only be
      // fixed by deleting the season with all its episodes.
      const form = seasonForm(await page());
      expect(form.props.action).toEqual({
        action: "updateSeason",
        boundArgs: [SEASON_ID, SHOW_ID],
      });
      expect(form.props.savedLabel).toBe(ru.formSubmit.saved);
      // An edit form keeps what was just saved.
      expect(form.props.resetOnSuccess).toBeUndefined();
    });

    it("starts from the stored values and bounds the number", async () => {
      const inputs = ofType(seasonForm(await page()), Input);
      const number = inputs.find((i) => i.props.name === "number")!;
      const title = inputs.find((i) => i.props.name === "title")!;
      expect(number.props.defaultValue).toBe(2);
      expect(number.props.min).toBe(1);
      expect(number.props.max).toBe(9999);
      expect(number.props.required).toBe(true);
      expect(title.props.defaultValue).toBe("Second act");
    });

    it("leaves the title empty for a season that has none", async () => {
      h.results = [[SHOW], [{ ...SEASON, title: null }], EPISODES];
      const title = ofType(seasonForm(await page()), Input).find(
        (i) => i.props.name === "title",
      )!;
      expect(title.props.defaultValue).toBe("");
    });

    it("says what the title and the number change on the site", async () => {
      expect(said(await page())).toContain(ts.editHint);
    });
  });
});
