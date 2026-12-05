import { beforeEach, describe, expect, it, vi } from "vitest";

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
  // What each successive claim (UPDATE … RETURNING) hands back; a claim
  // past the end of the queue returns no rows. An Error in the queue makes
  // that claim throw.
  batches: [] as Array<unknown[] | Error>,
  revalidated: [] as string[],
  configured: true,
  sent: vi.fn(),
}));

vi.mock("@/lib/admin", () => ({ requireAdmin: async () => ({ id: "admin-1" }) }));
vi.mock("@/lib/resend", () => ({
  resendConfigured: () => h.configured,
  getResend: () => ({ batch: { send: h.sent } }),
  emailFrom: () => "Matio <updates@example.test>",
  emailReplyTo: () => "contact@example.test",
}));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => {
    h.revalidated.push(path);
  },
}));
// The dispatch's collaborators that need secrets or a renderer: neither is
// the subject here.
vi.mock("@/lib/email-unsubscribe", () => ({
  unsubscribeUrls: () => ({
    page: "https://example.test/unsubscribe",
    oneClick: "https://example.test/api/email/unsubscribe",
  }),
}));
vi.mock("@/lib/reminder-email", () => ({
  renderShowReminderEmail: () => ({ subject: "s", html: "<p>h</p>", text: "t" }),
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
        // Awaited directly by the episode check; the claim's subquery goes
        // on to `.for("update", …)` and is only ever passed to inArray.
        limit: () =>
          Object.assign(Promise.resolve(h.target), { for: () => undefined }),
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
            const next = h.batches.shift();
            if (next instanceof Error) throw next;
            return next ?? [];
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
  h.revalidated = [];
  h.configured = true;
  h.sent.mockReset();
});

describe("sendShowReminders — episode verification", () => {
  it("refuses a branch id with episode_invalid and claims nothing", async () => {
    // The verification query yields no row for a branch (the filter lives
    // in its WHERE), so the action stops before the first claim or send.
    const result = await sendShowReminders(
      { status: "idle" },
      form({ showId: "show-1", episodeId: "b-901" }),
    );
    expect(result).toEqual({
      status: "error",
      code: "episode_invalid",
      sent: 0,
      rejected: 0,
    });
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
    expect(result).toEqual({
      status: "error",
      code: "episode_invalid",
      sent: 0,
      rejected: 0,
    });
    expect(h.where).toEqual([]);
  });
});

// What the panel is told after a send (#512): how many went out, how many
// the mail service refused, and — when the send dies half-way — what had
// already gone. Fixture addresses are obviously fake.
describe("sendShowReminders — what the result reports", () => {
  const TARGET = {
    episodeNumber: 5,
    episodeTitle: "Test episode",
    episodeDescription: null,
    episodeDuration: 600,
    muxPlaybackId: null,
    muxPlaybackPolicy: "signed",
    seasonNumber: 1,
    showTitle: "Test show",
    showSlug: "test-show",
    showGenre: [],
  };
  const FORM = { showId: "show-1", episodeId: "ep-5" };
  const row = (n: number) => ({ id: `rem-${n}`, email: `viewer${n}@example.invalid` });
  const accepted = { data: { data: [], errors: [] }, error: null };

  it("counts what was sent and what the mail service rejected, across batches", async () => {
    h.target = [TARGET];
    h.batches = [[row(1), row(2), row(3)], [row(4), row(5)]];
    h.sent
      .mockResolvedValueOnce({
        data: { data: [], errors: [{ index: 1, message: "invalid address" }] },
        error: null,
      })
      .mockResolvedValueOnce(accepted);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    // 5 rows claimed, 1 refused: 4 emails went out.
    expect(result).toEqual({ status: "ok", sent: 4, rejected: 1 });
    expect(h.sent).toHaveBeenCalledTimes(2);
    expect(h.revalidated).toEqual(["/admin/shows/show-1"]);
    logged.mockRestore();
  });

  it("a batch whose every address was rejected is a finished send, not 'nobody is waiting'", async () => {
    h.target = [TARGET];
    h.batches = [[row(1), row(2)]];
    h.sent.mockResolvedValueOnce({
      data: {
        data: [],
        errors: [
          { index: 0, message: "invalid address" },
          { index: 1, message: "invalid address" },
        ],
      },
      error: null,
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    expect(result).toEqual({ status: "ok", sent: 0, rejected: 2 });
    logged.mockRestore();
  });

  it("answers not_configured, and touches no row, while the mail service is not connected", async () => {
    h.configured = false;
    h.target = [TARGET];
    h.batches = [[row(1)]];

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    expect(result).toEqual({
      status: "error",
      code: "not_configured",
      sent: 0,
      rejected: 0,
    });
    expect(h.claims).toBe(0);
    expect(h.sent).not.toHaveBeenCalled();
  });

  it("answers no_pending only when the very first claim finds nobody", async () => {
    h.target = [TARGET];
    h.batches = [];

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    expect(result).toEqual({ status: "error", code: "no_pending", sent: 0, rejected: 0 });
    expect(h.sent).not.toHaveBeenCalled();
  });

  it("a throw after a batch went out reports that batch and refreshes the counts", async () => {
    // Batch 1 is delivered; the claim for batch 2 fails (a dropped
    // connection). The result used to be `unknown` with sent: 0 and a stale
    // page — while two emails had in fact gone out.
    h.target = [TARGET];
    h.batches = [[row(1), row(2)], new Error("connection reset")];
    h.sent.mockResolvedValueOnce(accepted);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    expect(result).toEqual({ status: "error", code: "unknown", sent: 2, rejected: 0 });
    expect(h.revalidated).toEqual(["/admin/shows/show-1"]);
    logged.mockRestore();
  });

  it("a failed batch send keeps the earlier batches in the result", async () => {
    h.target = [TARGET];
    h.batches = [[row(1), row(2), row(3)], [row(4)]];
    h.sent
      .mockResolvedValueOnce({
        data: { data: [], errors: [{ index: 0, message: "invalid address" }] },
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { name: "application_error", message: "upstream failed" },
      });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await sendShowReminders({ status: "idle" }, form(FORM));

    expect(result).toEqual({
      status: "error",
      code: "send_failed",
      sent: 2,
      rejected: 1,
    });
    logged.mockRestore();
  });
});
