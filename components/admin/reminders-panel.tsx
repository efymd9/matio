"use client";

import { startTransition, useActionState, useId, useRef, useState } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { SendRemindersState } from "@/app/admin/reminder-actions";
import { Spinner, adminButton } from "@/components/admin/ui";
import { useAdminT } from "@/lib/i18n/admin-client";
import { planReminderSend } from "@/lib/reminder-dispatch";

// Body of the "Episode reminders" panel on the admin show page. The panel
// shell (kicker/title/badge) is server-rendered by the page; this client
// island owns the episode picker, the send button with its confirmation,
// and the inline result.
//
// One press can put an email in thousands of inboxes and cannot be taken
// back, so the confirmation says exactly WHAT goes out — the show, the
// episode, the number of addresses (#512). It used to say only "send to N
// addresses?", with the episode in a select beside it.
//
// `action` arrives as a prop (the page passes sendShowReminders): the panel
// imports the action's TYPE only, so it renders in a story or a test without
// pulling the server module in.
export function RemindersPanel({
  action,
  showId,
  showTitle,
  isPublished,
  configured,
  pendingCount,
  sentCount,
  episodes,
}: {
  action: (
    prev: SendRemindersState,
    formData: FormData,
  ) => Promise<SendRemindersState>;
  showId: string;
  showTitle: string;
  isPublished: boolean;
  configured: boolean;
  /** Addresses still waiting. Always the page's own fresh number: a send
   *  revalidates the page, and the new count arrives WITH the action's
   *  result — subtracting `state.sent` from it counted the sent rows twice. */
  pendingCount: number;
  sentCount: number;
  episodes: { id: string; label: string }[];
}) {
  const t = useAdminT();
  const tr = t.reminders;
  const selectId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState<SendRemindersState, FormData>(
    action,
    { status: "idle" },
  );
  const [open, setOpen] = useState(false);
  // Controlled, so the confirmation can name the episode. The newest ready
  // episode is the default; if the picked one disappears after a
  // revalidation the first one stands in.
  const [pickedId, setPickedId] = useState(episodes[0]?.id ?? "");
  const episode = episodes.find((e) => e.id === pickedId) ?? episodes[0];

  const errorCopy: Record<
    Extract<SendRemindersState, { status: "error" }>["code"],
    string
  > = {
    not_configured: tr.notConfigured,
    episode_invalid: tr.errorEpisodeInvalid,
    no_pending: tr.errorNoPending,
    send_failed: tr.errorSendFailed,
    unknown: tr.errorUnknown,
  };

  const plan = planReminderSend(pendingCount);

  let hint: string | null = null;
  if (!configured) hint = tr.notConfigured;
  else if (!isPublished) hint = tr.publishFirst;
  else if (!episode) hint = tr.noEpisodes;
  // Nothing left to send — also right after a send that emptied the queue,
  // where the form used to stay and offer "send to 0 addresses".
  else if (plan.sending === 0) {
    hint = state.status === "ok" ? tr.allSent : tr.noPending;
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-cream/70">{tr.description}</p>

      {hint || !episode ? (
        <p className="text-sm text-cream/65">{hint}</p>
      ) : (
        <form
          ref={formRef}
          // Dispatched by hand, like every typed admin form: a <form action>
          // would have React reset the fields when the action returns.
          onSubmit={(e) => {
            e.preventDefault();
            const formData = new FormData(e.currentTarget);
            startTransition(() => formAction(formData));
          }}
          aria-busy={pending}
          className="space-y-3"
        >
          <input type="hidden" name="showId" value={showId} />
          <div className="space-y-1.5">
            <label
              htmlFor={selectId}
              className="block text-sm font-medium text-cream/85"
            >
              {tr.episodeLabel}
            </label>
            {/* Native <select>: a short list in a plain form does not
                justify the client Select, and it reads its options aloud
                on every platform. */}
            <select
              id={selectId}
              name="episodeId"
              required
              value={episode.id}
              onChange={(e) => setPickedId(e.target.value)}
              disabled={pending}
              className="h-10 w-full max-w-md rounded-lg border border-white/15 bg-black/40 px-3 text-sm font-semibold text-cream/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 disabled:opacity-60"
            >
              {episodes.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {ep.label}
                </option>
              ))}
            </select>
          </div>

          <p className="text-sm text-cream/75">
            {tr.summary({ count: plan.sending, episode: episode.label })}
            {plan.left > 0 ? ` ${tr.capNote(plan.sending, plan.left)}` : null}
          </p>

          <AlertDialog.Root open={open} onOpenChange={setOpen}>
            <AlertDialog.Trigger
              disabled={pending}
              aria-busy={pending}
              className={adminButton({ variant: "primary" })}
            >
              {pending ? (
                <>
                  <Spinner />
                  {tr.sendPending}
                </>
              ) : (
                tr.sendCta
              )}
            </AlertDialog.Trigger>
            <AlertDialog.Portal>
              <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
              {/* scheme-dark: the portal renders outside the admin shell
                  and does not inherit its color-scheme. */}
              <AlertDialog.Popup className="scheme-dark fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[min(92vw,460px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-white/10 bg-espresso-2 p-6 shadow-dialog outline-none">
                <AlertDialog.Title className="text-base font-bold tracking-tight text-cream">
                  {tr.confirmTitle}
                </AlertDialog.Title>
                <AlertDialog.Description className="mt-2 whitespace-pre-line text-sm leading-relaxed text-cream/75">
                  {tr.confirmSend({
                    count: plan.sending,
                    episode: episode.label,
                    show: showTitle,
                  })}
                </AlertDialog.Description>
                <div className="mt-6 flex flex-wrap justify-end gap-2">
                  <AlertDialog.Close
                    className={adminButton({ variant: "secondary" })}
                  >
                    {t.confirm.cancel}
                  </AlertDialog.Close>
                  <button
                    type="button"
                    className={adminButton({ variant: "primary" })}
                    onClick={() => {
                      setOpen(false);
                      // The dialog is portaled out of the form, so a
                      // type="submit" button here would submit nothing.
                      formRef.current?.requestSubmit();
                    }}
                  >
                    {tr.confirmCta}
                  </button>
                </div>
              </AlertDialog.Popup>
            </AlertDialog.Portal>
          </AlertDialog.Root>
        </form>
      )}

      {state.status === "error" ? (
        <p
          role="alert"
          className="rounded-lg border border-admin-red/30 bg-admin-red/[0.08] px-3 py-2 text-sm text-admin-red"
        >
          {errorCopy[state.code]}
          {/* A failure after some batches went out is a PARTIAL send: say
              what did go, and what the mail service refused. */}
          {state.sent > 0 ? ` ${tr.sentOk(state.sent)}` : null}
          {state.rejected > 0 ? ` ${tr.rejected(state.rejected)}` : null}
        </p>
      ) : null}
      {state.status === "ok" ? (
        <p
          role="status"
          className="rounded-lg border border-admin-green/30 bg-admin-green/[0.08] px-3 py-2 text-sm text-admin-green"
        >
          {tr.sentOk(state.sent)}
          {state.rejected > 0 ? ` ${tr.rejected(state.rejected)}` : null}
        </p>
      ) : null}

      {sentCount > 0 ? (
        <p className="text-xs text-cream/60">{tr.sentSoFar(sentCount)}</p>
      ) : null}
    </div>
  );
}
