"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { episodes, seasons, showReminders, shows } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { unsubscribeUrls } from "@/lib/email-unsubscribe";
import { isFreeOfCharge } from "@/lib/episode-access";
import { paymentsEnabled, signupRequired } from "@/lib/free-mode";
import { muxThumbnailUrl } from "@/lib/mux-token";
import { redactEmails } from "@/lib/observability";
import {
  REMINDER_BATCH_SIZE,
  REMINDER_MAX_BATCHES,
} from "@/lib/reminder-dispatch";
import { renderShowReminderEmail } from "@/lib/reminder-email";
import {
  emailFrom,
  emailReplyTo,
  getResend,
  resendConfigured,
} from "@/lib/resend";

// "Notify waiting viewers" — dispatches the show_reminders backlog for a
// show through Resend, announcing one specific (ready) episode. Typed
// result state instead of throw-to-boundary because the panel reports
// success/failure inline (same reasoning as links/actions.ts).
export type SendRemindersState =
  | { status: "idle" }
  // `rejected`: addresses the mail service refused (per-item rejects of a
  // permissive batch). Their rows stay stamped as notified — see below — so
  // without this number the panel would report them as neither sent nor
  // waiting, and the admin would never learn they exist (#512).
  | { status: "ok"; sent: number; rejected: number }
  | {
      status: "error";
      code:
        | "not_configured"
        | "episode_invalid"
        | "no_pending"
        | "send_failed"
        | "unknown";
      // Emails already dispatched before the failure — a partial send is
      // real information the admin needs ("173 went out, then Resend
      // errored"), not something to hide behind a bare error.
      sent: number;
      rejected: number;
    };

// The batch size and the batch cap live in lib/reminder-dispatch.ts — the
// panel's confirmation quotes the same numbers.
const BATCH_SIZE = REMINDER_BATCH_SIZE;
const MAX_BATCHES = REMINDER_MAX_BATCHES;

export async function sendShowReminders(
  _prev: SendRemindersState,
  formData: FormData,
): Promise<SendRemindersState> {
  await requireAdmin();

  // Declared OUTSIDE the try (#512): a throw after some batches went out
  // (the next claim failing, a render error) used to answer `sent: 0` with
  // a stale page — the admin saw "something went wrong" while emails had
  // in fact been delivered. The catch now reports what really happened and
  // refreshes the counts.
  const showId = String(formData.get("showId") ?? "");
  const episodeId = String(formData.get("episodeId") ?? "");
  let sent = 0;
  let rejected = 0;

  try {
    if (!showId || !episodeId) {
      return { status: "error", code: "episode_invalid", sent, rejected };
    }

    if (!resendConfigured()) {
      return { status: "error", code: "not_configured", sent, rejected };
    }

    // Re-verify the whole chain server-side: the episode must belong to
    // this show, be ready to stream, and the show must be publicly
    // reachable — we're about to put a link to it in people's inboxes.
    const [target] = await db
      .select({
        episodeNumber: episodes.number,
        episodeTitle: episodes.title,
        episodeDescription: episodes.description,
        episodeDuration: episodes.durationSeconds,
        episodeAccess: episodes.access,
        muxPlaybackId: episodes.muxPlaybackId,
        muxPlaybackPolicy: episodes.muxPlaybackPolicy,
        seasonNumber: seasons.number,
        showTitle: shows.title,
        showSlug: shows.slug,
        showGenre: shows.genre,
      })
      .from(episodes)
      .innerJoin(seasons, eq(episodes.seasonId, seasons.id))
      .innerJoin(shows, eq(seasons.showId, shows.id))
      .where(
        and(
          eq(episodes.id, episodeId),
          eq(seasons.showId, showId),
          eq(episodes.status, "ready"),
          // A branch (#143) is reachable only through a fork choice — its
          // ?ep= deep link lands on episode 1, so it is never announced.
          isNull(episodes.branchOfEpisodeId),
          eq(shows.status, "published"),
          isNull(shows.deletedAt),
        ),
      )
      .limit(1);
    if (!target) {
      return { status: "error", code: "episode_invalid", sent, rejected };
    }

    const origin = process.env.NEXT_PUBLIC_APP_URL ?? "https://matio.tv";
    // Deep link straight to the announced episode (?ep= takes the episode
    // id — same param SignupWall uses). UTM triple is normalizeUtm-clean
    // so the attribution pipeline can segment email-driven sessions.
    const watchUrl = `${origin}/watch/${target.showSlug}?ep=${episodeId}&utm_source=email&utm_medium=email&utm_campaign=show-reminder`;

    // Hero still: signed Mux thumbnail at the design's 2× size. Long TTL
    // because mail-client image proxies fetch on open, potentially days
    // after send — a frame still is acceptable exposure for that window
    // (the 1h ceiling in CLAUDE.md governs PLAYBACK tokens, not stills).
    const heroImageUrl = target.muxPlaybackId
      ? muxThumbnailUrl(target.muxPlaybackId, target.muxPlaybackPolicy, {
          width: 1200,
          height: 680,
          ttlSeconds: 90 * 24 * 60 * 60,
        })
      : null;

    // The CTA may say "free" only when the episode costs nothing (#513) —
    // the payments mode as the watch page reads it, once per send.
    const freeOfCharge = isFreeOfCharge(target.episodeAccess, {
      paymentsOn: paymentsEnabled(),
      signupGate: signupRequired(),
    });

    for (let i = 0; i < MAX_BATCHES; i++) {
      // Claim-then-send: stamp notified_at BEFORE dispatching so a crash
      // mid-send can't double-email anyone; a failed batch reverts its
      // claim below. FOR UPDATE SKIP LOCKED makes concurrent clicks (two
      // admin tabs) claim disjoint rows instead of double-sending.
      const batch = await db
        .update(showReminders)
        .set({ notifiedAt: new Date() })
        .where(
          inArray(
            showReminders.id,
            db
              .select({ id: showReminders.id })
              .from(showReminders)
              .where(
                and(
                  eq(showReminders.showId, showId),
                  isNull(showReminders.notifiedAt),
                ),
              )
              .orderBy(asc(showReminders.createdAt))
              .limit(BATCH_SIZE)
              .for("update", { skipLocked: true }),
          ),
        )
        .returning({
          id: showReminders.id,
          email: showReminders.email,
        });

      if (batch.length === 0) {
        // Nothing was claimed at all (i === 0) — as opposed to a backlog
        // that drained after earlier batches, even one whose every address
        // was rejected.
        if (i === 0) {
          return { status: "error", code: "no_pending", sent, rejected };
        }
        break;
      }

      const payload = batch.map((row) => {
        const { page, oneClick } = unsubscribeUrls(row.email);
        const rendered = renderShowReminderEmail({
          showTitle: target.showTitle,
          seasonNumber: target.seasonNumber,
          episodeNumber: target.episodeNumber,
          episodeTitle: target.episodeTitle,
          genre: target.showGenre,
          durationSeconds: target.episodeDuration,
          logline: target.episodeDescription,
          heroImageUrl,
          watchUrl,
          unsubscribePageUrl: page,
          siteUrl: origin,
          freeOfCharge,
        });
        return {
          from: emailFrom(),
          to: [row.email],
          replyTo: emailReplyTo(),
          subject: rendered.subject,
          html: rendered.html,
          text: rendered.text,
          // RFC 8058 one-click unsubscribe — Gmail/Yahoo bulk-sender
          // requirement; the POST target authenticates via HMAC token.
          headers: {
            "List-Unsubscribe": `<${oneClick}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        };
      });

      // Deterministic idempotency key over the SORTED claimed-row-id set:
      // an identical retry (same rows, any RETURNING order — Postgres
      // doesn't guarantee one) reuses the key, so a "failed" batch that
      // Resend actually accepted dedupes server-side for 24h; a retry
      // whose composition changed (new signup, unsubscribe) mints a NEW
      // key instead of 409-wedging on invalid_idempotent_request.
      // Remaining accepted edge: accepted-but-response-lost + composition
      // change before retry double-delivers the overlap — a duplicate
      // email is less harm than falsely marking rows sent.
      const claimDigest = crypto
        .createHash("sha256")
        .update(
          batch
            .map((b) => b.id)
            .sort()
            .join(","),
        )
        .digest("hex")
        .slice(0, 40);
      // Permissive validation: one Resend-rejected address fails only its
      // own item (reported in data.errors) instead of the whole batch —
      // strict mode would re-wedge the backlog on every retry.
      const { data, error } = await getResend().batch.send(payload, {
        idempotencyKey: `show-reminder/${episodeId}/${claimDigest}`,
        batchValidation: "permissive",
      });

      if (error) {
        // Un-claim so the rows stay owed an email. If THIS write also
        // fails the rows read as sent-but-weren't — hence the loud log
        // with the exact ids for manual repair.
        const ids = batch.map((b) => b.id);
        try {
          await db
            .update(showReminders)
            .set({ notifiedAt: null })
            .where(inArray(showReminders.id, ids));
        } catch (revertErr) {
          console.error(
            "[reminders] failed to un-claim after send error; rows stamped notified but NOT emailed:",
            ids,
            revertErr,
          );
        }
        // Resend's error text can quote the address it refused — an email in
        // a log line violates the privacy rule, so it ships redacted.
        console.error(
          `[reminders] batch send failed for show ${showId}:`,
          error.name,
          redactEmails(error.message),
        );
        revalidatePath(`/admin/shows/${showId}`);
        return { status: "error", code: "send_failed", sent, rejected };
      }

      // Per-item rejects (invalid address etc.): deliberately keep those
      // rows STAMPED — un-claiming a permanently-bad address would wedge
      // every future send. Logged with row ids for manual repair. The reject
      // text typically names the refused address, so it goes through the
      // same email redaction the Sentry scrubbers use — the row id is how
      // the admin finds the subscriber, never the address itself.
      const itemErrors = data?.errors ?? [];
      if (itemErrors.length > 0) {
        console.error(
          `[reminders] ${itemErrors.length} item(s) rejected in batch for show ${showId}:`,
          itemErrors.map((e) => ({
            rowId: batch[e.index]?.id,
            index: e.index,
            message: redactEmails(e.message),
          })),
        );
      }
      sent += batch.length - itemErrors.length;
      rejected += itemErrors.length;
    }

    revalidatePath(`/admin/shows/${showId}`);
    return { status: "ok", sent, rejected };
  } catch (err) {
    console.error("[reminders] sendShowReminders failed:", err);
    // Batches that went out before the throw stay out: refresh the page's
    // counts so the panel does not offer the same addresses again.
    if (showId) revalidatePath(`/admin/shows/${showId}`);
    return { status: "error", code: "unknown", sent, rejected };
  }
}
