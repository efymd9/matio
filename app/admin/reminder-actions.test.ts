import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The reminder dispatch re-verifies the announced episode server-side
// before a single address is claimed. What is pinned here is that
// verification — the WHERE it issues and the typed refusal it answers — for
// the one case #143 adds: a branch episode. Its ?ep= deep link lands on
// episode 1, so an email announcing "S1E901" would be a dead link in every
// inbox; the picker hides branches and this is the belt-and-braces.
const h = vi.hoisted(() => ({
  target: [] as unknown[],
  where: [] as unknown[],
  claims: 0,
  // What each claim UPDATE … RETURNING hands back, in order; [] once empty.
  batches: [] as Array<Array<{ id: string; email: string }>>,
  sent: vi.fn(),
}));

vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/resend", () => ({
  resendConfigured: () => true,
  getResend: () => ({ batch: { send: h.sent } }),
  emailFrom: () => "Matio <updates@example.test>",
  emailReplyTo: () => "contact@example.test",
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
// The footer links are HMAC-signed with a server secret — beside the point
// here, and never a real address in a test.
vi.mock("@/lib/email-unsubscribe", () => ({
  unsubscribeUrls: () => ({
    page: "https://matio.example/unsubscribe?e=x&t=y",
    oneClick: "https://matio.example/api/email/unsubscribe?e=x&t=y",
  }),
}));
vi.mock("@/db", () => ({
  db: {
    select: () => {
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: (clause: unknown) => {
          h.where.push(clause);
          return chain;
        },
        orderBy: () => chain,
        // Awaited for the verification row; `.for("update")` on the claim's
        // subquery, which the update mock below never inspects.
        limit: () =>
          Object.assign(Promise.resolve(h.target), { for: () => "claim-subquery" }),
      };
      return chain;
    },
    // The claim UPDATE … RETURNING — must never be reached for a refused
    // episode.
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => {
            h.claims += 1;
            return h.batches.shift() ?? [];
          },
        }),
      }),
    }),
  },
}));
vi.mock("@/db/schema", () => ({
  episodes: {
    id: "episodes.id",
    number: "episodes.number",
    title: "episodes.title",
    description: "episodes.description",
    durationSeconds: "episodes.duration_seconds",
    access: "episodes.access",
    muxPlaybackId: "episodes.mux_playback_id",
    muxPlaybackPolicy: "episodes.mux_playback_policy",
    seasonId: "episodes.season_id",
    status: "episodes.status",
    branchOfEpisodeId: "episodes.branch_of_episode_id",
  },
  seasons: { id: "seasons.id", showId: "seasons.show_id", number: "seasons.number" },
  shows: {
    id: "shows.id",
    title: "shows.title",
    slug: "shows.slug",
    genre: "shows.genre",
    status: "shows.status",
    deletedAt: "shows.deleted_at",
  },
  showReminders: {
    id: "show_reminders.id",
    showId: "show_reminders.show_id",
    notifiedAt: "show_reminders.notified_at",
    createdAt: "show_reminders.created_at",
    email: "show_reminders.email",
  },
}));
vi.mock("drizzle-orm", () => ({
  and: (...clauses: unknown[]) => clauses,
  asc: () => undefined,
  eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
  inArray: () => undefined,
  isNull: (column: unknown) => ({ isNull: column }),
}));

import { episodes, shows } from "@/db/schema";
import { sendShowReminders } from "./reminder-actions";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

beforeEach(() => {
  h.target = [];
  h.where = [];
  h.claims = 0;
  h.batches = [];
  h.sent.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sendShowReminders — episode verification", () => {
  it("refuses a branch id with episode_invalid and claims nothing", async () => {
    // The verification query yields no row for a branch (the filter lives
    // in its WHERE), so the action stops before the first claim or send.
    const result = await sendShowReminders(
      { status: "idle" },
      form({ showId: "show-1", episodeId: "b-901" }),
    );
    expect(result).toEqual({ status: "error", code: "episode_invalid", sent: 0 });
    expect(h.claims).toBe(0);
    expect(h.sent).not.toHaveBeenCalled();

    const [clause] = h.where as unknown[][];
    expect(clause).toContainEqual({ eq: [episodes.id, "b-901"] });
    expect(clause).toContainEqual({ eq: [episodes.status, "ready"] });
    expect(clause).toContainEqual({ isNull: episodes.branchOfEpisodeId });
    expect(clause).toContainEqual({ eq: [shows.status, "published"] });
  });

  it("refuses a blank form the same way", async () => {
    const result = await sendShowReminders({ status: "idle" }, form({ showId: "show-1" }));
    expect(result).toEqual({ status: "error", code: "episode_invalid", sent: 0 });
    expect(h.where).toEqual([]);
  });
});

// #513 — the CTA said "Watch now — free" on every send, a promise from the
// free pivot that paid mode made false for a subscribers-only episode. The
// action reads the announced episode's tier and the payments mode and the
// email says "free" only when watching costs nothing. The REAL renderer runs
// here, so what is pinned is the text that would reach the inbox.
describe("sendShowReminders — the CTA says free only when it is", () => {
  const target = (access: "free" | "member" | "subscriber") => ({
    episodeNumber: 3,
    episodeTitle: "The Storm Breaks",
    episodeDescription: null,
    episodeDuration: 754,
    episodeAccess: access,
    muxPlaybackId: null,
    muxPlaybackPolicy: null,
    seasonNumber: 1,
    showTitle: "Thunder Lady",
    showSlug: "thunder-lady",
    showGenre: ["drama"],
  });

  async function sendOne(access: "free" | "member" | "subscriber") {
    h.target = [target(access)];
    h.batches = [[{ id: "row-1", email: "viewer@example.test" }]];
    h.sent.mockResolvedValue({ data: { data: [{ id: "msg-1" }] }, error: null });
    const result = await sendShowReminders(
      { status: "idle" },
      form({ showId: "show-1", episodeId: "ep-3" }),
    );
    expect(result).toEqual({ status: "ok", sent: 1 });
    const [payload] = h.sent.mock.calls[0] as [Array<{ html: string; text: string }>];
    return payload[0];
  }

  it("paid mode, a subscribers-only episode: plain «Watch now», no «free» anywhere", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");

    const { html, text } = await sendOne("subscriber");

    expect(html).toContain("&nbsp;&nbsp;Watch now</a>");
    expect(text).toContain("Watch now: https://");
    for (const body of [html, text]) expect(body).not.toMatch(/\bfree\b/i);
  });

  it("paid mode, a free or an account-only episode: «Watch now — free»", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", "1");

    for (const access of ["free", "member"] as const) {
      h.sent.mockReset();
      const { html, text } = await sendOne(access);
      expect(html, access).toContain("Watch now — free");
      expect(text, access).toContain("Watch now — free: https://");
    }
  });

  it("payments off: every episode is free of charge, as the email has always said", async () => {
    vi.stubEnv("PAYMENTS_ENABLED", undefined);
    vi.stubEnv("REQUIRE_SIGNUP", "1");

    const { html, text } = await sendOne("subscriber");

    expect(html).toContain("Watch now — free");
    expect(text).toContain("Watch now — free: https://");
  });
});
