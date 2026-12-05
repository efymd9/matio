import { AdminPageSkeleton } from "@/components/admin/page-skeleton";

// Shows list → a show, and a show → one of its seasons: the route changes
// BELOW app/admin, where the section-level loading.tsx does not apply.
export default function ShowLoading() {
  return <AdminPageSkeleton variant="detail" />;
}
