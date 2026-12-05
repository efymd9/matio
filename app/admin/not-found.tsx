import Link from "next/link";
import { EmptyState, adminButton } from "@/components/admin/ui";
import { getAdminDict } from "@/lib/i18n/admin-server";

// A missing show / season / episode / actor / idea / application inside the
// admin (#512). Without this file the eleven notFound() calls under
// app/admin fell through to the PUBLIC site's 404 — English, with the
// viewer header and footer — which read as "the admin panel is gone".
// Rendered inside the admin layout, so the nav stays and the way back is
// one click.
export default async function AdminNotFound() {
  const { t } = await getAdminDict();
  return (
    <div className="mx-auto max-w-xl py-10">
      <EmptyState
        title={t.notFound.title}
        hint={t.notFound.body}
        action={
          <Link href="/admin" className={adminButton({ variant: "secondary" })}>
            {t.notFound.back}
          </Link>
        }
      />
    </div>
  );
}
