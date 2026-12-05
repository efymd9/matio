import type { Metadata } from "next";
import { EMPTY_SHOW_FORM, ShowForm } from "@/components/admin/show-form";
import { AdminPageHeader } from "@/components/admin/ui";
import { createShow } from "@/app/admin/actions";
import { getAdminDict } from "@/lib/i18n/admin-server";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getAdminDict();
  return { title: t.pageTitle.showNew };
}

export default async function NewShowPage() {
  const { t } = await getAdminDict();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <AdminPageHeader
        crumbs={[{ label: t.nav.shows, href: "/admin" }]}
        crumbsLabel={t.adminUi.breadcrumbs}
        title={t.showNew.heading}
        subtitle={t.showNew.subheading}
      />

      <ShowForm
        action={createShow}
        defaultValues={EMPTY_SHOW_FORM}
        mode="create"
        cancelHref="/admin"
      />
    </div>
  );
}
