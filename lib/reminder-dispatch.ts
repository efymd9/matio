// How many reminder emails one "send" may dispatch (#512). UNIVERSAL: the
// send action enforces these numbers and the admin panel quotes them in its
// confirmation, so the two cannot disagree. They live here, not next to the
// action, because a "use server" file may export nothing but async
// functions.

/** Resend's batch API cap. Batches go out sequentially — the default API
 *  rate limit (5 req/s) is nowhere near a concern at that cadence. */
export const REMINDER_BATCH_SIZE = 100;

/** Loop safety backstop: 50 batches, far above both the plausible backlog
 *  and the free-plan daily cap. Hitting it means something is wrong, not
 *  that more sending is needed. */
export const REMINDER_MAX_BATCHES = 50;

/** The most one click can send: 5,000 emails. */
export const REMINDER_MAX_PER_SEND = REMINDER_BATCH_SIZE * REMINDER_MAX_BATCHES;

/** What one send will do with a backlog of `pending` addresses: how many
 *  get the email now and how many stay waiting for the next click. */
export function planReminderSend(pending: number): {
  sending: number;
  left: number;
} {
  const backlog = Math.max(0, Math.floor(pending));
  const sending = Math.min(backlog, REMINDER_MAX_PER_SEND);
  return { sending, left: backlog - sending };
}
