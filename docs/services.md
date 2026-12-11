# External Services

Setup steps + service-specific quirks for Clerk, Stripe, Mux, Neon, Vercel. Cross-references: [architecture](./architecture.md), [operations](./operations.md), [gotchas](./gotchas.md).

Production prod URL: **https://matio.tv**. Stripe webhook URL on prod = `https://matio.tv/api/webhooks/stripe`, etc.

## Clerk (authentication)

**Used for**: sessions, sign-in/sign-up UI (hosted Account Portal), `user.created` + `user.deleted` webhooks (mirror in, erase out).

**SDK**: `@clerk/nextjs@7.9.x` (backend `@clerk/backend` 3.18.1). Note Clerk 7 dropped `<SignedIn>` / `<SignedOut>` — use `<Show when="signed-in">` instead (see [gotchas](./gotchas.md#clerk-7-changes)).

**Env vars**:
| Name | Where to get it |
|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Dashboard → API keys (`pk_test_…` / `pk_live_…`) |
| `CLERK_SECRET_KEY` | Same place (`sk_test_…` / `sk_live_…`) |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Dashboard → Webhooks → endpoint signing secret (`whsec_…`) |

**Local-dev shortcut**: leave the publishable/secret keys blank in `.env.local` and Clerk will write a "keyless" dev instance to `.clerk/.tmp/keyless.json` (gitignored). Useful for spinning up locally without creating an app. **Doesn't work in production** — keyless tokens are dev-only.

**Webhook setup**:
1. Dashboard → Webhooks → Add endpoint
2. URL: `https://matio.tv/api/webhooks/clerk`
3. Subscribe to `user.created` **and `user.deleted`** (the production endpoint was created with `user.created` only; the owner added `user.deleted` on 27.10.2026, #172 — account deletions in Clerk before that date never reached our database, and their remnants are erased by hand or on a later address conflict (#380), `docs/runbooks/gdpr-requests.md` §4)
4. Copy the endpoint's signing secret into `CLERK_WEBHOOK_SIGNING_SECRET`

Handler (`app/api/webhooks/clerk/route.ts`) uses `verifyWebhook(req)` from `@clerk/nextjs/webhooks` (not `/server`). It picks up the secret from env automatically.

**`user.deleted` = our art. 17 GDPR erasure.** Deleting the account in Clerk (UserProfile → "Delete account", the dashboard, or an owner-run erasure request — always Clerk, never SQL) is the one trigger; the handler runs `DELETE FROM users WHERE id = <clerk id>` and the FK actions in `db/schema/*` take the rest (CASCADE: `subscriptions`, `watch_progress`, `watch_days`; SET NULL: `trial_sessions`, `visitors`, `marketing_links.created_by`), plus an explicit delete of `show_reminders` rows for the account's address (that table keys on the email, not the account). Idempotent: a redelivery for an already-erased user is a 200 no-op. Two things happen BEFORE the `users` DELETE (#164): a live Stripe subscription is set to `cancel_at_period_end: true` (best-effort — a Stripe failure is logged and sent to Sentry by id, never the address, and the erasure still completes; the cancel request is repeated harmlessly on a retry), and the account's `stripe_customer_id` is written to `erased_customers` — the tombstone that stops the customer's later Stripe webhooks from re-creating the account through `claimGuestCheckout` (see [Stripe → account erasure](#stripe-subscriptions)). The tombstone write is NOT best-effort: if it fails, the handler 500s and Clerk retries, because without it the erasure is reversible. Full map: the `/gdpr` skill → `references/data-map.md`.

**Production instance**: live as of 2026-05-27 on the custom domain `clerk.matio.tv` / `accounts.matio.tv`. DNS records (`accounts`, `clerk`, `clk._domainkey`, `clk2._domainkey`, `clkmail`) are CNAMEs configured at Namecheap. Keys (`pk_live_…`, `sk_live_…`) and a fresh webhook signing secret are in Vercel production env.

**Authorized parties (`azp` check, #100)**: `clerkMiddleware` in `proxy.ts` verifies the session token's `azp` claim (the browser origin the token was minted for) against an allowlist, so a token minted for any other origin on the same Clerk instance is refused by the web AND by `/api/v1`. `lib/authorized-parties.ts:resolveAuthorizedParties(process.env)` builds the list at deploy from `VERCEL_PROJECT_PRODUCTION_URL` (Vercel's own variable: the project's shortest production domain) plus `NEXT_PUBLIC_APP_URL` when it is an https origin, plus the hard-pinned `SITE_URL` (`lib/seo.ts`) — and applies it only where `VERCEL_ENV === "production"`. What is authorized where: **prod** → `https://matio.tv` + `https://www.matio.tv` (a custom domain gets its `www.` twin); **staging** → `https://matio-staging.vercel.app` plus the same two matio.tv origins (the bench is the production deployment of its own project, so it qualifies; no www twin for a `*.vercel.app` host; the apex is a harmless extra there — a matio.tv token is signed by the other instance); **Vercel previews and localhost → no list at all** (`undefined` = Clerk verifies exactly as before) — preview URLs are minted per commit and cannot be enumerated, and a fixed list would sign the reviewer out of every preview. Garbage in a variable is skipped; `SITE_URL` is pinned in because a VALID but wrong value (the system variable naming the legacy `matio-ten.vercel.app` alias, say) would otherwise yield a list without the apex, and `TokenInvalidAuthorizedParties` is not a handshake reason — every prod request would be signed out. **Native tokens**: `@clerk/backend` ≥3.x (3.17.1 installed) rejects a token with NO `azp` when a list is set — and the app's `@clerk/expo` Bearer tokens carry none (no browser Origin at mint) — so on **`/api/v1/*` only** the per-request options callback withholds the list when the header token Clerk is about to verify has no `azp` (`authorizedPartiesForRequest`); such a token still passes the signature/expiry/issuer checks, and a browser-minted token (always with `azp`) replayed as a Bearer is still held to the list. The header is read exactly as Clerk's `parseAuthorizationHeader` reads it (case-sensitive `Bearer`, a bare value is the token, any other scheme is none): when Clerk finds a header token it verifies that and never the cookie, so withholding the list on a header token can never relax the check on a cookie session — a looser reading would. Everywhere else (`/`, `/watch`, `/admin`, the web's own `/api/*`) the list always applies. A refused token is a signed-out request (no handshake): admin routes bounce to sign-in, `/api/v1` Bearer routes answer 401. Adding a domain to a project changes the list on the next deploy; nothing to configure in the Clerk dashboard.

**Pay-first prerequisites (enabled 2026-06-10)**: the production instance has **"Email verification code" sign-in enabled** (Configure → User & authentication → Email). This is load-bearing for `PAY_FIRST_CHECKOUT`: guest-checkout accounts are created via the Backend API with `skipPasswordRequirement: true` — passwordless — so the email code is their **only** credential (second devices, lost-cookie webviews, the `/welcome` fallback). Do NOT disable the Password strategy: existing accounts keep theirs. The `/welcome` auto sign-in uses `signInTokens.createSignInToken` (server) + the signal-based `signIn.ticket()/finalize()` (client) — if Clerk bot protection is ever enabled, re-verify the ticket flow on `/welcome`.

**Sign in with Apple and Google in the app (#277)**: native, through `@clerk/expo`'s own hooks — `useSignInWithApple` (`@clerk/expo/apple`, peer `expo-apple-authentication`: Apple's identity token → `oauth_token_apple`) and `useSignInWithGoogle` (`@clerk/expo/google`, native module `@clerk/expo-google-signin`: Google's id token → `google_one_tap`). Three switches, all of which must be on (`mobile/src/auth/social.ts`):
| Switch | Where | Notes |
|---|---|---|
| `APP_SOCIAL_SIGNIN` | **Vercel** (prod), read per request by `/api/v1/config` → `socialSignIn` | A comma-separated list: each of `apple` and `google` switches its provider on (case and spaces forgiven); unknown words are ignored — `apple,gogle` = Apple only; unset or empty = both off. One global value: it turns the buttons on for EVERY installed build at once, TestFlight included (they all read prod), with no store release. On iOS Google never shows without Apple (App Store 4.8). Not before the `/privacy` PR of #277 merges; with `apple` on prod while a public App Store build exists — only once the three `APPLE_*` revocation variables below are set (#407, `docs/registry.md`) |
| `EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID` | **EAS env** `production` (build time) | The Web OAuth client Clerk's Google connection already uses (custom credentials) — the token's audience. Not a secret |
| `EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID` | **EAS env** `production` (build time) | An iOS OAuth client for bundle `tv.matio.app`, in the SAME Google Cloud project as the Web client. `mobile/app.config.ts` copies both ids into `extra` (where Clerk's hook reads them in a release build) and derives the reversed-id URL scheme for `@clerk/expo-google-signin`'s plugin (`EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME` overrides it). Without both ids — or with a scheme that is not the reversed iOS id (an id missing Google's `.apps.googleusercontent.com` suffix, a mistyped override) — the build simply has no Google button: Google's SDK would raise an uncatchable native exception on the tap |

Clerk Dashboard (production): Native applications → iOS — App ID prefix (Team) `MTFRZQ8SRX`, bundle `tv.matio.app`; SSO connections → **Apple** enabled for sign-up and sign-in (for the web's Apple button too — custom credentials: Services ID, Team, Key ID, `.p8`); **Google** on custom credentials with the iOS client id registered alongside the Web one. Apple Developer: Sign In with Apple on the App ID `tv.matio.app` (the app's entitlement — `ios.usesAppleSignIn` + the plugins — forces a new provisioning profile, so the first EAS build after it is interactive). Clerk links a Google / Apple sign-in to an existing account by its verified address; an Apple «Hide My Email» relay address is a new account (`docs/registry.md`).

**Sign in with Apple revocation on «Delete account» (#407, App Store 5.1.1(v))**: Clerk does not revoke an Apple grant and holds nothing to revoke it with — the native flow hands it Apple's identity token only, and `/auth/revoke` takes a refresh or access token, which only an authorization-code exchange yields (evidence in #407). So for an account with an Apple external account the app asks Apple's sheet for a fresh authorization code at «Delete account» (`mobile/src/auth/apple-revocation.ts`) and sends it in the body. The sheet comes BETWEEN the first confirmation and the final «Delete permanently» (the owner's option (а), PR #427): a cancelled sheet stops the deletion with no request; a sheet that fails, passes its 2-minute deadline or answers for another Apple Account than the linked one (the credential's `user` vs the Apple external account's `providerUserId` in Clerk — the code is dropped) leads to the final question worded that Matio stays connected to the Apple Account, and confirming sends no code (that «no Apple Account on the device» arrives as a failure, not a cancellation, is unverified — a gate of the device check, `docs/registry.md`); the route, after erasing our side and side by side with the Clerk user's deletion (not in front of it — the app's request has a 45s deadline), exchanges it at `appleid.apple.com/auth/token` and revokes the refresh token at `/auth/revoke` (`lib/apple-revoke.ts`; client_id = the App ID `tv.matio.app`, no `redirect_uri`; plain `fetch`, 5s each, no retries, never throws — the deletion never depends on it). The client secret is an ES256 JWT signed per request with:
| Variable | Where | Notes |
|---|---|---|
| `APPLE_TEAM_ID` | **Vercel** (prod; staging only for a rehearsal) | The 10-character team that owns `tv.matio.app` (`MTFRZQ8SRX` today — it changes with an App Transfer to the LTD, #99, hence a variable). The JWT's `iss` |
| `APPLE_SIGN_IN_KEY_ID` | **Vercel** (prod) | The Key ID of a Sign in with Apple key (Apple Developer → Keys) whose primary App ID is `tv.matio.app`. The JWT's `kid`. The key Clerk's web Apple connection already uses can serve if it is configured that way |
| `APPLE_SIGN_IN_PRIVATE_KEY` | **Vercel** (prod), **secret** | That key's `.p8` — pasted as downloaded (real or `\n`-escaped newlines) or base64 of it (the `MUX_SIGNING_KEY_PRIVATE_KEY` convention) |

Any of the three unset → the revocation is skipped (`apple: {status: "skipped_unconfigured"}` in the route's `account delete: done` line) and deletion works as before; when the request did carry a code, that skip is also a Sentry warning tagged `userId` + `step: "apple"` (no code, no token) — an Apple grant that stayed. A failure (`apple: {status: "failed", step, httpStatus, appleError}`) is also a Sentry warning tagged `step: "apple"`: `invalid_client` = wrong key / Key ID / Team ID; `invalid_grant` = the code expired (5 minutes) or was already used. Only «Delete account» in the iOS app can revoke — the Android app (no native Apple flow: its final question says Matio stays connected), the Clerk dashboard, the `user.deleted` webhook and `pnpm erase-user` have no code (`docs/runbooks/gdpr-requests.md` §4).

**Localization**: `@clerk/localizations@^4.6.7` provides per-locale string bundles. `app/layout.tsx` passes `enUS` to `ClerkProvider`'s `localization` prop — the site is English-only since #445 (it used to pick `esES` for Spanish visitors). Every Clerk-rendered surface — sign-in/sign-up modal, UserButton dropdown, validation copy — picks it up. The Expo app is separate: it passes `locale: "en"` to `signUp.create` — English-only since #447 (see the mobile rule in CLAUDE.md).

**Branding (dashboard only, free plan — set 23.09.2026, #276)**: Application settings → name **Matio** (was `matio`: Clerk's default emails print it three times and it names the email sender), logo **and** favicon = `app/icon.png` (the gold M on black — legible on the white default email and on the dark portal alike; the gold wordmark is not, on white), support email `maksym@matio.tv` (shown by Clerk components and `{{support_email}}` in emails). Customization → Avatars: marble background `#E6B366` with an `#241205` silhouette (was Clerk purple + white) — the default avatar in the site's user menu. Account Portal → Customization: colour mode **Dark**, dark primary `#E6B366`, dark background `#0F0A07` (`accounts.matio.tv` is where a signed-out `/subscribe` and the admin sign-in land). Known limit: the portal takes no primary-*foreground* colour, so its primary buttons print white on gold (≈1.9:1) — the site's own Clerk modals are unaffected, `ClerkProvider` sets `colorPrimaryForeground`. Still Clerk's on the free plan: the layout and copy of every email and the «Secured by Clerk» mark — both are Pro. The eight Matio email templates are built and waiting in `infra/clerk/email-templates/` (not applied — see its README).

## Stripe (subscriptions)

**Used for**: subscription billing, Checkout, Customer Portal.

**SDK**: `stripe@23.x` (Node, API `2026-09-30.endive`, pinned in `lib/stripe.ts`). Be aware of moved fields — see [gotchas](./gotchas.md#stripe-api-2024-moves).

**Env vars**:
| Name | Where to get it |
|---|---|
| `STRIPE_SECRET_KEY` | Dashboard → Developers → API keys (`sk_test_…` / `sk_live_…`) |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Dashboard → Developers → API keys (`pk_test_…` / `pk_live_…`). **Must match the secret key's mode.** Powers in-site **Embedded Checkout** on `/checkout` (the `@stripe/stripe-js` loader). NEXT_PUBLIC → inlined at **build** time, so it must be set in Vercel **before** the deploy that wants embedded. **Unset → graceful fallback**: the checkout actions create a hosted session and the `/checkout` page full-navigates to `checkout.stripe.com` exactly as before (no breakage, just not in-site). |
| `STRIPE_WEBHOOK_SECRET` | Dashboard → Developers → Webhooks → endpoint signing secret (`whsec_…`). **Different per environment.** Local `stripe listen` prints a different one than the dashboard endpoint. |
| `STRIPE_PRICE_MONTHLY` | The **Premium** tier (#537) — the recurring **$25/mo** membership every subscriber before #537 holds, charged at checkout; printed by `pnpm stripe:setup` in a fresh sandbox. The name is kept (the build guard, Vercel, the mirror and the docs know it); it is still the only price the production build guard requires. |
| `STRIPE_PRICE_STANDARD` | Optional (#537) — the **Standard** tier, $14.99/mo; printed by `pnpm stripe:tiers --apply`. Unset = Standard is not offered. A checkout asking for it (`/checkout?tier=standard`) silently sells Premium only while ONE tier is on sale; with more than one on sale an unoffered tier goes back to the `/subscribe` chooser instead (#552, `lib/checkout-gate.ts`). |
| `STRIPE_PRICE_SUPERFAN` | Optional (#537) — the **Superfan** tier, $49/mo; printed by `pnpm stripe:tiers --apply`. Same rule: unset with one tier on sale, `/checkout?tier=superfan` buys Premium; with more than one on sale, the `/subscribe` chooser. Two of the three price vars must never hold the same id: the production paid-mode build fails (`duplicateTierPriceVars`, `next.config.ts`), and at runtime the id stays with Premium. |
| `STRIPE_PORTAL_CONFIGURATION` | Optional (#537) — the id (`bpc_…`) of the API-created Customer Portal configuration that lets a subscriber switch plans; printed by `pnpm stripe:tiers --apply`. **The launch switch**: unset = `/api/billing-portal` opens the account's default configuration, exactly as before; unsetting it and redeploying is the rollback. Read only while payments are on. Together with more than one offered tier it also shows "Change plan" on `/subscribe` (a running subscription only) and the plan-switch sentence on `/support` (`lib/billing-portal-config.ts`). |
| `TIER_GREETINGS_ENABLED` | Optional (#537) — `=1` only (anything else, unset included = off). Lists the greeting perks on the tier chooser (Premium's monthly greeting and request, Superfan's extra greetings). **Set it together with the tier price vars at the launch** (runbook «Запуск витрины тарифов», step 7 — done in production and on staging on 2026-12-11): the 2026-12-11 Terms edition (#555) names the greetings, and they are delivered by hand — the owner emails each video to the member's account address, requests come to maksym@matio.tv; no code sends, stores or tracks a greeting (`lib/tier-greetings.ts` holds the facts the legal pages state). Unsetting it hides the perks from the chooser only — §5 keeps promising them. Read per request on the server; the client gets a boolean. |
| `NEXT_PUBLIC_APP_URL` | Origin used in Checkout `return_url` (embedded) / `success_url` + `cancel_url` (hosted). `http://localhost:3000` locally; `https://matio.tv` in prod. |

**The app can be free while the site charges (#476)**: `APP_FREE_WITH_ACCOUNT=1` in **Vercel** (runtime read, bind-at-deploy; only the exact value `1` switches it on) makes `/api/v1` answer as if payments were off — `lib/api/v1.ts:appPaymentsEnabled()` is `PAYMENTS_ENABLED=1` and NOT this lever, and it alone feeds `/v1/config` (`flags.paymentsEnabled`, `signupGate`), the app's token route and the app's progress / retention writes. Any account plays everything in the app; without one nothing plays (`signupGate: after_episodes`, `APP_SIGNUP_GATE_EPISODES` defaulting to **0** under the lever). The web, Stripe and the webhooks never read it. Installed builds switch with no store release — every EAS build reads the prod `/v1/config`. A temporary owner move for App Store review (`docs/registry.md`).

**The tiers (#537)**: three tiers, one monthly interval — Standard $14.99 (`STRIPE_PRICE_STANDARD`), Premium $25 (`STRIPE_PRICE_MONTHLY`), Superfan $49 (`STRIPE_PRICE_SUPERFAN`); the list prices live in `lib/subscription-tiers.ts` (`TIER_SPECS`, cents), Stripe stays authoritative for what is charged. A tier is offered iff its variable is set. **Changing a tier's price** = a new Stripe price id in the variable **and** `TIER_SPECS[tier].priceCents` in the same PR; the checkout logs `checkout: tier price amount differs from the tier table` (ids + tier key) when a created session's `amount_subtotal` disagrees with the table — it never blocks the sale. Checkout flow: `/checkout?tier=<key>` → the client passes it raw → `createCheckoutSession` → `resolveCheckoutPrice` (`lib/checkout-session.ts`) picks the price; anything that is not an exact offered key buys Premium. The tier is never written into `subscription_data.metadata` (the price is the truth). Meta `content_ids` stays `["matio-membership"]` for every tier; `InitiateCheckout` / `checkout_started` values follow the tier (14.99 / 25 / 49) and `checkout_started` carries `subscription_tier`. The mirror writes `subscriptions.tier` from the subscription's price; a portal plan switch updates the row in place.

**The tiers' Stripe objects — `pnpm stripe:tiers`** (`scripts/stripe-tiers-setup.ts` over `lib/stripe-tiers-setup.ts`): `STRIPE_SECRET_KEY=sk_… pnpm -s stripe:tiers --premium-price <id>` — the key from the shell only (never `.env.local`), dry run by default, `--apply` to write. It checks the live Premium price (active, usd, monthly, 2500, tax-exclusive; refuses otherwise), creates the products `matio_standard` / `matio_superfan` (custom ids, `tax_code` copied from Premium's product) and their prices (lookup keys `matio_standard_monthly` / `matio_superfan_monthly`, `metadata.tier` + `metadata.plan=monthly`, tax-exclusive), stamps `metadata.tier=premium` on the live price (the only write that price ever gets), and creates or updates OUR portal configuration (found by `metadata.matio_config=tiers`): the default configuration's cancel / payment-method / invoice / customer settings copied, plus plan switching between the `--portal-products` tiers (`--proration`, `--downgrade`). It never archives a price, never moves a lookup key and never writes the default configuration — it refuses (exit 3, nothing written) if the default already allows plan switching or does not cancel at period end. Then a read-only audit of live subscriptions (on a tier price / another price / several items / a schedule — ids of the non-conforming ones). Re-runnable; a second run reports nothing to do. Exit codes 0 / 1 (a write or read failed) / 2 (arguments) / 3 (refused). Ordering, staging rehearsal and rollback: [runbooks/subscription-tiers.md](./runbooks/subscription-tiers.md). `pnpm stripe:setup` is single-plan legacy from then on — it refuses once anything carries `metadata.tier`.

**One-time setup**:
1. Drop a `sk_test_…` into `.env.local`.
2. `pnpm stripe:setup` (scripts/stripe-setup.ts) — idempotently creates the "Matio Membership" product + a **$25/mo** price tagged `metadata.plan=monthly` and prints the id. If a stale active price exists at a different amount (the legacy $38, or the older $9.99) the script archives it and creates a new one — Stripe prices are immutable, so the amount cannot be patched in place. There is no trial product and no second line item: the membership is charged at checkout (#207).
3. **Customer Portal** — Dashboard → Settings → Billing → Customer portal. Enable "Cancel subscriptions" (mode: at period end). This is what makes the "Manage subscription" button work. Leave "Customers can switch plans" OFF in the Dashboard: plan switching lives in the API-created tiers configuration (`pnpm stripe:tiers`, `STRIPE_PORTAL_CONFIGURATION`), and the setup script refuses to run while the default allows it.
4. **Local webhook**: `stripe listen --forward-to localhost:3000/api/webhooks/stripe` → it prints a `whsec_…` → paste into `.env.local` `STRIPE_WEBHOOK_SECRET`.
5. **Prod webhook**: Dashboard → Developers → Webhooks → Add endpoint → `https://matio.tv/api/webhooks/stripe` → subscribe to:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `invoice.paid`
   - `invoice.payment_failed`
6. Copy that endpoint's signing secret to Vercel as `STRIPE_WEBHOOK_SECRET` (different value from local).

**Live mode (current)**: production has been on `sk_live_…` since 2026-05-27. Current live artifacts:
- Product `prod_UatJzLBiTYS8pS` ("Matio Membership")
- Price `price_1UDhk3CGXbzphNyzGUObyyrc` — **$25/mo USD**, `tax_behavior=exclusive` (since 2026-09-09; the legacy $38/mo `price_1TbhWl…` and the one-time $1 trial price are archived)
- Webhook endpoint `we_1Tbdh2CGXbzphNyzsw1zWSZf` → `https://matio.tv/api/webhooks/stripe` (apex, not www — Stripe doesn't follow 307 redirects, so a webhook URL on the www subdomain silently fails since www → apex)

**Stripe Tax**: `tax/settings.status = active`, head office GB. The live price carries `tax_behavior=exclusive` (VAT/GST added on top of $38). `startCheckout` passes `automatic_tax: { enabled: true }` + `customer_update: { address: "auto", name: "auto" }` + `billing_address_collection: "required"` so Checkout collects the billing address, computes tax, and persists the address on the Customer for renewal invoicing. **It collects $0 until a tax registration is added** in Dashboard → Tax → Registrations — the operator (DEEP ORDINARY LTD since 2026-08; Stripe account entity still pending migration) is not yet VAT/OSS-registered, so the verified 2026-05-28 test charge was a flat $38.00 with `tax = null`. The address is captured regardless, so tax switches on automatically once a registration exists; no code change. Flip `tax_behavior` to `inclusive` on the price (one Stripe API call) if you later decide to absorb VAT instead of stacking it on top.

**EU 14-day withdrawal waiver**: `startCheckout` also passes `consent_collection: { terms_of_service: "required" }` + a localized `custom_text.terms_of_service_acceptance` so EU/UK consumers must tick a box acknowledging immediate digital-content supply (loss of the 14-day right) before paying. This requires a **Terms of service URL** set in Dashboard → Settings → Public details (`https://matio.tv/terms`) — without it the API rejects the param. Privacy policy URL is set there too (`https://matio.tv/privacy`).

**Pay-first guest checkout (`PAY_FIRST_CHECKOUT=1`, flag set since 2026-06-10; unreachable from the player since #462 and closed while more than one tier is on sale — production since 2026-12-11, `lib/checkout-gate.ts`, #552)**: `startGuestCheckout` creates subscription-mode Checkout Sessions with **no `customer` and no `customer_update`** — Stripe auto-creates the Customer from the email typed on the hosted page (this is Stripe's default for subscription mode; `customer_creation` is a payment-mode-only param). The browser is bound via `client_reference_id` = the httpOnly `checkout_claim` cookie. Tax/waiver/locale params are identical to the signed-in flow. Env: `PAY_FIRST_CHECKOUT` (`1` = on; absent/anything else = auth-first flow; Vercel **Production** only — flip + redeploy).

**No-code Customer Portal login page** (active): `https://billing.stripe.com/p/login/dRm6oG0Yy1Ea9FHeNt0Jq00` — customers authenticate with email + one-time code (the email must match the Stripe Customer's, which guest checkout always sets). This is the account-less cancel safety net for pay-first buyers who never sign back in. It uses the account's DEFAULT portal configuration (the tiers configuration sets `login_page.enabled: false`); customers can cancel/update card/view invoices but not change their email — and, there, not switch plans.

**`/api/billing-portal` and the tiers configuration (#537)**: with `STRIPE_PORTAL_CONFIGURATION` set (and payments on) the session names it; `?flow=plan` opens the plan-switch screen on the person's live subscription (`flow_data.subscription_update`). A refusal steps down — the configuration without the deep link (warn `billing-portal: plan flow refused`, ids + code), then the default configuration (warn + Sentry warning, tag `fallback:portal_default`) — so a wrong or archived configuration id never strands a subscriber without cancel. Any other failure lands on `/support` as before. A downgrade at period end is a subscription schedule at Stripe; the mirror follows it on the day (`customer.subscription.updated`) — `subscription_schedule.*` events are deliberately not subscribed.

**Account erasure (Clerk `user.deleted` → Stripe, #164)**: the erasure handler (`app/api/webhooks/clerk/route.ts`) makes one Stripe call on the happy path — `subscriptions.update(<id>, { cancel_at_period_end: true })` on the account's live subscription (5s request timeout; idempotent at Stripe, so a Clerk redelivery re-sets the same flag). Only when Stripe REFUSES it (#537 — a pending plan change is a subscription schedule that owns the subscription) does it retrieve the subscription, release its schedule (`subscriptionSchedules.release`, the pending change dropped) and retry the cancel once — the retrieve and the release are single attempts. The viewer keeps the period they paid for; nothing is charged after it. The Customer object (email, billing address, invoices) is deliberately left in place — invoices are Stripe's own tax records either way (art. 17(3)(b)), and whether to `customers.del` the rest is an owner decision tracked in `docs/registry.md`. What makes the erasure stick on the Stripe side is the `erased_customers` tombstone: every later webhook for that customer (the cancel-at-period-end update, `customer.subscription.deleted` at period end, anything else) reaches `mirrorSubscription` with no local user, and a guest (`metadata.guest = "1"`) subscription would otherwise be re-claimed into a fresh Clerk user + `users` row — `isErasedCustomer` (`lib/guest-checkout.ts`) is asked first, in the mirror AND on `/welcome`, and the event is consumed with a warn by id. Nothing about this branches on `PAYMENTS_ENABLED`.

**Test mode → Live mode flow** (for reference / re-running): swap `sk_test_…` for `sk_live_…`, run `pnpm stripe:setup` against live (idempotent product + price create), create the live webhook endpoint, repush all env vars. The Stripe accounts (test/live) are separate.

**Stripe CLI install on macOS** (when `brew install stripe/stripe-cli/stripe` fails because Xcode CLT is outdated):
```bash
curl -fsSL -o /tmp/stripe.tar.gz \
  https://github.com/stripe/stripe-cli/releases/download/v1.40.9/stripe_1.40.9_mac-os_arm64.tar.gz
tar -xzf /tmp/stripe.tar.gz -C /tmp
mv /tmp/stripe /opt/homebrew/bin/stripe
chmod +x /opt/homebrew/bin/stripe
stripe login
```

## Mux (video)

**Used for**: direct uploads, transcoding, signed playback, signed thumbnail stills. Webhook types we care about: `video.asset.created` (since #512 — fills an empty `mux_asset_id` on a row still `processing`, the "transcoding" state; since #542 it also records a replacement's new asset in `mux_pending_asset_id`), `video.asset.ready` (promotes a replacement in one write, #542), `video.asset.errored`. The logic is `lib/episode-asset.ts`; the route answers 503 only when the asset lookup that decides "is this the replacement?" fails. `video.asset.deleted` is not handled (registry).

**SDK**:
- `@mux/mux-node@15` (server; since v15 the same artifact as `@mux/ts`, the old name is a v15-only alias — see gotchas → «Mux SDK 14+», move tracked in #289)
- `@mux/upchunk@3` (browser uploader)
- `@mux/mux-video-react@0.31` (headless video element used for the main player chrome)
- `media-chrome@4.19` (player chrome primitives — `MediaController`, `MediaPlayButton`, `MediaTimeRange`, etc.; menu primitives live at `media-chrome/react/menu`)
- `@mux/mux-player-react@3.13` (retained only for the auto-playing hero preview on `/`)

**Env vars**:
| Name | Where to get it |
|---|---|
| `MUX_TOKEN_ID` | Dashboard → Settings → Access Tokens. Needs Mux Video read+write. |
| `MUX_TOKEN_SECRET` | Same — only shown once at creation. |
| `MUX_WEBHOOK_SIGNING_SECRET` | Dashboard → Settings → Webhooks → endpoint signing secret. |
| `MUX_SIGNING_KEY_ID` | Dashboard → Settings → Signing Keys → "Key ID". |
| `MUX_SIGNING_KEY_PRIVATE_KEY` | The private key downloads as a PEM. **Base64-encode the whole PEM** (newlines and all) and put it in env. We decode in `lib/mux-token.ts`. |

**Why base64?** Multi-line PEM in env vars is fragile across hosting platforms (some strip/escape newlines). `base64 -i key.pem | tr -d '\n'` collapses it to a single string.

**Mux Data (watch-time / engagement analytics)**: Mux's analytics product. Env var `NEXT_PUBLIC_MUX_DATA_ENV_KEY` — the per-environment **Env Key** from the Mux dashboard (Settings → Data / the environment's Env Key). **Public** client-side token, distinct from `MUX_TOKEN_*` / signing key; safe to ship to the browser. Wired onto `<MuxVideo>` (`components/watch/player.tsx`) and the hero `<MuxPlayer>` (`components/site/hero-banner.tsx`) via `envKey`. **Consent-gated**: the player passes `disableTracking`/`disableCookies` and omits `envKey` unless the key is set AND `cookie_consent.marketing===true` (`lib/use-marketing-consent.ts`), so no beacons/viewer-id cookies fire pre-consent. Signed playback is unrelated to Mux Data (beacons are client-side). Leave the key blank to keep Mux Data fully off. Metadata sent: `video_id` (episode id / show slug for hero), `video_title`, `video_series` (show), `player_name` (`matio-watch` vs `matio-hero`). Watch-time, unique viewers, completion and rebuffering/QoE then appear in the Mux dashboard → Data.

**Mux Data in the Matio admin** (`/admin/analytics` "Watch time · Mux Data"): pulls real watch-time / views / unique viewers + per-show breakdown from the **Mux Data API** server-side (`lib/mux-data.ts`, plain fetch + HTTP Basic auth, cached 5 min). Needs a Mux access token with **Mux Data: Read** permission — `MUX_DATA_API_TOKEN_ID` + `MUX_DATA_API_TOKEN_SECRET` (**secret**, server-only, distinct from the env key and the video token). Create it at Mux dashboard → Settings → Access Tokens (tick *Mux Data → Read*) for the production environment. The query excludes the hero (`filters[]=!player_name:matio-hero`) so numbers reflect real content viewing. Best-effort: unconfigured → a "connect" hint, a 401/403 → a "token needs Mux Data: Read" hint, never breaks the page. Watch time is returned in milliseconds. Note Mux Data is a few minutes behind real time and a "view" coalesces pause/resume within 60 min.

**Dual use**: `MUX_SIGNING_KEY_PRIVATE_KEY` is also used as the HMAC salt in `lib/trial.ts:hashClientIp` for the trial-creation IP rate-limit bucket. No raw client IPs are stored — only the SHA-256 HMAC. If you rotate the Mux signing key, existing `trial_sessions.ip_hash` values become inert (the bucket key changes), which is fine: legitimate users get fresh trial budgets and the prior abuse window is closed.

**Per-tier quality cap (#537)**: playback tokens carry the top-level JWT claim `max_resolution: "1080p"` unless the viewer holds a Premium or Superfan subscription (`activeSubscriptionTier` → `playbackQualityForTier`, in the subscriber branch of both token routes only). Free / member / hero tokens and Standard subscribers are capped. Verified live against a real stream (#537): `"720p"` removes the 1080p rendition from the manifest, `"1080p"` leaves it, the claim combines with `asset_start_time` / `asset_end_time`, an unparseable value is a 400 from Mux — so the value comes from a closed set in code, never from input. Storyboard and thumbnail tokens carry no cap; a public playback id is never capped. **Ingest stays 1080p** (`max_resolution_tier` default): with today's 1080p masters the cap changes nothing visible. 4K ingest (`max_resolution_tier: "2160p"`) is a separate, owner-gated PR (cost), after the pre-4K tier audit.

**Webhook setup**: Dashboard → Settings → Webhooks → URL = `https://matio.tv/api/webhooks/mux`. Mux delivers all event types — handler ignores the ones it doesn't care about.

**Local webhook**: Mux doesn't have a `stripe listen`-equivalent. Use an `ngrok` tunnel (`ngrok http 3000`) and point a separate Mux webhook at the ngrok URL. Webhook secret will be different from prod.

**Public vs Signed playback policy**: new uploads use `playback_policies: ["signed"]` (see `app/admin/actions.ts:createMuxUpload`). Signed playback IDs require a valid JWT — that's what gates the paywall. Old uploads with `playback_policies: ["public"]` play **without a token** even if we issue one — Mux Player just ignores it. To gate existing assets, either re-upload or add signed playback IDs via the Mux API (TODO: write a migration script if needed).

**Test mode**: Mux distinguishes between environments at the dashboard level (top-left switcher). Each environment has its own tokens, signing keys, webhooks.

**Production hardening — referrer restrictions on the signing key**: Mux lets you bind a signing key to specific referrer domains via the dashboard (Settings → Signing Keys → Edit → Domain restrictions). Add `matio.tv` (the production custom domain) so a leaked playback JWT — for example one extracted from the auto-playing hero preview on `/` — can't be used from any other origin. The hero preview's TTL is already capped at `TRIAL_DURATION_SECONDS` (see `app/(public)/page.tsx`), but referrer-binding is what stops an attacker from streaming the same asset from their own page during the 60-second window.

## Neon (Postgres)

**Used for**: the application database via Drizzle ORM.

**SDK**: `postgres@3.4` driver via `drizzle-orm/postgres-js`.

**Env vars**:
| Name | Where to get it |
|---|---|
| `DATABASE_URL` | Neon console → Connection Details → **Pooled connection** string. Must include the `-pooler` subdomain and `?channel_binding=require&sslmode=require`. |

**Project context** (already provisioned): project id `little-base-06482402`, org owner account (`org-bitter-breeze-88568674`), region `aws-eu-central-1`, Postgres 18. Pooled endpoint: `ep-jolly-base-alxh3o8i-pooler.c-3.eu-central-1.aws.neon.tech`.

**Driver config** (`db/index.ts`):
```ts
postgres(connectionString, { prepare: false, max: 1 });
```
`prepare: false` is **required** for pgbouncer transaction-pool mode (the pooled endpoint). Without it you'll see prepared-statement errors under load. `max: 1` caps each serverless isolate to a single connection so traffic bursts don't exhaust Neon's pooler limit — see [gotchas → Neon / postgres-js](./gotchas.md#neon--postgres-js).

**Migrations**: Drizzle schemas in `db/schema/*.ts`. `drizzle.config.ts` uses the same `DATABASE_URL`. See [operations.md → DB migrations](./operations.md#db-migrations).

**Neon MCP**: agents can query / introspect the DB via MCP tools (`mcp__Neon__run_sql`, `mcp__Neon__list_projects`, etc.) when configured. Useful for one-off debugging without dropping into psql.

## Vercel (hosting)

**Used for**: production hosting + preview deployments.

**Account**: `mad-matttts-projects/matio` (project id `prj_bT5c7cdVTRzAIPX7uLGYjQLBF5EI`, team id `team_UHZkCJeZjplSYAOzioSexjBo`).

**Production aliases**: `https://matio.tv` (stable alias) + immutable URL per deployment.

**CLI setup** (one-time):
```bash
npm i -g vercel
vercel whoami   # triggers device-code login if unauthenticated
vercel link --yes
```

**Env var push** (per variable, per environment):
```bash
echo -n "value" | vercel env add NAME production
```
Can't pass multiple environments in one call. For preview, you also need a git branch arg — skip until git integration is set up.

**Redeploy** to pick up env var changes: publish a release, or re-run the deploy workflow manually (Actions → `deploy-production` → Run workflow). Existing deployments keep their snapshot of env vars — only the **next** deploy picks up changes.

**GitHub auto-deploy**: wired. Production deploys come from a published GitHub Release via `.github/workflows/deploy-production.yml` (approval-gated by the `production` GitHub Environment); merging to `main` deploys the staging project. Deploy model and emergency paths: the `/devops` skill.

**Build settings**: framework auto-detected as Next.js. Routes are dynamic (`ƒ`) by default since they hit DB / cookies.

**Cron** (`crons` in `vercel.json`): one job — `/api/cron/retention` daily at 04:10 UTC (after the 03:40 `db-backup`, so the night's dump still holds what the run deletes for the backup's own 35 days). Vercel calls the path with GET and `Authorization: Bearer <CRON_SECRET>`; the route (`app/api/cron/retention/route.ts`) refuses anything else and refuses EVERYTHING while `CRON_SECRET` is unset — fail closed, nothing deleted, 401s in the cron log. The windows themselves live in `lib/retention.ts` and are copied from `/privacy` §6.

**Env var**: `CRON_SECRET` — generate like `FLAGS_SECRET`; set on **both** projects (prod + staging), because `vercel.json` — and therefore the cron — is shared. Hobby-plan crons run once a day within the scheduled hour; the job is idempotent, so a late or doubled invocation is harmless. Runs are visible in the project's Cron Jobs tab and as the `retention: run complete` log line (counters per table).

## Vercel Blob (show artwork)

**Used for**: admin-uploaded poster + hero images on shows. Videos stay on Mux; Blob is images only.

**Store**: `matio-blob` — region **Frankfurt** (co-located with the `fra1` functions and the UK-based admin doing uploads; reads are CDN-edge-cached either way), access **Public** (required: the public pages render these URLs through `next/image`, which fetches them with no auth). Region and access are fixed at store creation.

**Setup** (one-time, already done for prod):
1. Vercel dashboard → **Storage → Create → Blob** → name it, pick Frankfurt, Public access.
2. **Connect** the store to the `matio` project — this injects `BLOB_READ_WRITE_TOKEN` into Production/Preview/Development automatically.
3. Locally: `vercel env pull` (or copy just the `BLOB_READ_WRITE_TOKEN` line into `.env.local`).
4. Add the store's host (`vercel blob get-store <id>` → «Base URL») to `ARTWORK_BLOB_HOSTS` in `lib/blob-artwork.ts` — until then its images 400 at `/_next/image` (see **next/image** below).

CLI equivalent for step 1: `vercel blob create-store <name>` (note: `create-store`, not `store add`).

**Env vars**:
- `BLOB_READ_WRITE_TOKEN` — **secret**. Read by `handleUpload` in `app/api/admin/upload-image/route.ts` (token minting) and by `del()` in `app/admin/actions.ts` (orphan cleanup). Leave blank to disable uploads — the drop zone surfaces an error and the paste-a-URL fallback still works.

**Flow**: drag-and-drop in the show form → `upload()` from `@vercel/blob/client` streams the file **browser → Blob** (bytes never touch our functions); our route only issues a short-lived token scoped to image content-types, ≤15 MB, and `shows/(poster|hero)-*` pathnames with `addRandomSuffix`. The resulting `https://<storeId>.public.blob.vercel-storage.com/shows/…` URL is saved in `shows.poster_image_url` / `hero_image_url` like any other URL. `updateShow` best-effort-deletes the old Blob object when artwork is replaced or cleared (only if the old URL is on the Blob host).

**next/image**: `next.config.ts` `images.remotePatterns` allowlists exactly our store's host under the upload folders — `/shows/**` and `/actors/**` (the prefixes `UPLOAD_PATH` allows), with no query string — built from `lib/blob-artwork.ts`, which the app's `lib/api/image-url.ts` also reads (#306). It used to be a `*.public.blob.vercel-storage.com` wildcard, which let anyone run ANY Blob store's images through `matio.tv/_next/image` on our bill. `matio-blob` is the only public store (`vercel blob list-stores`; `matio-backups` is private); the staging project has no store of its own and renders the same URLs.

## Resend (email)

**Used for**: transactional email — the "new episode" reminder notifications viewers request via the series-end overlay. Nothing else: Stripe receipts and Clerk auth codes are sent by those services themselves.

**SDK**: `resend@6` (lazy client in `lib/resend.ts`, same pattern as Stripe/Mux).

**Env vars**:
| Name | Where to get it |
|---|---|
| `RESEND_API_KEY` | Resend dashboard → API Keys → create with **Sending access** only. Secret, runtime-read. Blank → email off: the capture form still stores addresses in `show_reminders`; the admin send panel shows a connect hint. |
| `RESEND_FROM` (optional) | Sender override; defaults to `Matio <updates@matio.tv>`. The domain must be verified in Resend. |
| `RESEND_REPLY_TO` (optional) | Reply-To override; defaults to `maksym@matio.tv` (the public support address — must exist as a PrivateEmail mailbox/alias or replies bounce). |

**Setup** (one-time):
1. Create the Resend account → **Domains → Add Domain** → `matio.tv`, region **eu-west-1** (Ireland). Region only affects where mail is routed from; Resend account data stays US-hosted regardless — the privacy policy names Resend Inc. (US) with SCCs accordingly.
2. Add the DNS records Resend shows at **Namecheap** (DNS = registrar-servers.com): a DKIM TXT at `resend._domainkey.matio.tv`, plus MX + SPF TXT on `send.matio.tv` (bounce/Return-Path subdomain). These touch neither the root SPF (`include:_spf.google.com` — the domain mailbox is Google Workspace since ~10.2026; it was `spf.privateemail.com` while mail ran on Namecheap PrivateEmail, #414) nor Clerk's `clk*` records.
3. Recommended while in there: add a starter DMARC record at `_dmarc.matio.tv` — `v=DMARC1; p=none; rua=mailto:maksym@matio.tv;` (none exists today; monitor first, tighten later — the rua mailbox must actually exist).
4. Wait for the domain to verify, create the API key, then `vercel env add RESEND_API_KEY production` (+ `.env.local`) and redeploy.

**Sending model**: admin-triggered only — the "Episode reminders" panel on the show edit page claims pending `show_reminders` rows by stamping `notified_at` and batch-sends (≤100/call) in English (since #445; `show_reminders.locale` is no longer read), with an unsubscribe footer link and RFC 8058 one-click `List-Unsubscribe` headers. A failed batch un-claims its rows. See the "Episode reminder emails" rule in CLAUDE.md.

**Limits**: free tier 100 emails/day, 3,000/month, 1 domain; API ~5 req/s. Pro ($20/mo, 50k included) removes the daily cap.

## Meta (Pixel + Conversions API)

**Used for**: advertising measurement for Facebook/Instagram campaigns. Browser **Meta Pixel** (top-of-funnel events) + server-side **Conversions API** (the reliable Purchase signal). Both are **gated on marketing consent** — nothing fires until the visitor accepts marketing cookies in the banner, consistent with the existing attribution gate.

**Setup**: Business Manager → Events Manager → Data Sources → your pixel. The Pixel ID is public; the Conversions API access token (Events Manager → Settings → Conversions API → *Generate access token*) is a secret.

**Env vars**:
- `NEXT_PUBLIC_META_PIXEL_ID` — primary pixel id (public; ships in client JS and is also read server-side for CAPI).
- `NEXT_PUBLIC_META_PIXEL_IDS` — optional; comma-separated **extra** browser pixel ids (public). `lib/meta-pixel-events.ts` exports `META_PIXEL_IDS` = primary + extras; `components/site/meta-pixel.tsx` runs one `fbq('init', …)` per id and renders one `<noscript>` img per id. `fbq('track', …)` is called with no pixel arg, so **every event fires to every pixel** — every call site hits all of them. Still consent-gated. Use this to mirror events into a second Business Manager / ad account without touching call sites.
- `META_CAPI_ACCESS_TOKEN` — Conversions API token for the **primary** pixel (**secret**, never `NEXT_PUBLIC`, never logged).
- `META_CAPI_ACCESS_TOKEN_{n}` — optional; the CAPI token for the **Nth extra** pixel, **2-based by position** in `NEXT_PUBLIC_META_PIXEL_IDS` (so `META_CAPI_ACCESS_TOKEN_2` is the first extra pixel, `_3` the second, …). `sendCapiEvents` fans the server-side event out in parallel to the primary pixel plus every extra pixel that has its own token; an extra pixel **without** a token stays browser-only (no server Purchase). Same never-throws / 3s-bounded contract; the Stripe webhook is unchanged. **Secret**, never `NEXT_PUBLIC`, never logged.
- `META_CAPI_TEST_EVENT_CODE` — optional; only while testing in the Events Manager "Test events" tab.
- `META_GRAPH_API_VERSION` — optional; defaults to `v21.0` in `lib/meta-capi.ts`. Bump when Meta deprecates the version.

**Events**:
- Browser (`lib/meta-pixel-events.ts` → `fbq`): `PageView` (all pages + SPA route changes), `ViewContent` (`/shows/[slug]`), `InitiateCheckout` (`/subscribe` submit), `Lead` + `CompleteRegistration` (signup completion — first authenticated `/subscribe`, fired together and deduped per-user via a single localStorage flag; signup is our "Lead", not the trial preview).
- Server CAPI (`lib/meta-capi.ts`): `Purchase` — fired from the Stripe webhook on the *transition into* an access-granting status (guards against renewal double-counts), `event_id = sub.id` for de-dup, with hashed email + external_id and the `_fbp`/`_fbc`/IP/UA captured at checkout.

**Identity plumbing**: `_fbp`/`_fbc` are set by the browser pixel; `_fbc` is also derived from `?fbclid` in `proxy.ts` (consent-gated). At checkout, `startCheckout` snapshots `_fbp`/`_fbc`/IP/UA into Stripe `subscription_data.metadata` (the `capi_*` keys, incl. a `capi_consent` sentinel) — the same channel UTM attribution uses — so the context-less webhook can match the Purchase event. See `lib/capi-identity.ts`. **The snapshot does not outlive the event** (#165): right after the Purchase moment `mirrorSubscription` erases `capi_fbp`/`capi_fbc`/`capi_ip`/`capi_ua` from the subscription's metadata (`subscriptions.update` with empty strings — Stripe deletes a key set to `""`; `capi_consent` stays). Best-effort like CAPI itself: a Stripe failure is logged by subscription id and the next event whose payload still carries the keys retries; a sub still `incomplete` keeps them until it either grants access or expires. Note the erase itself produces one extra `customer.subscription.updated` delivery per purchase — a plain idempotent re-mirror. Subscriptions from before this shipped: `STRIPE_SECRET_KEY=sk_… pnpm stripe:scrub-capi` (lists ids + key names; dry-run by default, `--apply` to erase; deliberately never reads `.env.local`).

**CAPI is best-effort**: `sendCapiEvents` never throws and is time-boxed (3s), so a Meta outage can't roll back the Stripe webhook's idempotency claim. If the env isn't configured it no-ops.

**Match quality**: verify events land in Events Manager (Test events tab with `META_CAPI_TEST_EVENT_CODE`, then the live event log). Add a `matio.tv` referrer restriction on the pixel in Events Manager for defence in depth.

## PostHog (funnel analytics)

**Used for**: consent-gated product analytics — identifying where visitors drop
out of the sign-up funnel, which ad campaigns convert best, and session
replay / heatmaps for qualitative debugging.

**Setup**: create a project in the **EU** region at [app.posthog.com](https://app.posthog.com).
Enable **Session replay** and **Heatmaps** in Project settings. See
[docs/posthog-funnel.md](./posthog-funnel.md) for the complete funnel setup
recipe and event list.

**Env vars**:

| Name | Notes |
|---|---|
| `NEXT_PUBLIC_POSTHOG_KEY` | Project API key (`phc_…`). **Public** — safe in the browser bundle. Also read server-side by `posthog-node` in `lib/posthog-server.ts`. |
| `NEXT_PUBLIC_POSTHOG_HOST` | Set to `/ingest` so the client proxies through the Next.js rewrite and bypasses ad blockers. |
| `POSTHOG_HOST` | `https://eu.i.posthog.com` — the direct EU ingestion endpoint used by the server-side `posthog-node` client (no proxy needed server-side). |
| `POSTHOG_PERSONAL_API_KEY` | **Personal API key** (PostHog → Settings → Personal API keys). Scopes: `query:read` for the admin panels via the query API (`/admin/analytics/sessions`, `lib/posthog-query.ts`) **plus `person:read` + `person:write` for the account erasure** (`lib/posthog-erase.ts`, #180 — the Clerk `user.deleted` webhook deletes the person and its events by Clerk id). Secret, server-only — `lib/posthog-config.ts` is the one env read. Unset → the panels show a connect hint and the erasure reports `skipped_unconfigured`; a key without `person:write` → `skipped_forbidden` (runbook §4 has the manual path). |
| `POSTHOG_PROJECT_ID` | Numeric project id for the query API path (EU project: `190233`). Distinct from the `phc_…` token. |
| `POSTHOG_API_HOST` | Optional; defaults to `https://eu.posthog.com` — the **app** host the query API lives on (NOT the `eu.i.` ingestion host). |

Leave all three blank to keep PostHog entirely off — both the client provider and the server client no-op when `NEXT_PUBLIC_POSTHOG_KEY` is unset.

**`NEXT_PUBLIC_*` vars are build-time** — set them in Vercel *before* deploying, same as `NEXT_PUBLIC_META_PIXEL_ID`. Missing at build → PostHog ships disabled and needs a redeploy after adding the key.

**Events**: browser events (`lib/posthog-events.ts`): `$pageview` (every route change), `show_viewed`, `trial_play_started`, `paywall_shown`, `signup_cta_clicked`, `signup_completed`, `checkout_started`. Server event (`lib/posthog-server.ts` → `posthog-node` `captureImmediate`): `subscribe_succeeded` — fired from the Stripe webhook on the transition into an access-granting status, under the same consent guard as CAPI (`metadataHasCapiConsent`).

**Consent gate**: `components/site/posthog-provider.tsx` mirrors the Meta Pixel pattern — PostHog is not loaded at all until `cookie_consent.marketing === true`. On consent revoke: `opt_out_capturing()` + `reset()`. Ingestion is reverse-proxied through `/ingest` (Next.js rewrite in `next.config.ts`). The `/ingest` path is excluded from the `proxy.ts` Clerk matcher so Clerk doesn't intercept analytics events.

**Session replay + heatmaps**: enabled with `maskAllInputs: true` and `maskTextSelector: "*"` so no PII is recorded in replays.

**UTM normalization**: `components/site/posthog-provider.tsx` adds a `before_send` hook to `posthog.init` that runs `normalizeUtm` (`lib/utm.ts` — trim + lowercase + strip every char outside `[a-z0-9_-]`) over the auto-captured `utm_campaign` / `utm_source` / `utm_medium` on every event (and thus the derived `$initial_utm_*` person props). This mirrors the app-side normalization (`lib/attribution.ts` `clean()`, which feeds the same value into the attribution cookies, the `attribution_*` columns, and Stripe metadata) so the app and PostHog group campaigns identically. Forward-only — to fix PostHog **history**, the funnel-breakdown insights use the matching HogQL expression `replaceRegexpAll(lower(trim(properties.utm_campaign)), '[^a-z0-9_-]', '')`. Numeric Meta `{{campaign.id}}` values pass through unchanged. WHY: case drift (`TikTok` vs `tiktok`), encoded spaces, and stray junk fragment `utm_campaign` across otherwise-identical campaigns.

### Google Analytics 4

**Env vars**:

| Name | Notes |
|---|---|
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | GA4 Measurement ID (`G-XXXXXXXXXX`), from the GA4 property's Web data stream. **Public** — ships in the client bundle. **Blank → GA fully off** (`components/site/google-analytics.tsx` renders `null`). |
| `NEXT_PUBLIC_OPENAI_PIXEL_ID` | ChatGPT Ads Measurement Pixel ID (OpenAI Ads Manager → Pixel). **Public** — ships in the client bundle. **Blank → the pixel is fully off** (`components/site/openai-pixel.tsx` renders `null`). Consent-gated like Meta/GA; the campaign conversion `subscription_created` fires from `components/site/complete-registration-pixel.tsx` at account creation while payments are off. |

**`NEXT_PUBLIC_*` is build-time** — set it in Vercel *before* deploying (same as the Meta / PostHog public vars). Missing at build → GA ships disabled and needs a redeploy after adding the ID.

**Consent gate**: `components/site/google-analytics.tsx` mirrors the Meta Pixel — `gtag.js` is loaded directly (no npm SDK) and only injected after `cookie_consent.marketing === true`. The tag can't be unloaded once injected, so on **withdrawal** it (1) sets GA's `ga-disable-<id>` kill-switch (`setGaDisabled(true)` in `lib/ga-events.ts`) so gtag stops sending **all** hits — including the cookieless Consent-Mode "ping" beacons that a `denied` update alone does NOT stop — (2) pushes a **Consent Mode v2** `gtag('consent','update', …'denied')` (analytics + ads storage), and (3) the live `consentRef` stops emitting `page_view`. Re-grant clears the kill-switch and updates Consent Mode back to granted. NB: Consent Mode `denied` by itself keeps beaconing anonymized pings — the `ga-disable` flag is the real stop (the gtag equivalent of `fbq('consent','revoke')`). `page_view` is sent on App-Router route changes (the inline `config` fires the first; `trackedPathRef` prevents the double-count). Helpers: `lib/ga-events.ts` (`trackGA` / `onGAReady`). No DB, no webhook, no server component — purely browser-side. The `/cookies` policy lists `_ga` / `_ga_*` and names Google Ireland Ltd as recipient.

## Sentry (error tracking)

**Used for**: server, edge and browser exceptions, plus a modest slice of
performance traces — and, since #317, the Expo app's errors and crashes (no
traces). One project for both, `javascript-nextjs`; the app's events are the
ones with release `matio-app@<version>+<build>` (see "The app" below).
**Organisation region: EU** — chosen at organisation creation and changeable
only by recreating the organisation.

**SDK**: `@sentry/nextjs@10`, wired **by hand** rather than by the setup wizard
(the wizard rewrites `next.config.ts` and adds Session Replay + the feedback
widget, both of which record exactly the data we refuse to send).

**Env vars**:

| Name | Notes |
|---|---|
| `NEXT_PUBLIC_SENTRY_DSN` | The DSN, and the on/off switch: blank → `Sentry.init` is never called on any runtime, `withSentryConfig` is not applied, and the browser SDK stays out of the bundle. Not a secret. **Build-time inlined on the server too** — set it in Vercel *before* the deploy that should report. |
| `NEXT_PUBLIC_APP_ENV` | Optional; the browser's copy of `APP_ENV` (only `NEXT_PUBLIC_*` reaches the client bundle). Set to `staging` on the staging project; unset on production, where Vercel's `NEXT_PUBLIC_VERCEL_ENV` answers `production`. Server-side events read the real `APP_ENV`. |
| `SENTRY_ORG` / `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN` | Optional, build-time only: source-map upload, so a stack trace names our code instead of a minified chunk. Without the token the build prints a warning and succeeds. The token is a **secret**. |

**Before turning source-map upload on**: pnpm currently lists `@sentry/cli`
among its *ignored build scripts*, so the CLI's binary is never downloaded —
harmless while upload is off, a failing build step the moment it is not. Add it
to `pnpm-workspace.yaml` → `onlyBuiltDependencies` (or run `pnpm approve-builds`)
in the same change that adds the auth token.

**Files**: `instrumentation.ts` (Node/edge register + the `onRequestError` hook —
without that export App Router route/server-action errors never reach Sentry),
`sentry.server.config.ts`, `sentry.edge.config.ts`, `instrumentation-client.ts`
(lazy-loads `sentry-client-init.ts` only when a DSN exists), and
`lib/observability.ts` — the pure, tested module holding the privacy scrubbers
plus the `environment`/`release` resolution shared with `/api/healthz`.

**Privacy** (the reason this is configured by hand):
a `dataCollection` with every category off (SDK 11 removed `sendDefaultPii`
and collects IPs, cookies, headers, bodies and query parameters by default —
#390), `traceLifecycle: "static"` (a streamed trace never reaches
`beforeSendTransaction`), `includeLocalVariables: false`, no
Session Replay, no feedback widget, and `beforeSend` / `beforeSendTransaction` /
`beforeBreadcrumb` that strip query strings and URL credentials, delete
cookies / request bodies / parsed query params, reduce request headers to an
allowlist, reduce the user to an id, redact email-shaped strings from messages,
cut a failed Drizzle query's `\nparams:` tail (the trial cookie / device id and
IP hash it quotes) from exception values, messages and breadcrumbs (#326), and
drop console breadcrumbs wholesale. URL keys are cleaned in breadcrumb and
span data AND in the root span's `contexts.trace.data`, where Next records
`http.target` with its query (#346); a span description that is a URL
(`browser.*` / `resource.*` / `http.*` / pageload / navigation — never `db`),
`lcp.url` and `contexts.nextjs.request_path` lose theirs too, and the
`lcp.element` / `cls.source.*` selectors are cut to bare tags (#394). The
same span scrub runs as `beforeSendSpan` behind `Sentry.withStaticSpan` — the
one hook that sees a span the static lifecycle sends on its own. The browser's
INP measurement is switched off (`browserTracingIntegration({ enableInp:
false })` in `sentry-client-init.ts`): the INP span is named after the touched
element's selector and that name is copied into the envelope header, which no
hook reaches (#394). Proven by `lib/observability.test.ts`
and by the log audit in `lib/log-audit.test.ts`.

**No tunnel route**: Sentry events go straight to Sentry. We already proxy
PostHog through `/ingest`; a blocked error report is our loss, not the viewer's.

### The app (`mobile/`, #317)

**SDK**: `@sentry/react-native` (~8.28 since #390 — deliberately ahead of the
~7.11 that Expo SDK 57's matrix tests and `npx expo install` would pick; the
SDK itself approved by the owner 27.09). `mobile/package.json` carries
`"expo": {"install": {"exclude": ["@sentry/react-native"]}}`, so `npx expo
install --check` stops flagging it and `--fix` never downgrades it to 7.11 —
which would silently undo the RN 8 integration names and
`enableNetworkBreadcrumbs` in `mobile/src/observability.ts`. An EAS /
TestFlight build with 8.x has not been verified yet (`docs/registry.md`) + its config plugin
`@sentry/react-native/expo` in `mobile/app.json` — with **no** org, project or
auth token committed.

| Name | Where | Notes |
|---|---|---|
| `EXPO_PUBLIC_SENTRY_DSN` | **EAS env**, environment `production` (not Vercel) | The on/off switch, like the web's: unset → no `Sentry.init`, and the SDK's JavaScript is never even evaluated (`mobile/src/observability.ts` `require`s it only with a DSN). Inlined into the JS bundle **at build time** — it takes effect from the next EAS build, never on an installed binary (the app has no OTA updates). Not a secret. **Set on 28.09.2026** in EAS `production` (the same DSN as the web's `NEXT_PUBLIC_SENTRY_DSN`, project `javascript-nextjs`); the first build carrying it is TestFlight 0.1.0 (7). |
| `EXPO_PUBLIC_APP_ENV` | EAS env, optional | Sentry's `environment`. Unset → `production` for an EAS build, `development` for a Metro bundle. Set it (e.g. `preview`) only on an EAS environment that also gets the DSN. |
| `SENTRY_DISABLE_AUTO_UPLOAD` | `mobile/eas.json`, both build profiles, `"true"` | Keeps source-map and dSYM upload off, as on the web. Without it the plugin's build phases try to upload with no token and **fail the EAS build**. |

To turn it on (an owner / main-session decision — agents do not run `eas`):

```bash
cd mobile
npx eas-cli@latest env:create --environment production \
  --name EXPO_PUBLIC_SENTRY_DSN --value "<DSN of javascript-nextjs>" \
  --visibility plaintext --scope project --non-interactive
npx eas-cli@latest env:list --environment production   # check
```

(eas-cli 24.8 marks `env:create` deprecated in favour of `env:set` — same
flags, `npx eas-cli@latest env:set --environment production --name … --value …
--visibility plaintext` — both work.) The value is the same DSN as
`NEXT_PUBLIC_SENTRY_DSN` in the prod Vercel project (Sentry → Settings →
Projects → javascript-nextjs → Client Keys); a separate client key in the same
project is an option if the app ever needs its own rate limit. Then the next
`eas build` reports; verify with a crash on that build (below, registry row).

**Privacy**: the same `beforeSend` / `beforeBreadcrumb` from
`lib/observability.ts` (`sentryAppPrivacyOptions()`, re-exported by
`mobile/src/shared/observability.ts`), `sendDefaultPii: false`,
`enableLogs: false` (both still read by `@sentry/react-native` 8, whose
JavaScript core is SDK 10 — #390), no Session Replay, no feedback
widget, no screenshots or view hierarchy, no tracing, no `Sentry.wrap` (it
would add touch breadcrumbs and the feedback widget's provider). The app sets
no user; native events carry the SDK's own random installation id. A NATIVE
crash is sent by the native SDK and never passes the JavaScript hooks, so the
native network breadcrumbs (which carry query strings) are switched off at the
source (`enableNetworkBreadcrumbs: false`); JavaScript breadcrumbs reach native
already scrubbed. Proven by `mobile/src/observability.test.ts` and the tracker
cases in `mobile/src/route-errors.test.tsx`.

**What reports**: a render crash caught by a route's error boundary (#308 —
`CrashScreen` → `captureCrash`, once per crash), unhandled JS exceptions and
promise rejections, native crashes and (iOS) app hangs. No release-health
sessions (`enableAutoSessionTracking: false` — they would send the installation
id from every launch of every device), so the app has no crash-free rate.

**Readiness**: `/api/readyz` (`select 1` against Neon, 2s ceiling, 503 when the
database is unreachable) is the companion to the DB-free `/api/healthz`. See the
`/devops` skill for the honest limits of both.

## Service → file map

| Service | Code |
|---|---|
| Clerk | `proxy.ts`, `app/layout.tsx`, `app/api/webhooks/clerk/route.ts`, `lib/admin.ts` |
| Stripe | `lib/stripe.ts`, `lib/subscription-tiers.ts`, `app/subscribe/`, `app/api/billing-portal/route.ts`, `app/api/webhooks/stripe/route.ts`, `scripts/stripe-setup.ts`, `scripts/stripe-tiers-setup.ts` + `lib/stripe-tiers-setup.ts` |
| Mux | `lib/mux.ts`, `lib/mux-token.ts` (playback + thumbnail JWT signers), `app/admin/actions.ts:createMuxUpload`, `app/api/webhooks/mux/route.ts`, `app/api/playback-token/route.ts`, `components/admin/upload-widget.tsx`, `components/watch/player.tsx`, `components/watch/episodes-overlay.tsx`, `components/watch/up-next-overlay.tsx`, `components/site/hero-banner.tsx` (mux-player hero preview) |
| Neon | `db/index.ts`, `db/schema/*.ts`, `drizzle.config.ts`, `drizzle/` |
| Vercel | platform-only; see [operations.md](./operations.md#deploy) |
| Vercel Blob | `app/api/admin/upload-image/route.ts` (token issuer), `components/admin/image-upload-field.tsx` (drag-and-drop client), `app/admin/actions.ts:deleteOrphanedBlob` (cleanup on replace/clear), `next.config.ts` (remotePatterns) |
| Resend | `lib/resend.ts`, `lib/reminder-email.ts`, `lib/email-unsubscribe.ts`, `app/admin/reminder-actions.ts`, `components/admin/reminders-panel.tsx`, `components/watch/series-end-overlay.tsx`, `app/watch/actions.ts:subscribeToShowReminder`, `app/(public)/unsubscribe/`, `app/api/email/unsubscribe/route.ts` |
| Meta | `lib/meta-pixel-events.ts`, `lib/meta-capi.ts`, `lib/capi-identity.ts`, `components/site/meta-pixel.tsx`, `components/site/view-content-pixel.tsx`, `components/site/complete-registration-pixel.tsx`, `app/subscribe/{actions.ts,submit-button.tsx,page.tsx}`, `app/api/webhooks/stripe/route.ts`, `proxy.ts` |
| PostHog | `components/site/posthog-provider.tsx`, `lib/posthog-events.ts`, `lib/posthog-server.ts`, `app/api/webhooks/stripe/route.ts`, `next.config.ts` (rewrite), `proxy.ts` (matcher exclusion) |
| Google Analytics | `components/site/google-analytics.tsx`, `lib/ga-events.ts`, `app/layout.tsx` (mount) |
| Sentry | `instrumentation.ts`, `instrumentation-client.ts`, `sentry-client-init.ts`, `sentry.server.config.ts`, `sentry.edge.config.ts`, `lib/observability.ts`, `next.config.ts` (`withSentryConfig`, DSN-gated); the app: `mobile/src/observability.ts`, `mobile/src/observability-env.ts`, `mobile/src/shared/observability.ts`, `mobile/src/components/route-error.tsx`, `mobile/app.json` (plugin), `mobile/eas.json` (`SENTRY_DISABLE_AUTO_UPLOAD`) |
