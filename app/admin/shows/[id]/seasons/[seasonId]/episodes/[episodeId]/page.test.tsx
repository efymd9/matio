import Link from "next/link";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ru } from "@/lib/i18n/admin-dictionaries";

// The episode page (#512). The tree is expanded the way the RSC renderer
// would and inspected: where the header leads (the trail, previous / next,
// the site), what the video panel is told about the row, and what each form
// is bound to.
const h = vi.hoisted(() => ({
  results: [] as unknown[][],
  selects: 0,
  pointedAt: false,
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
vi.mock("@/lib/branching-db", () => ({
  isChoiceTarget: async () => h.pointedAt,
}));
// Queue-driven: the n-th select resolves to the n-th queued result — show,
// season, episode, then the other episodes of the show and the saved
// choices.
vi.mock("@/db", () => ({
  db: {
    select: () => {
      const index = h.selects++;
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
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
    [
      "createMuxUpload",
      "deleteEpisode",
      "discardPendingVersion",
      "markEpisodeReprocessing",
      "reconcilePendingVersion",
      "updateEpisode",
      "upsertEpisodeChoices",
    ].map((name) => [name, action(name)]),
  );
});

import { AccessFormSelect } from "@/components/admin/access-select";
import { ConfirmDeleteButton } from "@/components/admin/confirm-delete-button";
import { ForkPanel } from "@/components/admin/fork-panel";
import { FormSubmitButton } from "@/components/admin/form-submit-button";
import { IntroRangeFields } from "@/components/admin/intro-range-fields";
import { TypedActionForm } from "@/components/admin/typed-action-form";
import { UploadWidget } from "@/components/admin/upload-widget";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { elements, expandTree, texts } from "@/lib/test-support/server-tree";
import EditEpisodePage, { generateMetadata } from "./page";

const te = ru.episode;

const SHOW_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const SEASON_ID = "9b2d7c1a-5e6f-4a3b-8c9d-0e1f2a3b4c5d";
const OTHER_SEASON = "5c6d7e8f-1a2b-4c3d-9e8f-7a6b5c4d3e2f";
const EP1 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const EP2 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const EP3 = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const BRANCH = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4b";
const SEASON_HREF = `/admin/shows/${SHOW_ID}/seasons/${SEASON_ID}`;

const SHOW = { id: SHOW_ID, title: "Test Show", slug: "test-show", status: "published" };
const SEASON = { id: SEASON_ID, showId: SHOW_ID, number: 1, title: null };

type Row = Record<string, unknown>;

// The episode under edit: E2, ready, on a published show.
const EPISODE: Row = {
  id: EP2,
  number: 2,
  title: "Second",
  description: "What happened next.",
  durationSeconds: 125,
  muxAssetId: "asset-2",
  muxPlaybackId: "pb-2",
  muxPlaybackPolicy: "signed",
  muxPendingUploadId: null,
  muxPendingAssetId: null,
  muxResolutionTier: "2160p",
  status: "ready",
  access: "member",
  introStartSeconds: 5,
  introEndSeconds: 60,
  branchOfEpisodeId: null,
  forkPromptEn: "Kiss or hug?",
  forkPromptEs: "¿Beso o abrazo?",
  forkWindowSeconds: 12,
};

const other = (id: string, number: number, extra: Row = {}): Row => ({
  id,
  seasonId: SEASON_ID,
  number,
  title: `Episode ${number}`,
  status: "ready",
  branchOfEpisodeId: null,
  ...extra,
});

// Everything else in the show, as the query returns it: season order, then
// number. One row sits in ANOTHER season.
const OTHERS: Row[] = [
  other(EP1, 1),
  other(EP3, 3),
  other(BRANCH, 901, { title: "Kiss", branchOfEpisodeId: EP2 }),
  other("7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d", 1, { seasonId: OTHER_SEASON, title: "S2 opener" }),
];

const CHOICES: Row[] = [
  { toEpisodeId: BRANCH, labelEn: "Kiss", labelEs: "Beso", isDefault: true },
];

// Client components stay as elements: their props are what the page decides.
const STOP = new Set<unknown>([
  Link,
  Input,
  Textarea,
  AccessFormSelect,
  ConfirmDeleteButton,
  ForkPanel,
  FormSubmitButton,
  IntroRangeFields,
  TypedActionForm,
  UploadWidget,
]);

type Params = { id: string; seasonId: string; episodeId: string };

async function page(params: Partial<Params> = {}) {
  return expandTree(
    EditEpisodePage({
      params: Promise.resolve({ id: SHOW_ID, seasonId: SEASON_ID, episodeId: EP2, ...params }),
    }),
    STOP,
  );
}

function queue({
  show = SHOW,
  episode = EPISODE,
  others = OTHERS,
  choices = CHOICES,
}: { show?: Row; episode?: Row; others?: Row[]; choices?: Row[] } = {}) {
  h.results = [[show], [SEASON], [episode], others, choices];
}

const ofType = (tree: ReactNode, type: unknown) =>
  elements(tree).filter((el) => el.type === type);
// No separator: `E{n}` is two text nodes, and must read "E2".
const said = (node: ReactNode) => texts(node).join("");
const links = (tree: ReactNode) =>
  ofType(tree, Link).map((l) => ({ text: said(l), href: l.props.href, rel: l.props.rel }));
const onSiteLink = (tree: ReactNode) =>
  elements(tree).find((el) => el.type === "a" && el.props.target === "_blank");
const formFor = (tree: ReactNode, action: string) =>
  ofType(tree, TypedActionForm).find(
    (f) => (f.props.action as { action: string }).action === action,
  );

beforeEach(() => {
  h.selects = 0;
  h.pointedAt = false;
  h.thumbFails = false;
  queue();
});

describe("/admin/shows/[id]/seasons/[seasonId]/episodes/[episodeId]", () => {
  it("titles the tab from the dictionary", async () => {
    expect(await generateMetadata()).toEqual({ title: ru.pageTitle.episode });
  });

  it.each([
    ["the show id", { id: "nope" }],
    ["the season id", { seasonId: "9b2d7c1a-5e6f" }],
    ["the episode id", { episodeId: `${EP2}x` }],
  ])("answers the admin 404 for a malformed %s, before any read", async (_label, params) => {
    // `uuid = 'garbage'` is a 22P02 in Postgres: the error page with a
    // digest where a 404 is meant.
    await expect(page(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.selects).toBe(0);
  });

  it("answers 404 for an episode that is not in this season", async () => {
    h.results = [[SHOW], [SEASON], []];
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("answers 404 when the show or the season does not exist — and reads no further", async () => {
    h.results = [[]];
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.selects).toBe(1);

    h.selects = 0;
    h.results = [[SHOW], []];
    await expect(page()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.selects).toBe(2);
  });

  describe("the header", () => {
    it("leads back through Shows, the show and the season", async () => {
      const all = links(await page());
      expect(all).toContainEqual({ text: ru.nav.shows, href: "/admin", rel: undefined });
      expect(all).toContainEqual({
        text: "Test Show",
        href: `/admin/shows/${SHOW_ID}`,
        rel: undefined,
      });
      expect(all).toContainEqual({
        text: ru.season.seasonN(1),
        href: SEASON_HREF,
        rel: undefined,
      });
    });

    it("links the previous and the next episode of the season's numbered run", async () => {
      const all = links(await page());
      expect(all).toContainEqual({
        text: te.neighbourLabel(1),
        href: `${SEASON_HREF}/episodes/${EP1}`,
        rel: "prev",
      });
      expect(all).toContainEqual({
        text: te.neighbourLabel(3),
        href: `${SEASON_HREF}/episodes/${EP3}`,
        rel: "next",
      });
    });

    it("never leads to a branch, nor into another season", async () => {
      // From the last numbered episode: 901 sorts after it and S2 has an
      // episode 1 — neither is "next".
      queue({
        episode: { ...EPISODE, id: EP3, number: 3 },
        others: [other(EP1, 1), other(EP2, 2), ...OTHERS.slice(2)],
      });
      const all = links(await page({ episodeId: EP3 }));
      expect(all.filter((l) => l.rel === "next")).toEqual([]);
      expect(all.filter((l) => l.rel === "prev")).toEqual([
        {
          text: te.neighbourLabel(2),
          href: `${SEASON_HREF}/episodes/${EP2}`,
          rel: "prev",
        },
      ]);
    });

    it("gives a branch its parent's neighbours", async () => {
      queue({
        episode: { ...EPISODE, id: BRANCH, number: 901, branchOfEpisodeId: EP2 },
        others: [other(EP1, 1), other(EP2, 2), other(EP3, 3)],
        choices: [],
      });
      const all = links(await page({ episodeId: BRANCH }));
      expect(all.find((l) => l.rel === "prev")?.href).toBe(`${SEASON_HREF}/episodes/${EP1}`);
      expect(all.find((l) => l.rel === "next")?.href).toBe(`${SEASON_HREF}/episodes/${EP3}`);
    });

    it("draws no previous / next for the only episode of a season", async () => {
      queue({ others: [], choices: [] });
      const tree = await page();
      expect(elements(tree).some((el) => el.props["aria-label"] === te.neighboursAria)).toBe(
        false,
      );
    });

    it("marks a branch with its parent's number", async () => {
      queue({
        episode: { ...EPISODE, id: BRANCH, number: 901, branchOfEpisodeId: EP2 },
        others: [other(EP1, 1), other(EP2, 2), other(EP3, 3)],
        choices: [],
      });
      expect(said(await page({ episodeId: BRANCH }))).toContain(ru.fork.branchOfBadge(2));
    });

    it("marks a branch whose parent is gone as a bare branch", async () => {
      queue({
        episode: { ...EPISODE, branchOfEpisodeId: "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3cff" },
      });
      const text = said(await page());
      expect(text).toContain(ru.fork.branchBadge);
      expect(text).not.toContain(ru.fork.branchOfBadge(2));
    });
  });

  describe("«Открыть на сайте»", () => {
    it("opens the player on this very episode — for a ready episode of a published show", async () => {
      const link = onSiteLink(await page())!;
      expect(link.props.href).toBe(`/watch/test-show?ep=${EP2}`);
      expect(link.props.rel).toBe("noopener noreferrer");
      expect(said(link)).toContain(ru.showEdit.viewOnSite);
      // Opens in a new tab — said to a screen reader too.
      expect(said(link)).toContain(ru.showEdit.newTabHint);
    });

    it("is not offered for a draft show — and the page says why", async () => {
      queue({ show: { ...SHOW, status: "draft" } });
      const tree = await page();
      expect(onSiteLink(tree)).toBeUndefined();
      expect(said(tree)).toContain(te.notOnSiteDraft);
    });

    it("is not offered while the video is not ready — and the page says why", async () => {
      queue({ episode: { ...EPISODE, status: "processing", muxPlaybackId: null } });
      const tree = await page();
      expect(onSiteLink(tree)).toBeUndefined();
      expect(said(tree)).toContain(te.notOnSiteNoVideo);
      expect(said(tree)).not.toContain(te.notOnSiteDraft);
    });

    it("says nothing of the kind when the link is there", async () => {
      const text = said(await page());
      expect(text).not.toContain(te.notOnSiteDraft);
      expect(text).not.toContain(te.notOnSiteNoVideo);
    });
  });

  describe("the video panel", () => {
    it("comes first — before the details form", async () => {
      const order = elements(await page())
        .filter((el) => el.type === UploadWidget || el.type === TypedActionForm)
        .map((el) => el.type);
      expect(order[0]).toBe(UploadWidget);
    });

    it("tells the uploader the row's status AND its asset — only together do they mean anything", async () => {
      const widget = ofType(await page(), UploadWidget)[0];
      expect(widget.props.episodeStatus).toBe("ready");
      expect(widget.props.assetId).toBe("asset-2");
      // Published show, ready video: replacing it takes it off the site.
      expect(widget.props.liveOnSite).toBe(true);
    });

    it("binds all four video actions to this episode", async () => {
      const widget = ofType(await page(), UploadWidget)[0];
      expect(widget.props.createUpload).toEqual({
        action: "createMuxUpload",
        boundArgs: [EP2],
      });
      expect(widget.props.markReprocessing).toEqual({
        action: "markEpisodeReprocessing",
        boundArgs: [EP2],
      });
      expect(widget.props.discardAction).toEqual({
        action: "discardPendingVersion",
        boundArgs: [EP2],
      });
      expect(widget.props.reconcileAction).toEqual({
        action: "reconcilePendingVersion",
        boundArgs: [EP2],
      });
    });

    it("tells the uploader the replacement in flight and the live length (#542)", async () => {
      queue({
        episode: { ...EPISODE, muxPendingUploadId: "up-9", muxPendingAssetId: "b9" },
      });
      const widget = ofType(await page(), UploadWidget)[0];
      expect(widget.props).toMatchObject({
        pendingUploadId: "up-9",
        pendingAssetId: "b9",
        durationSeconds: 125,
      });
    });

    it("says the quality the site serves the video at — 4K for a 2160p asset", async () => {
      const text = said(await page());
      expect(text).toContain(ru.adminUi.qualityLabel);
      expect(text).toContain("4K");
      expect(text).not.toContain(ru.adminUi.qualityUnknownHint);
    });

    it("an asset readied before the quality was recorded: «нет данных», with why", async () => {
      queue({ episode: { ...EPISODE, muxResolutionTier: null } });
      const text = said(await page());
      expect(text).toContain(ru.adminUi.qualityUnknown);
      expect(text).toContain(ru.adminUi.qualityUnknownHint);
    });

    it("no quality line for a video the site does not serve", async () => {
      queue({
        episode: { ...EPISODE, status: "processing", muxPlaybackId: null, muxResolutionTier: null },
      });
      expect(said(await page())).not.toContain(ru.adminUi.qualityLabel);
    });

    it.each([
      ["started", { muxPendingUploadId: "u" }, ru.adminUi.replacementUploading],
      ["processing", { muxPendingUploadId: "u", muxPendingAssetId: "b" }, ru.adminUi.replacementProcessing],
      ["failed", { muxPendingAssetId: "b" }, ru.adminUi.replacementFailed],
    ])("marks a new version %s in the header — next to the live video's «Готово»", async (_l, pending, label) => {
      queue({ episode: { ...EPISODE, ...pending } });
      const text = said(await page());
      expect(text).toContain(label);
      expect(text).toContain(ru.adminUi.ready);
    });

    it("says nothing of a new version when none is in flight", async () => {
      const text = said(await page());
      for (const label of [
        ru.adminUi.replacementUploading,
        ru.adminUi.replacementProcessing,
        ru.adminUi.replacementFailed,
      ]) {
        expect(text).not.toContain(label);
      }
    });

    it("does not call a draft show's episode live", async () => {
      queue({ show: { ...SHOW, status: "draft" } });
      expect(ofType(await page(), UploadWidget)[0].props.liveOnSite).toBe(false);
    });

    it("is «Заменить видео» once there is a video, with its frame and its length", async () => {
      const tree = await page();
      const text = said(tree);
      expect(text).toContain(te.replaceVideo);
      expect(text).not.toContain(te.uploadVideo);
      expect(text).toContain("2:05");
      const img = elements(tree).find((el) => el.type === "img")!;
      expect(img.props.src).toBe("https://image.example/pb-2/thumbnail.jpg");
    });

    it("for an episode that never had a video: «Загрузить видео», «Нет видео», no length", async () => {
      // status is `processing` here too — the column's default.
      queue({
        episode: {
          ...EPISODE,
          status: "processing",
          muxAssetId: null,
          muxPlaybackId: null,
          durationSeconds: null,
        },
      });
      const tree = await page();
      const text = said(tree);
      expect(text).toContain(te.uploadVideo);
      expect(text).not.toContain(te.replaceVideo);
      expect(text).toContain(te.noVideo);
      expect(text).not.toContain(ru.adminUi.processing);
      // The length reads as a dash, not as "0:00".
      const cells = elements(tree).filter((el) => el.type === "dd").map(said);
      expect(cells).toContain("—");
      const widget = ofType(tree, UploadWidget)[0];
      expect(widget.props.assetId).toBeNull();
      // Nothing technical to show yet.
      expect(text).not.toContain(te.techDetails);
    });

    it("for a transcoding episode: the amber state and «Кадра пока нет», not «Нет видео»", async () => {
      queue({
        episode: {
          ...EPISODE,
          status: "processing",
          muxAssetId: "asset-new",
          muxPlaybackId: null,
          durationSeconds: null,
        },
      });
      const text = said(await page());
      expect(text).toContain(ru.adminUi.processing);
      expect(text).toContain(te.noPreviewYet);
      expect(text).not.toContain(te.noVideo);
      expect(text).toContain(te.replaceVideo);
    });

    it("keeps the Mux ids out of the way, under «Технические данные»", async () => {
      const tree = await page();
      const details = elements(tree).find((el) => el.type === "details")!;
      expect(said(details)).toContain(te.techDetails);
      expect(said(details)).toContain("asset-2");
      expect(said(details)).toContain("pb-2");
    });

    it("draws the number when the frame cannot be signed", async () => {
      h.thumbFails = true;
      const tree = await page();
      expect(elements(tree).some((el) => el.type === "img")).toBe(false);
      expect(said(tree)).toContain("E2");
    });
  });

  describe("the details form", () => {
    it("is bound to (episode, season, show) and says «Сохранено» after a save", async () => {
      // It used to say nothing: the only sign of a save was the spinner
      // stopping.
      const form = formFor(await page(), "updateEpisode")!;
      expect(form.props.action).toEqual({
        action: "updateEpisode",
        boundArgs: [EP2, SEASON_ID, SHOW_ID],
      });
      expect(form.props.savedLabel).toBe(ru.formSubmit.saved);
    });

    it("starts from the stored values and bounds the number", async () => {
      const form = formFor(await page(), "updateEpisode")!;
      const inputs = ofType(form, Input);
      const number = inputs.find((i) => i.props.name === "number")!;
      expect(number.props.defaultValue).toBe(2);
      expect(number.props.max).toBe(9999);
      expect(inputs.find((i) => i.props.name === "title")!.props.defaultValue).toBe("Second");
      expect(ofType(form, Textarea)[0].props.defaultValue).toBe("What happened next.");
    });

    it("names the access select by its label and starts it at the stored tier", async () => {
      const form = formFor(await page(), "updateEpisode")!;
      const select = ofType(form, AccessFormSelect)[0];
      expect(select.props.defaultValue).toBe("member");
      expect(select.props.name).toBe("access");
      const label = elements(form).find((el) => el.props.htmlFor === select.props.id);
      expect(said(label)).toContain(ru.accessSelect.whoCanWatch);
    });

    it("hands the skip-intro fields the markers and the video's length", async () => {
      const fields = ofType(await page(), IntroRangeFields)[0];
      expect(fields.props).toMatchObject({
        defaultStart: 5,
        defaultEnd: 60,
        durationSeconds: 125,
      });
    });
  });

  describe("the branching panel", () => {
    it("gets ONE action, bound to (episode, season, show)", async () => {
      const panel = ofType(await page(), ForkPanel)[0];
      expect(panel.props.episodeId).toBe(EP2);
      expect(panel.props.action).toEqual({
        action: "upsertEpisodeChoices",
        boundArgs: [EP2, SEASON_ID, SHOW_ID],
      });
    });

    it("gets the saved fork and every OTHER episode of the show as candidates", async () => {
      const panel = ofType(await page(), ForkPanel)[0];
      expect(panel.props.values).toEqual({
        branchOfEpisodeId: null,
        forkPromptEn: "Kiss or hug?",
        forkPromptEs: "¿Beso o abrazo?",
        forkWindowSeconds: 12,
        choices: CHOICES,
      });
      const options = panel.props.options as Row[];
      expect(options.map((o) => o.id)).toEqual(OTHERS.map((o) => o.id));
      expect(options[2]).toEqual({
        id: BRANCH,
        number: 901,
        title: "Kiss",
        status: "ready",
        branchOfEpisodeId: EP2,
      });
    });

    it("hands over empty strings for a question that was never set", async () => {
      queue({ episode: { ...EPISODE, forkPromptEn: null, forkPromptEs: null }, choices: [] });
      const panel = ofType(await page(), ForkPanel)[0];
      expect(panel.props.values).toMatchObject({ forkPromptEn: "", forkPromptEs: "" });
    });
  });

  describe("the danger zone", () => {
    it("deletes and leaves for the season list, behind a dialog that names the episode", async () => {
      const tree = await page();
      const form = formFor(tree, "deleteEpisode")!;
      expect(form.props.action).toEqual({
        action: "deleteEpisode",
        boundArgs: [EP2, SEASON_ID, SHOW_ID, "season"],
      });
      const confirm = ofType(form, ConfirmDeleteButton)[0];
      expect(confirm.props.title).toBe(te.deleteTitle(2));
      // E2 is a fork parent with one branch (BRANCH, E901).
      expect(confirm.props.message).toBe(te.deleteConfirm(2, "Second", 1));
      expect(confirm.props.message).toMatch(/прогресс просмотра/u);
      // The panel itself says what goes and what stays.
      expect(said(tree)).toContain(te.deleteDescription(1));
    });

    it("says that the fork goes and its branches become listed episodes", async () => {
      const tree = await page();
      const confirm = ofType(formFor(tree, "deleteEpisode")!, ConfirmDeleteButton)[0];
      const branchNote =
        "У эпизода 1 ветка: развилка исчезнет, а ветка станет обычным эпизодом и появится в списке эпизодов на сайте.";
      expect(confirm.props.message).toContain(branchNote);
      expect(said(tree)).toContain(branchNote);
    });

    it("says nothing about branches for an episode that has none", async () => {
      queue({ others: OTHERS.filter((o) => o.id !== BRANCH), choices: [] });
      const tree = await page();
      const confirm = ofType(formFor(tree, "deleteEpisode")!, ConfirmDeleteButton)[0];
      expect(confirm.props.message).toBe(te.deleteConfirm(2, "Second"));
      expect(confirm.props.message).not.toMatch(/ветк/u);
      expect(said(tree)).toContain(te.deleteDescription());
      expect(said(tree)).not.toMatch(/ветка станет/u);
    });

    it("offers no delete for an episode some choice leads to — and says what to do first", async () => {
      h.pointedAt = true;
      const tree = await page();
      expect(formFor(tree, "deleteEpisode")).toBeUndefined();
      expect(ofType(tree, ConfirmDeleteButton)).toHaveLength(0);
      expect(said(tree)).toContain(ru.fork.deleteBlockedByChoices);
    });
  });
});
