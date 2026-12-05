import { AdminPageSkeleton } from "@/components/admin/page-skeleton";

// Shown while a top-level admin section is loading (#512). There is
// deliberately NO loading.tsx inside app/admin/analytics or
// app/admin/careers: their filters navigate to the same page with new
// search params, and a boundary at that level would swap the whole
// dashboard for a skeleton on every filter click.
export default function AdminLoading() {
  return <AdminPageSkeleton variant="list" />;
}
