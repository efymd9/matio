# Gotchas

Version-specific traps and surprises that bit us during the build. Read this **before** touching any of the integrations — your training data is probably wrong on at least one of these. See also [services](./services.md) for setup, [architecture](./architecture.md) for why decisions were made.

## Next.js 16

### proxy.ts, not middleware.ts

Next 16 deprecated the `middleware.ts` file convention in favor of `proxy.ts`. The Clerk function name (`clerkMiddleware`) is unchanged — only the file name. Dev server logs a deprecation warning if you use `middleware.ts`. Per-request execution profile: `proxy.ts` runs on Node by default (vs the old Edge-only middleware).

### async `params` and `searchParams`

Dynamic-route props are Promises in Next 15+:

```ts
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ resume?: string }>;
}) {
  const { slug } = await params;
  const { resume } = await searchParams;
  ...
}
```

### Cookie rules

- Server Components can **read** cookies via `cookies()` from `next/headers`.
- Server Components **cannot set** cookies.
- To set on first request: do it in `proxy.ts` (`response.cookies.set(...)` on `NextResponse.next()`), in a Route Handler, or in a Server Action (these all return responses that the runtime applies cookies on).

This is why `trial_session` is issued by `/api/playback-token` (a Route Handler), not by the watch server component. It used to be set in `proxy.ts` on every `/watch/*` hit, but doing it there mints cookies for slugs that may not resolve to a real published show and starts the 60s clock before the user ever presses play — so we moved the mint into the token route, which already verifies show + episode state.

### tsconfig `jsx` flips on first build

Next 16 mandates `jsx: react-jsx` and silently rewrites tsconfig on first build. Don't fight it — commit the change.

### Route groups don't affect URLs

`app/(public)/page.tsx` and `app/page.tsx` both resolve to `/`. The `(group)` is purely organizational — sharing a layout or signaling intent. Having both = build error.

### `revalidateTag` requires 2 args now

Next 16 changed the signature:

```ts
// before (Next 15 and earlier)
revalidateTag("catalog");

// after (Next 16+) — TS error "Expected 2 arguments, but got 1" otherwise
revalidateTag("catalog", "default");           // a profile name — stale-while-revalidate
revalidateTag("catalog", { expire: 0 });       // what bustCatalog uses (#512)
```

The second arg says **how long stale content may still be served** after the tag is marked stale (Next 16.4.2 docs, `revalidateTag` → "Revalidation Behavior"); only the profile's `expire` is read. A profile name is therefore NOT a no-op: with `"default"` the next read is handed the OLD entry while a refresh runs behind it. `bustCatalog` (`app/admin/actions.ts`) used `"default"` until #512 — the home page hid it, because every caller also runs `revalidatePath("/")`, but `/sitemap.xml`, `/llms.txt`, `/ideas` and the truncated-slug redirects read the same cache entry and could answer once with a show that had just been unpublished. It now passes `{ expire: 0 }`: stale content is never served, the next read is a cache miss. The newer `updateTag(tag)` (single arg, server-action only, read-your-own-writes) is the modern path but only works with the `'use cache'` directive, which needs `cacheComponents: true`.

### `cacheComponents: true` is incompatible with explicit `runtime` / `dynamic` exports

Enabling Cache Components fails the build for any route that has:

```
Route segment config "runtime" is not compatible with `nextConfig.cacheComponents`. Please remove it.
```

Hits every `export const runtime = "nodejs";` in `app/api/webhooks/*` and any `export const dynamic = "force-dynamic";` on a page. Migrating means letting Next infer runtime + dynamic from the API surface — `cookies()`, `auth()`, `fetch({ cache: 'no-store' })` etc. all flag a route dynamic automatically. Not a one-line flag flip — schedule the migration deliberately.

### `'use cache'` needs the experimental opt-in

`'use cache'` + `cacheTag` + `cacheLife` are exported from `next/cache` in 16.x stable, but trying to use the directive in a function body without `cacheComponents: true` in `next.config.ts` builds-but-errors at runtime. See above for what enabling it then breaks.

### Server Action / RSC error messages are redacted in production

An `Error` thrown from a Server Action (or during an RSC render) reaches the client in production as the generic *"An error occurred in the Server Components render. The specific message is omitted in production builds…"* plus a `digest` — **never your `error.message`**. Two consequences:

- Any client `catch` that displays `err.message` shows the useless generic text in prod, even though it shows the real message in dev (the admin upload widget did exactly this until #512 — `createMuxUpload` and `markEpisodeReprocessing` now return typed results, and the widget always shows its own localized copy, with the digest only under «Технические детали»). If the admin needs to *act* on the error, **return** a structured `{ error: string }` from the action instead of throwing — returned values aren't redacted.
- The real message only exists server-side. Find it in Vercel runtime logs (filter `level=error` around the timestamp; the log line contains the full message even when a viewer truncates it — full-text search still matches the hidden part). This is how the Mux "Free plan is limited to 10 assets" 400 behind a generic toast was diagnosed (2026-06-03).

## React 19 form actions

### `<form action={fn}>` resets every uncontrolled field when the action completes — including error returns

React 19 schedules an **unconditional** `form.reset()` (`requestFormReset`) the
moment a function form action is dispatched — a `useActionState` dispatch
included. It fires whether the action succeeds or returns a validation-error
state, reverting every uncontrolled input/select/checkbox to its
`defaultValue`. For a create form that means the user's typed values are wiped
right as the inline error renders (verified empirically against react-dom
19.2.6: `startHostTransition` wraps the action as
`requestFormReset(formFiber); return action(formData)`).

The fix used by every admin form with fields to lose (since #512; a
field-less delete form keeps `action`) — the show / actor forms,
`TypedActionForm`, the add-episode form, the fork panel, the reminders panel
and the tracked-link form (`components/admin/link-form.tsx`, where the reset
also snapped the controlled selects back to their first option): don't pass
the dispatch as `action`. Submit manually — no reset is scheduled on this path:

```tsx
const [state, formAction, pending] = useActionState(action, { status: "idle" });
<form onSubmit={(e) => {
  e.preventDefault();
  const formData = new FormData(e.currentTarget);
  startTransition(() => formAction(formData));
}}>
```

Native constraint validation (`required`, `pattern`) still runs before the
submit event fires. Two knock-ons: `useFormStatus` reads nothing on this path
(there is no form action) — take `pending` from `useActionState`'s third slot
instead; and progressive enhancement (no-JS submit) is lost, which is fine for
the admin panel.

Related: `required` alone accepts a whitespace-only value, while our server
actions `trim()` before validating — pair it with `pattern=".*\S.*"` on
must-not-be-blank text inputs or the server sees `""` where the browser saw a
"filled" field.

## React 19 hooks rules

`eslint-config-next@16` ships `eslint-plugin-react-hooks@5+`, which adds two rules that flag patterns that were idiomatic in React 18 and earlier. Both fail the Vercel build by default (Next runs ESLint during `next build`).

### `react-hooks/set-state-in-effect` — no synchronous setState in an effect body

This fails:
```ts
useEffect(() => {
  setX(initial);   // ← flagged: cascading render
  doAsync().then((v) => setX(v));
}, [dep]);
```

The reset is treated as "synchronous setState in an effect body" — React 19 wants the body of an effect to either sync with an external system or call setState only from a callback (event handler, fetch resolver, etc.). The classic "reset state when a prop changes" use case has to be expressed a different way.

Three fixes, in order of preference:

1. **Key-based remount on a child component.** Lift the resettable state into a child and pass a `key` that changes when you want the reset. Mount/unmount handles the reset, no setState-in-effect needed. This is what `components/watch/player.tsx` does — outer `Player` owns selection state, inner `EpisodePlayback` is `key={current.id}` and owns per-episode state.

2. **Move setState into a callback.** If the value is fetched, set it only inside the `.then()`/`onSuccess` — the rule fires on synchronous-in-body, not on callbacks.

3. **Derive state from props during render.** If the "state" is actually a function of props, drop it from state entirely and compute during render or via `useMemo`.

### Refs during render

```ts
if (paywall) {
  const lastPos = lastSavedRef.current;   // ← flagged
  return <Paywall resumeSeconds={lastPos} />;
}
```

Reading (or writing) `ref.current` during render breaks React 19's component-update invariant. Fix: keep the ref for fast access inside callbacks (intervals, event handlers, effects), but mirror the value to state for anything render needs. `EpisodePlayback` does both — `lastSavedRef` is used inside the 10s save interval (allowed), `lastSaved` state is what the paywall branch reads.

### `useSyncExternalStore` for SSR-safe "client only" flags

The setMounted pattern is flagged by `set-state-in-effect`:
```ts
const [mounted, setMounted] = useState(false);
useEffect(() => setMounted(true), []);   // ← flagged
```

Replace with `useSyncExternalStore`, which has a separate server snapshot:
```ts
const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

const mounted = useSyncExternalStore(
  subscribe,
  getClientSnapshot,
  getServerSnapshot,
);
```

Both `EpisodesOverlay` and `UpNextOverlay` use this for their portal-target check (`document.body` doesn't exist during SSR).

## Clerk 7 changes

### `<Show>` replaced `<SignedIn>` / `<SignedOut>`

The old conditional render components are gone. Use:
```tsx
import { Show } from "@clerk/nextjs";

<Show when="signed-in">  <UserButton />  </Show>
<Show when="signed-out"> <SignInButton /> </Show>
```
`Show` is an async server component.

### `verifyWebhook` from `/webhooks`

```ts
import { verifyWebhook } from "@clerk/nextjs/webhooks";   // not /server
const evt = await verifyWebhook(req);                     // throws on bad sig
```

Picks up `CLERK_WEBHOOK_SIGNING_SECRET` automatically. Request type is `NextRequest` (not plain `Request`) — `RequestLike` from Clerk needs the Next-specific `cookies`/`nextUrl`/`page` props.

### `redirectToSignIn({ returnBackUrl })`

Param is `returnBackUrl`, not `returnUrl`. Clerk preserves the original URL and pushes the user back after auth.

### Keyless mode is local-only

If `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is empty in dev, Clerk auto-creates a "keyless" instance and writes its keys to `.clerk/.tmp/keyless.json`. Convenient for local dev but **fails in production** with `Missing publishableKey`.

### user.created webhook race

Clerk fires `user.created` asynchronously after signup completes. There's a window — typically tens to hundreds of milliseconds — where Clerk thinks the user is signed in but our `users` mirror hasn't been written yet. Anything that does a `users` lookup keyed on the Clerk userId can crash in that window.

The classic example: a fresh signup goes straight from Clerk's hosted signup → `/subscribe` → clicks Subscribe → `startCheckout` looks up the `users` row and throws "Local user row missing" before the webhook has landed.

Fix: anywhere a missing mirror would block the flow, use `getOrSyncCurrentUser()` from `lib/admin.ts` instead of a raw query. It reads the row, and if it's missing, upserts from Clerk's `currentUser()` (idempotent with the webhook via `onConflictDoNothing`).

### `onConflictDoNothing({ target: users.id })` does not absorb `users_email_unique`

`ON CONFLICT (id) DO NOTHING` swallows a conflict on the arbiter index only; a row under ANOTHER Clerk id holding the same address still raises 23505 on `users_email_unique` (Sentry JAVASCRIPT-NEXTJS-14, #380). It happens when an account was deleted at Clerk without our erasure (the prod endpoint is not subscribed to `user.deleted`) or changed its address there (`user.updated` is not mirrored), and someone signs up with that address. Both mirror writers — the `user.created` webhook and `getOrSyncCurrentUser` — go through `lib/user-mirror.ts:mirrorClerkUser`, which asks Clerk about the holder's id and only then erases (404 — as a LATE erasure, `eraseUser(…, { addressReassignedAt })`: the address is the new account's now, so no Stripe customer search by it and address-matched rows only from before the new account), corrects (alive, address changed) or reports (anything else). Never write a third `insert(users)` for a Clerk account outside it; tell this conflict apart with `isUniqueViolation(e, "users_email_unique")` (`lib/db-errors.ts` — postgres-js names the constraint as `constraint_name` on the wrapped cause), never `e.code`.

### Signal-based `useSignIn` — and never gate its `setState` on effect cleanup

`useSignIn` from `@clerk/nextjs` (v7) returns the NEW signal-based surface — `{ signIn, errors, fetchStatus }` — not the legacy `{ isLoaded, signIn, setActive }` (that one moved to `@clerk/nextjs/legacy`). Ticket sign-in is `await signIn.ticket({ ticket })` then `await signIn.finalize()` (promotes the completed sign-in to the active session); both return `{ error }` instead of throwing.

The trap that cost us the `/welcome` auto sign-in: **the `signIn` object identity changes when clerk-js finishes loading** (pre-load it's a method-queuing proxy; post-load it's the real resource), so an effect depending on `[signIn]` re-runs — and its cleanup fires — at exactly the moment the queued `ticket()` call resolves. The classic `let cancelled = true`-in-cleanup pattern therefore discards the result on the NORMAL cold-load path and strands the UI forever (dev StrictMode hits it deterministically too). Fix: guard one-shot execution with a `useRef`, call `setState` unconditionally (React no-ops setState on unmounted components), and don't use a cancellation flag at all. See `components/welcome/ticket-sign-in.tsx`.

### `createUser({ skipPasswordRequirement })` + find-or-create race

`clerkClient().users.createUser({ emailAddress: [email], skipPasswordRequirement: true })` creates a passwordless account (email-code becomes the only credential — the instance must have email-code **sign-in** enabled or the account is unreachable). Find-or-create must be race-safe: two concurrent webhook deliveries can both pass the `getUserList({ emailAddress })` lookup, and the loser's `createUser` rejects on the duplicate identifier — catch, re-lookup, and only rethrow if the user genuinely isn't there. See `lib/guest-checkout.ts:ensureClerkUser`.

### "Send Example" test payload has no email → return 200, not 400

Clerk's dashboard **Webhooks → Testing → Send Example** `user.created` ships a sample user with an empty `email_addresses` array. The handler requires an email (`users.email` is NOT NULL), so it used to return 400 — which (a) made Clerk **retry the example endlessly** and (b) showed the dashboard test as failed even when the signing secret was correct, sending you on a wild goose chase. Fixed: `app/api/webhooks/clerk/route.ts` now logs a warning and returns **200** for any emailless `user.created` (real email-signups always have one; phone/username-only would also hit this). General rule: only return non-2xx from a webhook for something a retry could fix (signature failure, transient DB error) — acknowledge structurally-unprocessable events with 200.

## Webhook signing secrets are per-instance / per-environment

The single biggest time-sink of the launch. **When you create a production Clerk instance, switch Stripe to live, or use a different Mux environment, each webhook endpoint gets its OWN signing secret.** If the env var still holds the old (dev/test) secret, *every* delivery fails with `signature verification failed` → 400, and the handler never runs. Symptoms: webhooks visibly reaching the route (you see the POST in logs) but always 400; DB never updates.

Checklist when going live or rotating instances:
- `CLERK_WEBHOOK_SIGNING_SECRET` ← the **production** Clerk instance's endpoint secret (not the dev one).
- `STRIPE_WEBHOOK_SECRET` ← the **live-mode** endpoint secret (the `stripe listen` CLI secret is different again).
- `MUX_WEBHOOK_SIGNING_SECRET` ← the secret for the environment the prod tokens belong to.
- Update them in **Vercel** (not just `.env.local`) and **redeploy** — env changes only take effect on the next deploy.
- Verify with a real signed delivery (dashboard "send test", or a real signup/upload), then check the log shows **200**, not 400. A 400 that says "signature" = wrong secret; a 400 that says something else = the secret is fine, look at the handler. The Stripe line names the reason as a code, never the SDK's error object (it carries the raw body — #513): `reason: 'signature_mismatch'` = wrong secret, `'timestamp_tolerance'` = clock skew or a replay, `'malformed_header'` = not Stripe's header.

Also: webhook URLs must point at the **apex** (`https://matio.tv/api/webhooks/*`). The `www` subdomain 307-redirects to apex and none of Stripe/Clerk/Mux follow redirects on delivery — so a www webhook URL silently fails the same way a bad secret does. See [operations → deploy](./operations.md#deploy).

## Stripe API 2024+ moves

**The API version is pinned, and a red `lib/stripe-api-version.test.ts` is a decision, not a chore (#266).** `STRIPE_API_VERSION` in `lib/stripe.ts` goes into the `Stripe` constructor; the test holds it equal to `Stripe.API_VERSION` of the installed SDK (and `tsc` to the SDK's literal `apiVersion` type), so an SDK bump that moves the version turns CI red instead of silently changing the wire contract — when it does: read the changelog of the new API version, rehearse checkout on staging (embedded, hosted fallback, guest, wallet), and only then move the literal. The webhook endpoint's version is set in the Stripe dashboard and is not governed by this constant.

**The three Stripe packages move together, as one train (#433).** Today: `stripe` 23 = `2026-09-30.endive`, `@stripe/stripe-js` 10 = `js.stripe.com/endive/stripe.js`, `@stripe/react-stripe-js` 7 (peer of stripe-js 10). Each stripe-js major is welded to one Stripe.js release train, and Stripe.js makes its own API calls on it — Stripe's advice is to keep it on the server's train, so `lib/stripe-browser.test.ts` fails when the injected script's train ≠ the suffix of `STRIPE_API_VERSION` (a split Dependabot bump). What Endive broke, and where it does not touch us: `payment_method_types` on Checkout Session create is a 400 (we send none — dynamic payment methods); `billing_cycle_anchor` on subscription update/resume is an object (we never send it); the Payment Request Button is gone (we use `ExpressCheckoutElement`); `canConfirm` is `false` while a Checkout-Sessions server update is pending (the wallet's `onConfirm` does not read it — the staging rehearsal is what proves the confirm); `ui_mode` values are unchanged. SDK 23 itself: a 3-arg `constructEvent` keeps the 300 s tolerance, a response cut off mid-body is now `StripeConnectionError` (nothing here branches on the class — `expireIfOpen` re-reads the session on ANY failure), Node ≥ 20.

These three field moves caused real bugs during build:

### `subscription.current_period_end` → `subscription.items.data[].current_period_end`

Per-item subscription periods. Read it from the line item, not the subscription root.

```ts
const periodEnd = sub.items.data[0]?.current_period_end;
```

### `invoice.subscription` → `invoice.parent.subscription_details.subscription`

The Invoice → Subscription pointer is now nested under `parent`. Top-level `invoice.subscription` doesn't exist in SDK 22+.

```ts
const ref = invoice.parent?.subscription_details?.subscription;
const subId = typeof ref === "string" ? ref : ref?.id;
```

### No idempotency key on Checkout creation — neither flow, since #217 / #224

`stripe.checkout.sessions.create()` accepts a second-arg `{ idempotencyKey }`, and both checkout flows used to pass an hour-bucketed one (`checkout:<userId>:<hour>:<digest>`, `checkout:guest:<claimToken>:<hour>:<digest>`). Neither does any more. Two Stripe facts made the key wrong for "one billable session per buyer":

**Same key + different params = 400 `idempotency_error`, not a replay.** Stripe only replays byte-identical requests, so anything that drifts between two calls — a `resume` playhead in the return URL, a rotated mobile IP in `capi_ip`, fresh `attr_last_*`, a consent banner accepted between two tabs, a locale switch — had to be folded into a digest in the key. Which meant every drift was a **second key, a second live session, a second $25** waiting for a second tap. A key that follows the params is not a guarantee about the buyer.

**And Stripe replays the CACHED first response for a key — `status: "open"` included — even after that session has been expired.** Next to a sweep this is a dead end: a retry inside the hour is handed a session the sweep of a newer one has since killed, with no way to tell from the response, until the bucket rolls.

So the invariant is enforced directly, after every create (ADR 0002):
- signed-in: `checkout.sessions.list({ customer, status: "open" })` + `expire` every session but the new one (`createSoleOpenSession`, `app/subscribe/actions.ts`, #217);
- guest (no customer before payment; `list` cannot filter by `client_reference_id`): the new id is upserted under an HMAC of the `checkout_claim` cookie into `guest_checkout_sessions` and the id it REPLACED is expired (`claimSoleGuestSession` in `lib/guest-checkout-sessions.ts`, #224). One statement — `INSERT … ON CONFLICT DO UPDATE … RETURNING old.session_id` (Postgres 18) — because a `(SELECT …)` subquery in RETURNING reads the statement's START snapshot and answers NULL to both of two parallel claims (verified on a local PG18: the blocked second upsert returned NULL from the subquery and the first tab's id from `old.session_id`).

Both sweeps share `expireIfOpen` (`lib/checkout-session.ts`): `expire` on a session that is not open is a 400, so a failed expire is followed by a `retrieve`, and only a session STILL open propagates the failure. Both fail closed — the new session is expired and the error thrown — when the sweep cannot be completed. Do not add a key back "for safety" to either flow; `app/subscribe/wallet-actions.test.ts` and `app/subscribe/guest-actions.test.ts` each carry a guard test against it.

`customers.create` DOES take a deterministic key, `customer:<userId>`: two parallel first checkouts otherwise mint two customers, and `users.stripe_customer_id` (last writer wins) ends up naming one while the other holds the session — the webhook finds no user, the `cs=` return refuses the mismatch, and the buyer has paid for nothing.

### Cancel: `cancel_at_period_end` vs `cancel_at`

The Customer Portal sets `subscription.cancel_at` (a unix timestamp) when you cancel "at period end" — NOT the legacy `subscription.cancel_at_period_end: true` boolean. If you only mirror the boolean, cancellations silently disappear.

The webhook OR's them:
```ts
const cancelScheduled = sub.cancel_at_period_end || sub.cancel_at != null;
```

### Status enum is wider than ours

Stripe's `Subscription.Status` includes `incomplete`, `incomplete_expired`, `paused`, `unpaid`. Our DB enum is `active | past_due | canceled | trialing`. The map (`STATUS_MAP` in `lib/subscription-mirror.ts`, pinned status by status in `lib/subscription-mirror.status.test.ts`):
- `active` → `active`
- `trialing` → `trialing`
- `past_due`, `paused` → `past_due`
- `canceled`, `unpaid`, `incomplete`, `incomplete_expired` → `canceled`

`unpaid` is where Stripe leaves a subscription once every retry has failed (with the "mark as unpaid" recovery setting): Stripe no longer collects, so the status is what ends access. `past_due` grants access because Stripe is still retrying; `unpaid` is the state where it has stopped, so it maps to `canceled`. Paying the open invoice later brings the sub back to `active` and the next update restores access — that return is a recovery, not a purchase: the mirror reports no second Purchase / `subscribe_succeeded` for a row it has mirrored before that comes back in a billing period later than the subscription's first (`reentersAccess`).

Three things follow from `unpaid` reading `canceled` locally. (1) The webhook mirrors `customer.subscription.created/updated` from a fresh `subscriptions.retrieve`, not the event snapshot, so a late or retried older snapshot (an `unpaid` after the customer paid) cannot overwrite the current state; `deleted` stays on its snapshot because it is terminal. (2) The mirror's duplicate guard covers every transition into access, not only guest subs, and it asks Stripe about the other access-granting row before believing it (#515 №108): not live there (`canceled` / `incomplete` / `incomplete_expired` / `unpaid`, or `resource_missing`) → that row is closed (`status='canceled'`) and the new sub is mirrored; live → a real double purchase, guest or signed-in alike: alerted (`PAY_FIRST_ALERT SUBSCRIPTION DUPLICATE` + Sentry, ids only) and consumed — never written into the partial unique index, and never thrown: the reconcile already heals a new `created` landing before the old `deleted`, so a retry could only redeliver the same event for days. The alert is what tells the operator to refund. The guard's query is the index's predicate (status only), not `liveAccessCondition`: a row past its period still occupies the index. (3) Account erasure cannot tell an `unpaid` sub from a cancelled one by the row, so for a row stored `canceled` whose period has not ended it asks Stripe, and sets an open one (`unpaid`, or the mirror lagging behind) to cancel at period end like a live one (`lib/erase-user.ts`).

`paused` was originally mapped to `canceled`, which killed playback the instant a user paused billing for a trip via the Customer Portal. It now maps to `past_due` (access-granting) — a paused customer is still a customer, billing is just suspended.

### `current_period_end` is mandatory on access-granting statuses

The webhook used to default to `new Date()` when `sub.items.data[0]?.current_period_end` was missing — which made the gate `currentPeriodEnd > now()` evaluate false the instant the row was written, locking a just-paid user out. Now `mirrorSubscription` throws on missing `current_period_end` for access-granting statuses so Stripe retries; canceled-track statuses store epoch and the gate correctly evaluates false. A retry heals only because every caller mirrors a fresh `subscriptions.retrieve` — a retried event re-delivers the SAME snapshot, so a snapshot path would fail identically every time (`customer.subscription.deleted` keeps its snapshot, but it is terminal and never access-granting).

### Webhook idempotency via `stripe_events`

`POST /api/webhooks/stripe` claims `event.id` in the `stripe_events` table via `INSERT … ON CONFLICT DO NOTHING` (with `processed_at` NULL) **before** running the handler, and stamps `processed_at = now()` once the switch has finished — the ignored event types and the events the mirror consumed with a warning included. Without the claim, a replayed `customer.subscription.deleted` after a re-subscribe would silently downgrade the active row.

A conflict is read, not trusted (#515): `processed_at` set → a duplicate, 200 with no work; `processed_at` NULL → an attempt holds the claim or died holding it (a killed function, a connection lost after the INSERT committed). A claim younger than the lease (`CLAIM_LEASE_MINUTES`, 10 — the route's `maxDuration` is 60s, so only a dead attempt's claim gets that old) answers **503**, and Stripe retries later; an older one is taken over by one conditional `UPDATE … SET received_at = now() … WHERE processed_at IS NULL AND received_at < now() - lease RETURNING`, so two takers cannot both process it. Re-running a taken-over event is safe: the mirror upserts by subscription id and reports a conversion only on the transition into access. The column is nullable **with** `DEFAULT now()` (migration 0030, expand-only) so rows from before it — and rows the previous build inserted between migration and deploy — read as processed; the claim therefore inserts `processedAt: null` explicitly (Drizzle applies a default only to `undefined`).

On handler exception the claim is `DELETE`'d before returning 500 so Stripe's retry can re-attempt at once instead of waiting out the lease. The DELETE gets one retry; if that fails too, the route sends the error to Sentry and prints `STRIPE_WEBHOOK_ALERT claim stuck` with the event id and type only, and still answers 500 — the lease then frees the claim for a later retry. **Operator rule for a stuck event: delete its `stripe_events` row FIRST, then press Resend in the Stripe Dashboard** — Resend re-sends the same `evt_` id, and a row still sitting there answers that delivery 503 (or 200, once processed). The same holds for `STRIPE_MIRROR_ALERT unknown price` (a NEW subscription on a price the mirror does not recognise, #514): the mirror returns normally, so the event IS stamped processed and a bare Resend is answered as a duplicate. Recognise the price first (`metadata.plan=monthly` on it, or `STRIPE_PRICE_MONTHLY`), then either edit the subscription in Stripe (any metadata change fires a fresh `customer.subscription.updated`, mirrored from a retrieve) or delete that event's `stripe_events` row before Resend. Don't move event work into the same transaction as the claim — `mirrorSubscription` already uses `db` (not a passed `tx`), and threading transactions through would touch every helper.

### `checkout.session.completed` fires before `customer.subscription.created`

Stripe routes these through different pipelines; ordering between them isn't guaranteed and the gap is often seconds. Handle `checkout.session.completed` (retrieve the subscription, call `mirrorSubscription`) — otherwise the user pays, lands on `/watch` via `success_url`, and gets a 403 because the subscriptions row hasn't been written yet. Subscribe `checkout.session.completed` in the Stripe dashboard webhook config (see [services.md → Stripe webhook setup](./services.md#stripe-subscriptions)).

### The SDK drops an empty array, and an update keeps what it is not told (#537)

stripe-node form-encodes params itself and **skips an empty array entirely** (`options: []` never leaves the process). For a field Stripe types `Emptyable<…>`, an empty list must be sent as `""` — `lib/stripe-tiers-setup.ts:listOrEmpty`. And an `update` call leaves every key it does not name as it was: clearing a portal configuration's period-end conditions, a URL or a headline needs `""` (or `{ enabled: false }`) stated explicitly — `asUpdateParams` in the same file.

### A real `StripeError`'s `name` is `"Error"` — its class is in `type`

The SDK's error classes set `type` (`"StripeInvalidRequestError"`, …) and never `name`, so `describeError(err).name` reads `"Error"` for a real Stripe error, and test doubles built as `Object.assign(new Error(), { name: "StripeInvalidRequestError" })` do NOT match `instanceof Stripe.errors.StripeInvalidRequestError`. Code that branches on the class (the billing portal's step-downs, the erasure's schedule release, #537) uses `instanceof`; its tests build real errors with `new Stripe.errors.StripeInvalidRequestError({…})`.

### A plan change scheduled in the portal is a subscription schedule (#537)

A downgrade the customer schedules for period end (the portal's `schedule_at_period_end`) attaches a `subscription_schedule` to the subscription: the subscription's items stay on the current price until the phase changes, then Stripe updates them and sends `customer.subscription.updated` — which the mirror reads, so the row's tier follows on the day without any `subscription_schedule.*` endpoint event. While a schedule holds a subscription, a direct `subscriptions.update` may be refused: the erasure (`lib/erase-user.ts`) answers a refused `cancel_at_period_end` by releasing the schedule and retrying once (the exact refusal code is unverified — rehearsal R8). A plan-switch deep link (`flow_data.subscription_update`) may be refused too; `/api/billing-portal` then steps down to the plain portal.

## Meta Pixel + Conversions API

Browser Pixel + server-side CAPI for the marketing funnel. Everything gates on `cookie_consent.marketing`; the pixel never injects before consent and CAPI fires only when the consent sentinel is present (see `CLAUDE.md → Campaign attribution` / `Cookie consent` for the wider model).

### `NEXT_PUBLIC_*` vars are inlined at BUILD time — set them in Vercel *before* the deploy

`NEXT_PUBLIC_META_PIXEL_ID` and `NEXT_PUBLIC_MUX_DATA_ENV_KEY` are read at build time and inlined into the client bundle. If they aren't present in the Vercel project env **before** the deploy build runs, the feature ships **disabled** — the pixel id is `undefined` in the bundle and no redeploy-free fix exists; you must set the var and **redeploy**. We hit this with both the pixel id and the Mux env key (feature shipped silently dead until a second deploy). Server-only secrets (`META_CAPI_ACCESS_TOKEN`, `MUX_DATA_API_TOKEN_*`) are read at runtime, but still need a redeploy to propagate to the functions.

### `_fbp` / `_fbc` are domain-scoped — deletion needs the `Domain` attribute

`fbevents.js` sets `_fbp` (and we may set `_fbc`) scoped to the registrable domain: `Domain=.matio.tv`. A `document.cookie` expiry that only specifies `path` matches a **host-only** cookie and silently leaves the domain-scoped one intact — the user "withdraws consent" but the cookies live on. `clearMarketingCookies` (`lib/cookie-consent.ts`) clears each marketing cookie **twice**: once host-only and once with `domain=.<root>`. Add both forms for any new marketing cookie.

### Webhooks have no browser context — carry identity via Stripe metadata

The Stripe webhook has no access to the buyer's `_fbp` / `_fbc` cookies, IP, or user-agent — there's no browser request in flight. To send a well-matched server-side `Purchase`, `startCheckout` snapshots the browser identity (`readCapiIdentity()`: `_fbp`/`_fbc` + `x-vercel-forwarded-for` IP + UA) and flattens it into `subscription_data.metadata` under `capi_*` keys, including a `capi_consent="1"` sentinel (written **only** when marketing consent is present). `mirrorSubscription` reads it back via `fromCapiMetadata` and fires CAPI only when `metadataHasCapiConsent(sub.metadata)` — so consent travels with the subscription from the checkout click to the (possibly hours-later, possibly retried) webhook.

### The Purchase transition guard (fire-once, never-suppress, never-throw)

Three traps stacked on the server-side `Purchase` in `app/api/webhooks/stripe/route.ts`:

1. **Derive `becameAccessGranting` from the SAME `ACCESS_GRANTING_STATUSES` set as the prior-status read.** If you hardcode "fire when new status === 'active'" but read prior-state from the broader access-granting set, a subscription whose *first* mirrored status is `past_due` (or `trialing`) never fires Purchase — it transitions straight into an access-granting status the naive check doesn't recognize. Use the set on both sides: `becameAccessGranting = !priorWasAccessGranting && nowIsAccessGranting`.
2. **Fire the CAPI call BEFORE `markUserTrialsConverted`.** `markUserTrialsConverted` (and the mirrored row) make the prior state look access-granting on Stripe's *retry* of the same event. If a transient DB error aborts the handler after conversion but before the Purchase, the retry sees an already-access-granting prior row, computes `becameAccessGranting = false`, and **permanently suppresses** the Purchase. Order it first.
3. **`sendCapiEvents` must NEVER throw.** It runs after the `stripe_events` idempotency claim is committed. A throw would bubble up, the handler would 500 and release the claim, and Stripe's retry would run the whole event again — the state work is idempotent, but the retry sees the row already access-granting and the Purchase (fire-once on the transition) is never sent. Keep the vendor call from failing the event. `sendCapiEvents` returns `{ ok, skipped?, error? }` and swallows all errors (3s `AbortController` timeout, plain `fetch`); the webhook also wraps the call in its own best-effort try/catch as defence-in-depth.

### Meta `{{campaign.name}}` and malformed links fragment `utm_campaign` in analytics

Letting Meta fill `utm_campaign={{campaign.name}}` (or hand-pasting ad links) splinters a single campaign into many rows in the attribution tables and PostHog funnel breakdowns: case drift (`TikTok` vs `tiktok`), encoded spaces (`my%20campaign`), and stray junk (a leaked `>` turned `campaign_1` into `campaign_1>`) all read as distinct campaigns. The fix is `normalizeUtm(value)` in `lib/utm.ts` (trim → lowercase → strip every char outside `[a-z0-9_-]`, keeping the 100-char cap), applied in **two** places so app + PostHog group identically:

- `lib/attribution.ts` `clean()` runs every UTM value through it before it lands in `attribution_first`/`attribution_last` cookies, the `users`/`trial_sessions`/`subscriptions` `attribution_*` columns, and Stripe metadata. App-side normalization is **forward-only** — it can't retroactively fix rows already written with the raw value.
- `components/site/posthog-provider.tsx` adds a `before_send` hook to `posthog.init` that normalizes the auto-captured `utm_campaign`/`utm_source`/`utm_medium` on every event (and thus the derived `$initial_utm_*` person props).

PostHog *history* (pre-hook events) is repaired only by the matching HogQL breakdown expression — keep these in sync:

```sql
replaceRegexpAll(lower(trim(properties.utm_campaign)), '[^a-z0-9_-]', '')
```

Numeric Meta `{{campaign.id}}` values pass through unchanged (stable but opaque 18-digit numbers). Best practice when authoring ad links: land on `/watch/[slug]` (or `/shows/[slug]`), put UTMs in Meta's "URL Parameters" field, and use a **static lowercase `utm_campaign` slug — never `{{campaign.name}}`** (`utm_source={{site_source_name}}`, `utm_medium=paid_social`, `utm_content={{ad.id}}`).

### Multiple browser pixels: `NEXT_PUBLIC_META_PIXEL_IDS`

`lib/meta-pixel-events.ts` exports `META_PIXEL_IDS` = the primary `NEXT_PUBLIC_META_PIXEL_ID` plus any extras from the comma-separated `NEXT_PUBLIC_META_PIXEL_IDS`. `components/site/meta-pixel.tsx` inits **all** of them (one `fbq('init', …)` each) and renders one `<noscript>` img per pixel; calling `fbq('track', …)` with **no pixel-id argument fires to every initialized pixel**, so each existing call site hits all pixels with no per-site change. Still fully consent-gated (only injects after `cookie_consent.marketing === true`).

### Multi-pixel server CAPI: one access token per pixel, by position

`lib/meta-capi.ts` `sendCapiEvents` fans out to **every pixel that has its own token**, in parallel: the primary (`NEXT_PUBLIC_META_PIXEL_ID` + `META_CAPI_ACCESS_TOKEN`) plus each extra pixel in `NEXT_PUBLIC_META_PIXEL_IDS` paired with `META_CAPI_ACCESS_TOKEN_{n}` (2-based, matched **by position** — the first extra pixel uses `META_CAPI_ACCESS_TOKEN_2`, etc.). Same signature / never-throws / `skipped` / 3s-bounded contract as before; the Stripe webhook is unchanged. An extra pixel **without** a paired token stays browser-only (no server-side `Purchase`). New secrets: `META_CAPI_ACCESS_TOKEN_2` (and `_3`, … as pixels are added).

## PostHog

### `proxy.ts` runs BEFORE `next.config.ts` rewrites — exclude `/ingest` from the matcher

The Clerk middleware (`proxy.ts`) runs at the Vercel edge **before** Next.js processes URL rewrites defined in `next.config.ts`. The `/ingest` → `https://eu.i.posthog.com` rewrite is invisible to `proxy.ts`, so without an explicit exclusion the middleware intercepts every `POST /ingest/...` analytics beacon as an unauthenticated request and either redirects it or returns 401/307. This silently drops all PostHog events in production without any console error.

Fix: add `/ingest(.*)` to the negative lookahead in the `proxy.ts` matcher (or wrap the Clerk gate in a condition that short-circuits for that prefix) before adding the rewrite. Any new path you proxy through `next.config.ts` has the same issue — check the matcher first.

### `posthog-node` in serverless must use `captureImmediate`, not `capture`

`posthog-node`'s default `capture()` method queues the event and flushes on a timer or when `shutdown()` is called. In a Vercel Function (or any serverless runtime), the process freezes the instant the response is sent — the timer never fires and `shutdown()` is never called, so queued events are silently discarded.

Use `captureImmediate` (sends the event inline, awaitable) for any server-side PostHog call in a serverless context:

```ts
await posthog.captureImmediate({ distinctId, event, properties });
```

If you switch to a long-running Node server (e.g. `pnpm dev` or a persistent container) the default `capture` + `shutdown()` pattern works fine — but in production on Vercel, `captureImmediate` is the only safe option.

### App Router `$pageview` must be fired manually — the default fires only on full page loads

`posthog-js` auto-fires `$pageview` once on init, triggered by a `DOMContentLoaded` event. App Router navigations don't reload the page — they're client-side route transitions — so subsequent navigations never emit `$pageview` unless you fire it yourself.

Set `capture_pageview: false` in the PostHog `init` options and manually call `posthog.capture('$pageview')` in a `usePathname` effect (or `useEffect` on `pathname + searchParams`). The `components/site/posthog-provider.tsx` handles this — don't add a second listener or you'll double-count the initial page load.

```ts
// in posthog-provider.tsx
posthog.init(key, { capture_pageview: false, ... });

// then in a useEffect watching pathname:
posthog.capture('$pageview');
```

## Sentry 11 (web) / `@sentry/react-native` 8 (app)

### SDK 11 removed `sendDefaultPii` AND flipped the defaults — silently

`sendDefaultPii` and `enableLogs` are gone from `@sentry/core` 11, and the configs spread `sentryPrivacyOptions()` in, so a dead key is not an excess-property error: `tsc` stays green while the SDK, with no `dataCollection`, collects the IP (and tells Relay to infer it from a browser's connection — `infer_ip: auto`, beyond any `beforeSend`), cookies, every header, request/response bodies and query strings. (`stackFrameVariables` and `databaseQueryData` default on too, but are inert here: local variables need `includeLocalVariables`, which stays off, and only the Supabase integration reads `databaseQueryData` — postgres-js spans carry sanitized SQL.) The web's contract is a `dataCollection` naming every category, each off (`lib/observability.ts`); `lib/observability.sdk.test.ts` hands it to the real `NodeClient` and `BrowserClient` and reads back `getDataCollectionOptions()` and the browser's `infer_ip`, which is what catches the next rename (#390).

### Span streaming is the default — `beforeSendTransaction` no-ops

SDK 11 sends spans in batches as they finish; no transaction event is produced, so `beforeSendTransaction` (our scrub of request URLs, span data and the root span's `contexts.trace.data`) never runs and span attributes reach Sentry raw. We pin `traceLifecycle: "static"`. SDK 12 removes that lifecycle — then the scrub moves to `beforeSendSpan` over streamed `attributes` (registry). Attribute names moved to OpenTelemetry conventions too: `http.target` → `url.path` + `url.query`, headers as `http.request.header.<name>` (string arrays), `client.address` for the IP.

### Event hooks never see a standalone span — and nothing sees the envelope header

Under `traceLifecycle: "static"` the browser SDK still sends some spans ON THEIR OWN (web vitals — `_emitWebVitalSpan` with `standalone: true`; INP is the one that does it in static mode). They never become an event, so `beforeSend` / `beforeSendTransaction` never run on them; only a `beforeSendSpan` wrapped in `Sentry.withStaticSpan` does (unwrapped, the static lifecycle ignores it — and a bare callback in streaming mode gets a different span shape). Worse, when such a span is its own root (an INP after the pageload span ended), the SDK copies its NAME into the envelope header's dynamic sampling context (`trace.transaction`), built after every callback. INP names its span after the touched element's `htmlTreeAsString` selector — `aria-label`, `title`, `alt` included — so we run with `browserTracingIntegration({ enableInp: false })` (#394); the other web vitals (LCP, CLS) are attributes on the pageload transaction in static mode and go through the normal scrub.

### Span descriptions and `contexts.nextjs` carry URLs too

The event scrub used to walk only `span.data`, `contexts.trace.data` and `request`. A span's `description` is a URL for `browser.*` (the page itself), `resource.*` (each asset, Mux `?token=` stills included) and `http.*` spans; `captureRequestError` copies Next's `req.url` — query included — into `contexts.nextjs.request_path`; `lcp.url` on the pageload root is the largest image's URL. All three are scrubbed now (#394). A `db` span's description is left alone: there `?` is a SQL placeholder.

### `withSentryConfig` lives at `@sentry/nextjs/config`

The package root no longer exports it — `tsc` catches this one. Its options we use (`org`, `project`, `silent`, `telemetry`, `sourcemaps.deleteSourcemapsAfterUpload`) are unchanged.

Under Turbopack it also switches `productionBrowserSourceMaps` ON, token or not. With no `SENTRY_AUTH_TOKEN` nothing is uploaded, but the plugin's `deleteArtifacts` still runs and `sourceMappingURL` comments are stripped — a build with a DSN and no token leaves 0 `*.map` files in `.next/static` (checked #394). That rests on `sourcemaps.deleteSourcemapsAfterUpload: true`; set it to `false` and our source is served publicly. `lib/sentry-init.test.ts` pins it.

### The app is still on JavaScript SDK 10

`@sentry/react-native` 8 runs on `@sentry/core` 10, where `sendDefaultPii` is deprecated but LIVE (it gates IP inference, deep-link and route parameters in the RN SDK itself) and `enableLogs` still opens console capture — so the app keeps both (`sentryAppPrivacyOptions()`). Never add a `dataCollection` there: SDK 10's core ignores `sendDefaultPii` once one is present, and every category left out falls back to "collect". The day the RN SDK moves to core 11, the app takes the web's `dataCollection`.

## Vercel platform

### Trusted client IP comes from `x-vercel-forwarded-for`, not leftmost `x-forwarded-for`

Vercel **appends** to `x-forwarded-for` rather than replacing it. So if a client sends `x-forwarded-for: 1.2.3.4` and Vercel later adds the real client IP, the header becomes `1.2.3.4, <real>` — using the leftmost entry as a rate-limit bucket key let an attacker rotate IPs by varying the header. `x-real-ip` has the same issue depending on configuration.

Vercel sets `x-vercel-forwarded-for` to a single, untainted client IP. Read that header only:

```ts
export function getClientIp(req: { headers: Headers }): string {
  const vercelIp = req.headers.get("x-vercel-forwarded-for")?.trim();
  if (vercelIp) return vercelIp;
  return "unknown"; // local dev or missing edge — see below
}
```

In local dev there's no Vercel edge, so the header is absent. Fall back to a constant ("unknown") rather than `null` — that puts all unidentified requests into one shared rate-limit bucket. Fail-CLOSED under abuse, painless in dev. **Never `if (ip) ratelimit(...)`** — that branch is the bypass.

## Vercel Blob

### `handleUpload` does NOT let you constrain the pathname via the token options

`onBeforeGenerateToken(pathname, clientPayload, multipart)` receives the **client-supplied** pathname, and `handleUpload` embeds it verbatim in the token it mints — the options you *return* (`allowedContentTypes`, `maximumSizeInBytes`, `addRandomSuffix`, …) can't restrict it. If you don't validate the `pathname` argument yourself, any caller who passes your auth gate can mint a token for **any path in the store**. `app/api/admin/upload-image/route.ts` pins it with `/^shows\/(?:poster|hero)-[A-Za-z0-9._-]+$/`.

### `onUploadCompleted` never fires on localhost

Blob calls the completion webhook from Vercel's side — it can't reach your dev machine, so locally the callback silently never runs (prod-only behavior drift). Avoid depending on it when the client already gets the final URL from `upload()`'s return value; the upload-image route omits it entirely so dev and prod behave identically.

### `addRandomSuffix` means replaced files orphan — delete the old blob yourself

Nothing ever overwrites, so every artwork replacement leaves the previous object billing forever unless you `del()` it. `updateShow` snapshots the prior poster/hero URLs and best-effort-deletes any that changed — gated on the URL actually being on `*.public.blob.vercel-storage.com` so legacy same-origin paths and external URLs are never touched, and wrapped in try/catch so a Blob outage can't fail the save.

### CLI: it's `vercel blob create-store`, not `store add`

And connecting the store to a project (which is what injects `BLOB_READ_WRITE_TOKEN` into all environments) is a dashboard step — `create-store` alone just creates it. Store **region and access (public/private) are fixed at creation**; public is required for artwork since `next/image` fetches by bare URL.

## Mux SDK 14+

### v15 is the rename to `@mux/ts` — `@mux/mux-node` is a v15-only alias

We run `@mux/mux-node` 15 (since #157). v15's one breaking change for us is the package name: the SDK is now `@mux/ts`, and `@mux/mux-node` is published as the same artifact at the same version **for v15 only** (MIGRATION.md in muxinc/mux-ts: "the alias is expected to stop after v15"). Nothing we call changed — `new Mux({ tokenId, tokenSecret })`, `video.uploads.create` (incl. `timeout`), `webhooks.unwrap` (byte-identical verification: `t=…,v1=<HMAC-SHA256>`, 300 s tolerance), `video.playbackIds.retrieve`. The rest of 15's breaking list (`robotsPreview` → `robots`, removed `data.filters` / raw exports listing, moved type declarations) touches no code of ours. Consequence: there will be no `@mux/mux-node` 16, so Dependabot will go quiet on Mux SDK updates rather than propose a major — the move to `@mux/ts` is #289.

`app/api/webhooks/mux/signature.test.ts` runs the webhook route through the REAL SDK with locally signed bodies (valid / tampered / wrong secret / stale / no header / non-episode passthrough) — rerun it on any SDK bump; `route.test.ts` mocks `getMux()` and proves nothing about signatures.

A live check on the shared account (#157, 2026-09-25) is one direct upload with a marker `passthrough` (`sdk15-test-<ms>`, deliberately not a UUID — the webhook's passthrough check (`loadEpisodeForPassthrough` in `lib/episode-asset.ts` since #542) answers 200 and touches no row), then `video.assets.delete` of exactly that asset id. Mux has **no delete for direct uploads**: the finished upload record stays in the account as `asset_created`, pointing at the deleted asset id — harmless (the URL is spent), don't go looking for a way to remove it.

### Free plan caps the whole account at 10 assets — `uploads.create` 400s at the cap

```
400 {"error":{"type":"invalid_parameters","messages":["Free plan is limited
to 10 assets, you cannot create direct uploads while exceeding this limit"]}}
```

The cap is **account-wide** (all environments share it) and counts every asset, including ones whose shows are soft-deleted in our DB — deleting a show never deletes its Mux asset. At the cap, every direct-upload attempt fails regardless of show/episode. Until #512 the admin widget surfaced it as the masked generic server-action error (see the Next.js 16 redaction gotcha); now it says «Не удалось начать загрузку…» (`mux_unavailable`), and the cause is in the server log line `createMuxUpload: Mux refused the upload { episodeId, error, status }` — the error's class and Mux's HTTP status; the vendor message is deliberately not logged (pinned by the log audit). Headroom: delete dead assets in the Mux dashboard; real fix: add a payment method. Hit live 2026-06-03 at 10/10.

### Webhook unwrap is async

```ts
const evt = await mux.webhooks.unwrap(body, req.headers, signingSecret);
```
`unwrap` does signature verification + parse in one step. Returns a discriminated union of `UnwrapWebhookEvent` subtypes; narrow with `evt.type`.

### `playback_policies` (plural array)

Direct uploads:
```ts
mux.video.uploads.create({
  cors_origin: process.env.NEXT_PUBLIC_APP_URL ?? "*", // scope CORS to our origin
  new_asset_settings: {
    playback_policies: ["signed"],     // plural array, not playback_policy: "..."
    passthrough: episode.id,
  },
});
```

`cors_origin: "*"` works but lets the (admin-only, single-use) upload URL be hit from any page. Scope to the app origin in prod; fall back to `*` only when `NEXT_PUBLIC_APP_URL` isn't set (i.e., bare local dev).

`passthrough` goes inside `new_asset_settings` — not at the top level. Mux echoes it back in every webhook event for the resulting asset.

### `VideoAssetReadyWebhookEvent.Data` shape

```ts
{
  id: string,                              // asset id (mux_asset_id)
  playback_ids: [{ id, policy }, ...],     // pick [0].id for mux_playback_id
  duration: number,                        // seconds (float)
  passthrough?: string,                    // our episode id
  status: "preparing" | "ready" | "errored",
  ...
}
```

### Public vs Signed playback IDs

A playback ID with `policy: "public"` plays without a JWT. The Mux Player just ignores `tokens={{ playback }}`. This means:
- If you switch new uploads to `["signed"]` but existing assets stay public, the existing assets bypass your gate.
- To migrate: re-upload, or use the Mux API to add a signed playback ID to existing assets, then store that one.

### Passthrough spoof guard refuses to overwrite a different `asset_id`

The Mux webhook refuses an event whose asset is neither the episode's own `mux_asset_id` nor its pending replacement (`lib/episode-asset.ts`, warn `… re-point …` / `video.asset.* refused`). The passthrough is editable in the Mux dashboard and the account is shared, so an event must never be able to re-point another episode at an asset it names.

Until #542 the guard was also why a re-upload had to CLEAR the row first (`markEpisodeReprocessing` on upchunk's `success`): the new asset would otherwise be refused against the old id — and the episode was off the site for the whole transcode. Since #542 the row says which upload it is waiting for (`mux_pending_upload_id`, written by `createMuxUpload` before a byte is sent) and which asset that became (`mux_pending_asset_id`); an event matches the replacement by asset id, by `upload_id`, or by the asset's own GET (`upload_id` + `passthrough`), and only then may it touch the row. Anything else still meets the guard — including a late event from a superseded upload (orphan, logged) and a redelivery after a manual rollback.

### Mux delivers out of order, in duplicate, maybe in parallel — design every write for it

Mux retries a non-2xx for 24 h (5 s per attempt), sends duplicates, and does not promise order: `video.asset.ready` can arrive before `video.asset.created`, and a short clip's `ready` can land before the browser's upchunk `success` call. Whether two events for one asset can be in flight at once is not documented, so #542 assumes they can. The rules that follow from it (`lib/episode-asset.ts`):

- **Every write is one UPDATE by primary key with a guarding WHERE**, never read-then-write. Under READ COMMITTED a blocked UPDATE re-checks its WHERE against the committed row, so two parallel handlers that both read "R·U" end with one promotion and one no-op, not with a half-written row.
- **Record intent before the race can start**: the pending upload id is written at CREATE time, so no event can arrive before the row knows what it is waiting for.
- **Idempotency is in the WHERE**, not in an event ledger (Mux events are not claimed like Stripe's): a redelivered `ready` of an already-promoted asset matches 0 rows of the promotion and rewrites the same values on the legacy path; the first-release stamp runs only when the pre-read status was not `ready` — so the legacy ready write and its stamp commit in ONE transaction: a stamp that fails rolls the write back, and Mux's retry reads the same not-ready row and stamps (two auto-commit statements would leave the retry reading `ready` and `released_at` NULL for good).
- **The only retryable failure is our own lookup**: when a payload carries no `upload_id` and the row has no pending asset yet, `assets.retrieve` decides; if it fails the route answers 503 and Mux tries again. Everything else answers 200, as before.
- **The invariant** — a `ready` row always has a playback id — is checked after every step of every timeline in `lib/episode-asset.test.ts` (`-t "never nulls a playable row"`); `app/api/webhooks/mux/route.test.ts` runs the real route over a fake postgres client that evaluates the emitted SQL against one row (`lib/test-support/fake-episode-db.ts`).

Whether `upload_id` is actually present in live `video.asset.*` payloads (it is optional in the SDK's types) is **not yet observed**: production check S1 after the #542 release — the answer goes here. The code does not depend on it (the asset GET is the fallback).

### A playback token pairs with ONE playback id — the player must take both from the same response

A signed playback JWT's `sub` is the playback id it was minted for; Mux is expected to refuse it for any other id (production check S3 after #542 confirms). Once an episode's asset can change under a viewer (#542), the player must never pair a fresh token with the playback id it had from the page: `/api/playback-token` names `playbackId` in every 200, and the player installs id + token together at the initial fetch, the refresh, the prefetch, the gapless advance and the preloader (`responsePlaybackId` in `components/watch/player.tsx` — a response without the field, from an older deployment, keeps the page's id). The swap rides existing remounts only (the refresh's `refreshNonce`); never add a `key` for it — WebKit's autoplay blessing is per element. The app always took `playbackId` from the response (`/api/v1/playback-token`).

### Mux client-side buffer behavior

mux-video buffers HLS chunks ahead of the playhead. Token authorization happens **per-segment-request**, so chunks already in the buffer continue to play even after the token expires. This is why `components/watch/player.tsx` runs a `setTimeout` keyed off `expiresAt` and pauses the video — without that, trial videos run several minutes past the 60s cutoff.

The same per-segment validation is why the subscriber refresh fires **60s before** expiry, not at. Refreshing exactly at the boundary races segments whose fetch goes out a hair late: Mux sees a stale `exp`, returns 403 for that segment, and playback stalls mid-stream. The 60s lead lets the new token install while the old one still works. 5xx and network errors during refresh retry with exponential backoff (1s/2s/4s) before falling through to `PlaybackUnavailable`; the existing token keeps playing through the retry window.

### We use mux-video (headless) for the main player

The main watch surface uses `@mux/mux-video-react` + `media-chrome` (custom React-styled chrome). `@mux/mux-player-react` is retained only for the auto-playing hero preview on `/`. Don't reach for `MuxPlayer` when extending the watch player — its theme system fights anything more involved than color tweaks. Add primitives from `media-chrome/react` or `media-chrome/react/menu` instead.

### Signed playback JWT shape (`lib/mux-token.ts`)

```ts
jwt.sign(
  {
    sub: playbackId,         // the signed playback ID
    aud: "v",                // "v" video, "t" thumbnail, "s" storyboard, "gif" animated gif
    exp: now + ttlSeconds,
  },
  privateKeyPem,
  { algorithm: "RS256", keyid: process.env.MUX_SIGNING_KEY_ID }
);
```

Private key stored base64-encoded to dodge multi-line-PEM-in-env nightmares.

Modifiers ride **inside the claims**, never next to `?token=` in the URL: Mux trusts only what the signature covers. Two exist today:

- **The teaser clip** — `asset_start_time` / `asset_end_time` (seconds), the home hero only (#462).
- **The quality cap** — `max_resolution: "1080p"` (#537). `signMuxPlaybackToken(id, ttl, opts)` adds it **by default**; only `{ quality: "uhd" }` mints a token without it, and only the subscriber branch of the two token routes passes that — for a Premium or Superfan row (`playbackQualityForTier`). Free, member and hero tokens, and a Standard subscriber's, carry the cap; storyboard and thumbnail tokens never do. Mux drops every rendition above the cap from the manifest, combines it with the clip claims, and answers **400** to a value it cannot parse — so the value comes from a constant in `lib/mux-token.ts`, never from input. A **public** playback id carries no token and is never capped: a 4K asset must be signed for the cap to mean anything.

### Mux Data beacons fire by default on player mount — even with no env key

`@mux/mux-video-react` (and `MuxPlayer`) ship Mux Data monitoring **on by default**. Mounting a player with no `envKey` doesn't disable it — the beacons just fire orphaned to `litix.io`. So a pre-consent player mount (e.g. the autoplay home hero) leaks a tracking beacon before the cookie banner is answered, with or without an env key configured.

To truly stop the beacons until marketing consent (and an env key) you must pass **both** flags:

```tsx
<MuxVideo
  {...(consent && envKey
    ? { envKey, metadata: { video_id, video_title, video_series, player_name: "matio-watch" } }
    : { disableTracking: true, disableCookies: true })}
/>
```

`disableTracking` alone still drops the `mux-data` cookie; `disableCookies` alone still beacons. Gate on `useMarketingConsent() && NEXT_PUBLIC_MUX_DATA_ENV_KEY`. This closed the pre-consent leak on both `components/watch/player.tsx` and the home hero (`components/site/hero-banner.tsx`).

### `@mux/mux-video-react` is NOT the `<mux-video>` custom element — `envKey`/`disableTracking` are read once, at initialize; `disableCookies` is reactive since 0.31.3

The two players react to a consent flip in opposite ways, and both are traps (#126, #127):

- **`@mux/mux-player-react`** (the hero) renders the `<mux-player>` custom element, which forwards `disable-tracking` to an inner `<mux-video>` whose `attributeChangedCallback` **tears the stream down and restarts it** — `unload(); …then(() => { currentTime = t; paused || play() })` with no `.catch` (`@mux/mux-video/dist/base.mjs`, `case DISABLE_TRACKING`). Flipping the prop on a live element = a mid-stream reload + an orphaned `play()` rejection in Sentry. The hero therefore **remounts** on consent (`key={muxDataEnabled ? …}`).
- **`@mux/mux-video-react`** (the watch player) renders a **bare `<video>`**. `envKey` / `disableTracking` are read only inside playback-core's `initialize()`, from an effect keyed on the src alone (`dist/index.mjs`) — flipping them on a mounted element does nothing: no reload, no play(). **Since 0.31.3 (muxinc/elements#1349) `disableCookies` IS reactive**: its own effect calls playback-core's `applyDisableCookies`, which destroys the running monitor (`video.mux.destroy()` — final view-end beacon flushed, handle dropped) and re-runs `setupMux` with the CURRENT props on a microtask; the media element and hls.js are left alone, so playback never stalls. Because a consent flip changes all three props together, both directions now land on the spot: a withdrawal stops beaconing (the re-init sees `disableTracking=true` and installs nothing; the wrapper also expires `muxData`), a grant starts a monitor mid-episode — a `viewstart` with no preceding `viewend`, because nothing was running (before the grant `disableTracking=true` meant no monitor, and `applyDisableCookies` destroys only an existing `el.mux`). Before 0.31.3 a grant waited for the next initialize (auto-advance src swap, token-refresh remount, manual swap) and a mid-episode **withdrawal kept beaconing** — which is why the player still stops it itself with mux-embed's `video.mux.destroy()` (synchronous belt-and-braces; the wrapper checks `deleted` before its own destroy, so there is no double call) and the banner's `clearMarketingCookies()` expires `muxData`. The init-time rule that came with 0.31.3: a player mounted with `disableCookies` no longer deletes an existing `muxData` cookie (the element cannot tell "declined" from "not yet known"), so clearing on a real withdrawal is the app's job — ours is `clearMarketingCookies()`. Proven against the real wrapper + real mux-embed in `components/watch/player.test.tsx`.

Removing `envKey` is **not** a substitute for `disableTracking`: `setupMux` monitors whenever `!disableTracking && (envKey || isMuxVideoSrc)`, and a `playbackId` src always satisfies the second half.

### `<mux-player>`'s `error` event is NOT fatal-only

playback-core dispatches every MediaError it builds as `CustomEvent("error", { detail })` on the media element — recoverable ones included (`fatal: false`, e.g. "Attempting to reconnect..." with `muxCode: NETWORK_RECONNECTING`) — and `@mux/mux-video` re-dispatches it through the shadow roots with the same `detail` (`dist/base.mjs`, `handleEvent`). The player element's own listener reads `this.media.error` and returns early unless `.fatal` (`@mux/mux-player/dist/base.mjs`); the React wrapper's `onError` hands you the raw DOM event with no such filter. Read `event.detail?.fatal` (falling back to `currentTarget.media.error`, where a MediaError built without an explicit flag derives it from the code: 2–5 fatal, 1 not) before treating an error as terminal — the hero used to unmount on any of them (#128). An expired signed URL surfaces as a fatal `MEDIA_ERR_NETWORK` with `muxCode: NETWORK_TOKEN_EXPIRED` (2403210) on the hls.js path only; Safari's native HLS path gets the bare native error, so `components/site/hero-banner.tsx` checks the JWT's `exp` itself instead of the code.

### Mux Data API quirks (`lib/mux-data.ts`)

The read-side Data API (`api.mux.com/data/v1`) has several traps:

- **Watch time is in MILLISECONDS.** Divide by 1000 (then 60) before showing minutes/hours.
- **`/metrics/comparison` totals keys differ from `/overall`.** `/comparison` returns `watch_time / view_count / unique_viewers / total_playing_time`; `/overall` returns `total_watch_time / total_views` and has **no** `unique_viewers`. Don't assume one shape from the other.
- **Few-minutes data lag.** Fresh views don't show immediately; don't treat the panel as real-time.
- **A "view" coalesces pause/resume within 60 min.** One sitting with several pauses is a single view, not several.
- **5 req/s rate limit.** Cache server-side — we use `fetch(..., { next: { revalidate: 300 } })` (5 min).
- **Auth is HTTP Basic** (token id : secret), and the token needs the **"Mux Data: Read"** permission specifically — a plain video token 401s.

The helper is best-effort: returns `{ status: 'ok' | 'not_configured' | 'error' }` and never throws, so the admin panel degrades to a hint when the token is unset rather than 500-ing the page.

## media-chrome

The watch player is built on `media-chrome` primitives. A few quirks worth knowing in advance:

### Menu components live at `media-chrome/react/menu`

The top-level `media-chrome/react` doesn't export the menu set. Reaching for `MediaRenditionMenu` / `MediaRenditionMenuButton` / `MediaSettingsMenu` from `media-chrome/react` will throw a TypeScript error.

```ts
import { MediaController, MediaPlayButton } from "media-chrome/react";
import { MediaRenditionMenu, MediaRenditionMenuButton } from "media-chrome/react/menu";
```

### React bindings camelCase certain HTML attributes

The HTML attribute is `seekoffset`, but the React binding takes `seekOffset`. TypeScript catches this — if you see `Property 'seekoffset' does not exist`, rename to `seekOffset`.

### Overlays inside `<MediaController>` get treated as gestures

`<media-controller>` captures clicks inside its subtree as media gestures (toggle play/pause). Buttons inside overlays — especially ones positioned absolutely — can fire React's `onClick` but also be intercepted, so e.g. a close button silently fails to close.

Fix: portal overlays out via `createPortal(<dialog />, document.body)`. `EpisodesOverlay` and `UpNextOverlay` both do this. Defense-in-depth: `stopPropagation` on every overlay button's click.

### Chrome visibility uses `[media-ui-inactive]` attribute

media-chrome adds/removes `media-ui-inactive` on the controller as the user idles. Target with Tailwind: `group-[[media-ui-inactive]]/player:opacity-0` on each chrome layer.

### Menus pinned manually beat anchor-positioning

`<MediaRenditionMenu anchor="auto">` would position relative to its trigger button via CSS anchor positioning. On the main player this got clipped against the controller's `aspect-ratio` box. We override with absolute positioning (`!absolute !right-5 !bottom-[92px] z-30`) so the menu always pops over the bottom bar. The button → menu invoker wiring still works.

### Aspect ratio is detected client-side, not server-side

The Player reads `videoWidth / videoHeight` off the `<video>` on `loadedmetadata` and applies it as the controller's `aspectRatio`. Defaults to 16:9 until the manifest is parsed — there's a brief (~200ms) layout flash on first paint where a portrait video renders as 16:9 before correcting to 9:16. Reset on episode swap so a 16:9 → 9:16 transition doesn't briefly render at the wrong ratio. Server-side detection (storing Mux's reported `aspect_ratio` in the DB) would remove the flash; deferred until it matters.

## iOS Safari

The custom player needs two iOS-specific concessions:

### `playsInline` is required on `<MuxVideo>`

Without it, iOS Safari auto-promotes inline video into the system player on first tap, drawing native chrome over ours. Set `playsInline` on `<MuxVideo>` (or any `<video>`) to keep playback in the page surface so our media-chrome layer owns the UI. Fullscreen still hands off to iOS's system player on demand — which is the desired behavior.

### `::-webkit-media-controls-panel` is on the touch hit-test path — don't hide it

WebKit has a media-controls shadow tree with pseudo-elements. Hiding `::-webkit-media-controls` or `::-webkit-media-controls-panel` on iOS Safari turns out to break scrubbing — our `<MediaTimeRange>` visually responds to drags, but the underlying `<video>` never actually seeks. The panel is on iOS's touch-routing path for the media element even when the page renders custom controls over it.

Only safe pseudo-elements to hide for an inline cinema-style overlay:

```css
mux-video::-webkit-media-controls-start-playback-button,
mux-video::-webkit-media-controls-overlay-play-button,
video::-webkit-media-controls-start-playback-button,
video::-webkit-media-controls-overlay-play-button {
  display: none !important;
  -webkit-appearance: none;
}
```

That kills the big "tap to play" disc that overlays inline iOS video. Leave the rest of the WebKit pseudo set alone.

## AbortController (iOS 12.2+)

`AbortController` landed in Safari 12.1 / iOS 12.2. Older WebKit (rare, but still in the wild on SE 1st-gen / iPod Touch 7th-gen stuck on iOS 12.0–12.1) throws `ReferenceError` if you `new AbortController()` unconditionally. The player's token-fetch effects guard with:

```ts
const hasAbort = typeof AbortController !== "undefined";
const abort = hasAbort ? new AbortController() : null;
let cancelled = false;
// ...
fetch(url, { cache: "no-store", ...(abort ? { signal: abort.signal } : {}) })
  .then((r) => {
    if (cancelled) return;
    // ...
  })
  .catch((err) => {
    if ((err as { name?: string })?.name === "AbortError") return;
    if (!cancelled) setEndState("unavailable");
  });
return () => { cancelled = true; abort?.abort(); };
```

The `cancelled` flag handles the cleanup path for browsers without `AbortController`. All other features work back to iOS 12.2+; this is the current browser compat floor for the player.

## Tailwind v4 — custom breakpoint rule order

The custom `tablet:` breakpoint (`--breakpoint-tablet: 834px` in `@theme`) is
emitted **before** the stock `sm:`/`md:`/`xl:` buckets in the compiled CSS —
verified empirically (2026-08-16, the /press kit-card grid): `tablet:grid-cols-3`
landed at byte ~145k, `sm:grid-cols-2` at ~152k. Same specificity ⇒ the later
`sm:` rule wins at EVERY width ≥640px, so **a `tablet:` utility can never
override an `sm:` utility on the same property**. Symptom: the tablet/desktop
layout silently renders the `sm:` variant.

Rule of thumb: on any one property, combine `tablet:` only with the base
utility (`grid-cols-1 tablet:grid-cols-3`) or with `xl:` and up — never with
`sm:`/`md:` below it. Stock breakpoints among themselves sort correctly
(`sm:` < `xl:` was verified in the same session).

## Cross-browser CSS (iOS Safari < 15.4)

Tailwind v4 targets "Safari 16.4+, Chrome 111+, Firefox 128+" and emits zero fallbacks. iPhones still in active use — 6s/SE-1st-gen/7/8 frozen on iOS 14/15.0–15.3 — drop entire declarations they can't parse, which silently breaks UI when load-bearing properties are involved.

### `oklch()` colors need a hex fallback first

Safari < 15.4 can't parse `oklch()`. Single declarations get dropped, the `--background` / `--foreground` / etc. variables fall through to their CSS initial values, and the whole dark theme collapses. The repo uses a **double-declaration** pattern in `app/globals.css`:

```css
.dark {
  --background: #0a0a0c;                     /* Safari < 15.4 lands here */
  --background: oklch(0.115 0.005 270);      /* modern browsers override */
  ...
}
```

Add new theme tokens the same way: hex/rgb declaration first, oklch second. Modern browsers see both and pick `oklch()`. Older Safari sees only the hex.

### Don't drive critical UI state with `:has()` / `group-has-[*]:`

CSS `:has()` is Safari 15.4+ — older Safari silently no-ops the selector. The audit caught this on `app/subscribe/page.tsx` where `group-has-[:checked]/plan:` drove the entire plan-card selection state (border, gradient, "Selected" label). On iOS 15.0–15.3 the radio still toggled, but the card never visually responded — the conversion path looked broken.

Two safe alternatives:

1. **`peer-checked:` / `peer-focus-visible:`** — same DOM with `class="peer"` on the input + `class="peer-checked:foo"` on a later sibling. Compiles to the sibling combinator (`~`), supported back to Safari 3. This is what the subscribe page uses now.
2. **React-controlled state** — pay the small client-bundle cost, get full control. Worth it only when the state needs to drive non-CSS behavior too.

`group-has-[*]:` in non-critical surfaces (`components/ui/button.tsx`, `components/ui/card.tsx`, `components/ui/table.tsx`) is left as-is — those degrade to slightly-different padding, not a broken interaction.

### `aspect-ratio` needs a padding-bottom fallback

CSS `aspect-ratio` is Safari 15+, Chrome 88+, Firefox 89+. Without a fallback, `.aspect-video` containers collapse to zero height on older browsers. `app/globals.css` includes:

```css
@supports not (aspect-ratio: 16 / 9) {
  .aspect-video {
    position: relative;
    height: 0;
    padding-bottom: 56.25%;       /* 9/16 = 0.5625 */
  }
  .aspect-video > * {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
}
```

The dynamic player (`components/watch/player.tsx`) also checks at module scope:

```ts
const SUPPORTS_ASPECT_RATIO =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("aspect-ratio", "16 / 9");
```

When false, the `<MediaController>` inline style falls back to the padding-bottom intrinsic-ratio hack instead of setting `aspectRatio`. Both paths produce the same visual result; the fallback just uses `position: relative; height: 0; paddingBottom: <ratio>%` instead.

### `viewport-fit=cover` is required for `env(safe-area-inset-*)`

Without it, `env(safe-area-inset-bottom)` resolves to `0` on iOS regardless of the device — safe-area-inset is a no-op. The repo sets it via Next's `viewport` export in `app/layout.tsx`:

```ts
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0a0a0c",
};
```

When adding any UI pinned to the bottom of the page or player, follow up with `pb-[max(env(safe-area-inset-bottom),<floor>)]`. Floor keeps the existing cushion on non-notched devices. Same pattern for `safe-area-inset-left` / `safe-area-inset-right` on landscape iPhones (Dynamic Island sits on the side in landscape).

### iOS Safari sticky-hover after tap

Tapping a `:hover`-styled element on iOS Safari leaves the hover style "stuck" until the user taps elsewhere. Two practical mitigations:

1. **Don't gate essential content behind `:hover`.** Show-card titles used to render only on `group-hover:opacity-100` — invisible on touch. Now they render by default on `pointer-coarse:` devices.
2. **Use `pointer-coarse:` for touch-only adjustments.** Tailwind v4 supports the variant natively (`@media (pointer: coarse)`). Pattern: `pointer-coarse:px-3 pointer-coarse:py-2` expands touch hit areas without inflating desktop visual size. Player bottom-bar icon buttons use this for ~44pt comfort targets.

## shadcn (current generation)

### Base UI, not Radix

Newer shadcn templates use `@base-ui/react` instead of `@radix-ui/react-*`. Most components compose the same way, but **`Button` has no `asChild` prop**.

To render a Link styled as a button:
```tsx
import { buttonVariants } from "@/components/ui/button";

<Link href="/x" className={buttonVariants({ variant: "outline", size: "sm" })}>
  Edit
</Link>
```

`asChild` is dead — searching for it across the codebase should return zero results.

### Tailwind v4 (CSS-based config)

No `tailwind.config.{js,ts}`. Theme + color tokens live in `app/globals.css` under `@theme inline { ... }`. `@import "tailwindcss";` at the top of the CSS file.

## Drizzle 0.45

### Driver errors are wrapped — `.code` is NOT on the thrown error

Drizzle 0.44+ wraps every driver failure in `DrizzleQueryError`; the original
`PostgresError` (with `.code`, e.g. `23505` unique_violation) sits on
`e.cause`. A `catch (e) { if ((e as any).code === "23505") … }` silently never
matches (verified live against Neon 2026-07-16 — the tracked-links duplicate
catch had exactly this latent bug). Use `isUniqueViolation` from
`lib/db-errors.ts`, which walks the cause chain; add sibling helpers there for
any other pg codes we ever need.

### Multi-column conflict targets

```ts
.onConflictDoUpdate({
  target: [watchProgress.userId, watchProgress.episodeId],
  set: { positionSeconds, completed, updatedAt: new Date() },
});
```

### `defaultRandom()` and `$onUpdate`

```ts
id: uuid("id").primaryKey().defaultRandom(),                   // gen_random_uuid()
updatedAt: timestamp("...").notNull().defaultNow().$onUpdate(() => new Date()),
```
`$onUpdate` is an ORM-level hook — fires on Drizzle `db.update()`. Raw SQL bypasses it. No DB trigger.

### Schema reload after editing

After editing `db/schema/*.ts`, run `pnpm db:generate` — it writes a migration AND a JSON snapshot under `drizzle/meta/`. Forgetting `db:generate` means subsequent `db:migrate` doesn't see your changes.

### DROP COLUMN order: deploy FIRST, then migrate (the mirror of ADD)

`db.select().from(table)` with no column list is NOT `SELECT *` — Drizzle compiles
an **explicit column list from the schema baked into the build**. So a running
deployment "references" every column in its schema even where the code never reads
the field. Dropping a column while a build whose schema still contains it is live
500s every full-row select on that table the instant the migration lands
(2026-06-04: dropping `shows.free_episodes/member_episodes` before the
schema-removed build was READY took down `/`, `/watch/*`, `/shows/*` for ~2-4
minutes — only explicit-column queries like the token route survived).

Safe orders, by migration type:
- **ADD column (with default / nullable):** migrate first, deploy second — old
  builds are blind to new columns.
- **DROP column / rename:** deploy the schema-removed build first, wait READY,
  THEN `db:migrate` the drop. Never push code + drop in the same release window.

## i18n / locale switching

The public site is English-only since #445 — its switcher, `LocaleProvider` and `locale` cookie are gone. Both notes below now describe the **admin panel's** ru/en switch (`lib/i18n/admin-client.tsx` + `admin-actions.ts`), which was built on the same pattern and keeps it.

### Optimistic locale state, not just context

The `AdminLocaleProvider` (`lib/i18n/admin-client.tsx`) holds the current locale in `useState` seeded from a server prop. Its setter flips state + writes `document.cookie` synchronously, then fires the `setAdminLocale` server action + `router.refresh()` in the background. The whole tree re-renders with the new dictionary on the same tick the user clicks — without the optimistic state, every locale change blocked on a server action + `revalidatePath` + `router.refresh()` roundtrip and felt molasses-slow.

An "adjust state during render" block reconciles state if the prop later changes (e.g. another tab flipped the cookie and a refresh streamed in new RSC for this tab). React's `useState` initial value is sticky after mount — without the reconciliation, cross-tab updates would never propagate to the React tree. The earlier `useEffect(() => setLocaleState(initialLocale), [initialLocale])` version was the obvious shape but tripped React 19's `react-hooks/set-state-in-effect` rule; comparing the prop against a `prevInitialLocale` state during render is React's documented replacement and avoids the cascading render the rule warns about.

### Locale cookie is intentionally `httpOnly: false`

`admin-actions.ts` sets the `admin_locale` cookie with `httpOnly: false` so the optimistic provider can mirror the value via `document.cookie` before the server action's `Set-Cookie` lands. This isn't a security regression — the locale isn't an auth token, just a UI preference. Anything authentication-related stays `httpOnly: true`.

## TypeScript / build

### TypeScript 7 ships no JavaScript compiler API — `pnpm lint` dies at load

`typescript@7` is the native (Go) compiler. The npm package exports only `{ version, versionMajorMinor }` from `import "typescript"` (`lib/version.cjs`); the classic API (`ts.createProgram`, `ts.Extension`, `ts.ScriptTarget`, …) is gone, and its replacement (`typescript/unstable/*`) stays unstable until 7.1. What that does in this repo (measured on 7.0.2, 2026-09-07):

- `pnpm typecheck` (`tsc --noEmit`) passes unchanged — our `tsconfig.json` uses nothing 7 removed (`target: es5`, `moduleResolution: node10`, `baseUrl`, `module: amd/umd/system`, `esModuleInterop: false`). No `ignoreDeprecations` needed.
- `pnpm lint` crashes before checking a single file: `eslint-config-next` → `typescript-eslint@8` (peer `typescript >=4.8.4 <6.1.0`) reads `ts.Extension.Cjs` while its module loads → `TypeError: Cannot read properties of undefined (reading 'Cjs')`. Nothing in `eslint.config.mjs` triggers it — the parser itself needs the API, so there is no fix on our side. It unblocks upstream (typescript-eslint on the 7.1 API) or via the TypeScript team's dual install (`typescript: npm:@typescript/typescript6` for tools + the native compiler under an alias) — a dependency decision for the owner, tracked in #157.
- `next build` is fine on Next 16.3+: `experimental.useTypeScriptCli` defaults to `true`, so Next spawns the project-local `tsc` instead of loading the API (diagnostics lose Next's route-specific code frames). Flip it to `false` on TS 7 and Next throws `TypeScript 7.x does not provide the compiler API required by Next.js`.
- vitest, tsx, drizzle-kit and Storybook (`reactDocgen` is not `react-docgen-typescript`) never touch the API — all green.

**Where we stand (2026-09-07): TypeScript 6.0.3**, the last JS-based release and the bridge to 7 — it still ships the compiler API typescript-eslint needs, flags everything 7 removes, and passed every gate without a single change. TS 7 waits on typescript-eslint supporting the 7.x API (7.1 promises a stable one); the row in `docs/registry.md` names the closing condition, and `.github/dependabot.yml` ignores `typescript` majors until then, so the bot does not re-propose 7 every week. When it unblocks, the upgrade is a version bump — the tsconfig needs nothing.

`@types/node`'s major is the Node major it describes, not the one we run: `.nvmrc` pins 24 (every workflow reads it via `node-version-file`; Vercel runs Node 24 LTS). Types for a newer Node let a call typecheck and still throw at runtime — bump `@types/node` and `.nvmrc` together, never one without the other.

### ESLint 10 removes the deprecated rule context — three plugins behind `eslint-config-next` have no release for it

ESLint 10 (2026-02) deleted `context.getFilename()`, `getSourceCode()`, `getPhysicalFilename()`, `getCwd()`, `parserOptions`, `parserPath` and `sourceCode.getJSDocComment()` / `isSpaceBetweenTokens()` / `getTokenOrComment{Before,After}()`. `eslint-config-next@16.3.4` declares `eslint >=9.0.0`, but it composes `eslint-plugin-react@7.37.5`, `eslint-plugin-jsx-a11y@6.10.2` and `eslint-plugin-import@2.32.0`, whose own peers stop at `^9` and whose code still calls the removed members. On ESLint 10 `pnpm lint` dies on the first file: `Error while loading rule 'react/display-name': contextOrFilename.getFilename is not a function` (`settings.react.version: "detect"` → `resolveBasedir(context)`). None of the three has an ESLint-10 release (react: jsx-eslint/eslint-plugin-react#3977 open since 2026-02, last release 2025-04; jsx-a11y: #1075 open, last release 2024-10; import: 2025-06 — `eslint-module-utils@2.14.0` added v10 support, the plugin itself did not), and `eslint-config-next@canary` still pins the same trio. pnpm installs them regardless (`strict-peer-dependencies` is off) — the `✕ unmet peer eslint@"… || ^9"` lines on `pnpm install` are this, not a broken install.

What we do (#157, part 2): `eslint.config.mjs` wraps exactly those three plugin objects in `@eslint/compat`'s `fixupPluginRules` — the ESLint team's own shim (peer `^8.40||9||10`), which hands their rules an `Object.create(context)` carrying the removed members again. Rule set and levels are unchanged (113 rules, byte-identical `--print-config` apart from the note below). The native plugins (`react-hooks`, `@next/next`, typescript-eslint, storybook) are deliberately NOT wrapped — they already use `context.sourceCode`. The shim leaves with the plugins' native releases — registry row. Two smaller v10 facts met on the way: `--print-config` now prints each rule's `meta.defaultOptions` merged into its options (`no-unused-vars: [0]` → `[0, {…defaults}]` — a serialisation change, the level is the same), and the new config-lookup-from-file algorithm still honours the root `globalIgnores([".claude/worktrees/**"])` — a nested worktree with its own `eslint.config.mjs` is skipped, verified with a probe copy.

### Stale `.next/types/validator.ts`

When you move or delete a route, `.next/types/validator.ts` can reference the deleted route by path, causing typecheck errors:
```
Cannot find module '../../app/foo/page.js'
```
Fix: `rm -rf .next && pnpm typecheck`.

### tsx static-import hoisting

This **doesn't work**:
```ts
import { config } from "dotenv";
config({ path: ".env.local" });
import { db } from "@/db";        // hoisted — runs BEFORE config()
```
The static `import` hoists above the call to `config()`. By the time `db/index.ts` reads `process.env.DATABASE_URL`, it's still undefined.

Fix: dynamic import inside `main()`:
```ts
async function main() {
  const { db } = await import("@/db");
  ...
}
main().catch((err) => { console.error(err); process.exit(1); });
```

Or use `tsx --env-file=.env.local script.ts` — Node loads env before the script runs, so static imports work.

### Top-level await in `.ts` scripts

Plain `.ts` scripts run by `tsx` are CommonJS by default. CJS doesn't allow top-level await. Wrap in `async function main()` instead.

### tsx scripts cannot import a `server-only` module

`import "server-only"` is a marker package whose default export **throws at load** ("This module cannot be imported from a Client Component module") — only the `react-server` export condition maps it to an empty file, and `tsx` runs plain Node without that condition. So a script that imports `lib/stripe.ts`, `lib/posthog-query.ts` or any other `server-only` module dies before its first line, even though nothing about it is client-side. Two ways out, both used in `scripts/`: construct the vendor client in the script itself (`new Stripe(key)` in `scrub-capi-metadata.ts`, `clerkClient()` from `@clerk/nextjs/server` — that module is NOT server-only and works under tsx), or lift the pure part into a universal module the server-only one re-exports (`lib/posthog-hogql.ts` ← `lib/posthog-query.ts`, done for `export-user-data.ts`; `lib/erase-user.ts` + `lib/posthog-erase.ts` + `lib/subscription-status.ts` take the same route for `erase-user.ts` — the db, the Stripe client and the PostHog config are injected, and `@sentry/nextjs` itself loads fine under tsx's CJS mode, `captureMessage` a no-op without `init`). Keep the env reads on the server-only side: the universal half must hold no secret of its own.

## Neon / postgres-js

### `max: 1` for serverless functions

Vercel Functions (and any serverless runtime) spin up many concurrent isolates, each holding its own connection. Without capping the per-isolate pool, a traffic burst can exhaust Neon's pooler connection limit. `db/index.ts` sets:

```ts
postgres(connectionString, { prepare: false, max: 1 });
```

`prepare: false` is for pgbouncer transaction mode (unchanged); `max: 1` keeps each isolate to a single connection. On a persistent long-running server (e.g. `pnpm dev`) this is conservative but harmless — `postgres-js` queues queries internally.

### Cache-Control on token and auth redirect endpoints

`/api/playback-token` and `/api/billing-portal` both set `Cache-Control: private, no-store` on every response. Without it, aggressive CDN or browser caching can replay a stale JWT (playback continues past trial cutoff) or a stale Stripe portal redirect (session expired). The playback-token route centralizes the header in a `NO_CACHE` constant applied to all seven response paths — if you add a new exit, include it.

## Misc

### Empty `dotenv` log noise

`dotenv@18` prints `◇ injected env (N) from .env.local` on **stderr** by default in scripts (17.x printed it on stdout with a `// tip:…` suffix; 18 dropped the tips). Not an error — just visual noise, and stdout stays clean for anything a script pipes out. It names a count and the file path only, never keys or values. Suppress with `quiet: true` in the config call or `DOTENV_QUIET=1`.

### `DOTENV_OVERRIDE` turns `.env.local` into a prod override

`dotenv@18` also reads its options from the environment: with `DOTENV_OVERRIDE` or `DOTENV_CONFIG_OVERRIDE` exported, `config({ path: ".env.local" })` **overwrites** variables that are already set. `.env.local` carries the production `DATABASE_URL`, so `DATABASE_URL=<staging> pnpm db:migrate` would silently run against production — the exact thing the migration order forbids. Never export either variable in a shell that runs `drizzle.config.ts` or the `scripts/` that load `.env.local` (none is set today — shell, rc files and `.github` were checked when 18 landed, #284/#285).

### Vercel `vercel env add` is single-environment

```bash
vercel env add NAME production preview development   # ❌ "Invalid number of arguments"
```
One environment per call. For preview environments, you also need a git branch as the next arg. Skip preview env vars until git integration is wired (currently not wired — the Vercel account can't see the GitHub `efymd9` repo).

### Public assets bypass the trial gate

Reiterating because it's the highest-impact gotcha: existing Mux assets uploaded before the policy switch have `playback_policies: ["public"]`. Mux Player ignores tokens for public IDs — the trial overlay won't kick in for those videos. New uploads use `["signed"]`. Re-upload anything you want to actually gate.

## Vercel: sensitive env vars can't be pulled back

`vercel env ls production` shows 34 of 42 variables as `Encrypted`. Those values
are **write-only**: `vercel pull` returns them empty, by design. Since
`NEXT_PUBLIC_*` are inlined into the bundle at build time, anything built
outside Vercel ships with empty public keys.

Incident #46 (2026-08-04): a CI build in a GitHub runner produced a deployment
whose Clerk middleware threw `Missing publishableKey` on every request — 500 on
the entire site, `/api/healthz` included, for ~12 minutes. Middleware runs on
every request, so a missing build-time key is not a partial failure.

**Rule: this project is built by Vercel, never by a runner.** The production
deploy workflow uploads sources and lets Vercel build; `vercel build` and
`--prebuilt` are not to be used here.
