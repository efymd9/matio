import type { Metadata } from "next";
import Link from "next/link";
import { requireAdmin } from "@/lib/admin";
import { MatioLogo } from "@/components/site/matio-logo";
import { getAdminDict } from "@/lib/i18n/admin-server";
import { AdminLocaleProvider } from "@/lib/i18n/admin-client";
import { AdminLocaleSwitcher } from "@/components/admin/locale-switcher";
import { AdminNav } from "@/components/admin/admin-nav";

// Tab titles (#512). `absolute` for the layout's own title: Next applies
// the ROOT layout's "%s · matio" template to a child layout's `default`,
// which would read "Matio Admin · matio". Pages then export only a short
// title ("Сериалы") and this template adds the suffix.
export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return {
    title: {
      absolute: t.pageTitle.suffix,
      template: `%s · ${t.pageTitle.suffix}`,
    },
  };
}

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireAdmin();
  // Admin-only locale (Russian default, `admin_locale` cookie) — separate
  // from the public site's language (English only since #445) so the panel
  // language never leaks into the visitor-facing site. See
  // lib/i18n/admin-server.ts.
  const { locale, t } = await getAdminDict();
  return (
    <AdminLocaleProvider locale={locale}>
      {/* Three classes that are contracts, not styling (#512):
          - `scheme-dark`: color-scheme: dark, so the browser draws native
            scrollbars, date pickers, checkboxes and select popups for a
            dark page. Scoped to the admin shell — the public site's
            scheme is untouched.
          - `ph-no-capture`: PostHog's rrweb block class. Session replay
            masks text but records element ATTRIBUTES, and the applications
            pages render candidates' profile URLs as hrefs — the whole
            admin subtree stays out of every replay snapshot.
          - `lang`: the root <html> says "en" (the public site's language);
            the panel is Russian by default, and a screen reader picks its
            voice from the nearest lang. */}
      <div
        lang={locale}
        className="scheme-dark ph-no-capture flex min-h-screen flex-1 flex-col bg-background"
      >
        <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-background/85 backdrop-blur-xl backdrop-saturate-150">
          {/* Wide screens: one row. Narrow: the section strip wraps onto
              its own row and scrolls sideways instead of pushing the
              controls off-screen. */}
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
            <Link
              href="/admin"
              className="flex min-h-8 shrink-0 items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
              aria-label={t.nav.homeAria}
            >
              <MatioLogo size={16} />
              <span className="rounded-full bg-gold/15 px-2 py-0.5 text-[11px] font-bold uppercase tracking-[0.06em] text-gold">
                {t.nav.adminBadge}
              </span>
            </Link>
            <div className="order-3 w-full min-w-0 md:order-none md:w-auto md:flex-1">
              <AdminNav />
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-4">
              {/* A plain <a>, not <Link>: leaving the admin for the public
                  site should be a document load, so the root layout
                  re-renders with the public page's own switches (the same
                  reason the footer's Careers link is one). */}
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
              <a
                href="/"
                className="inline-flex min-h-8 items-center gap-1 rounded-md text-sm text-cream/70 transition-colors hover:text-cream focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/70"
              >
                {t.nav.backToApp}
                {/* gap-1, not a leading space: in a flex row it collapses. */}
                <span aria-hidden>↗</span>
              </a>
              <AdminLocaleSwitcher />
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6">
          {children}
        </main>
      </div>
    </AdminLocaleProvider>
  );
}
