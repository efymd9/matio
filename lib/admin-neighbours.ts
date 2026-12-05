import { and, asc, desc, eq, gt, lt, or, type SQL, type SQLWrapper } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

// Previous / next on the admin's inbox detail pages (#512): the rows on
// either side of one row in a list ordered newest first. The list pages and
// the detail pages share this ORDER — (created_at DESC, id DESC) — so
// stepping through the detail pages visits the rows exactly as the list
// shows them; `id` breaks a tie between two rows with the same timestamp.
//
// `current` is a SUBQUERY that reads the row's own created_at inside
// Postgres, not the JS Date the page already holds. A Date keeps
// milliseconds while `defaultNow()` stores microseconds, so comparing
// against the Date would count the row itself as its own newer neighbour.
//
// Ids only: the caller selects the neighbour's id and builds an
// /admin/<section>/<id> URL — nothing a person typed ends up in a URL.

/** The list's order, newest first. */
export function newestFirst(createdAt: AnyPgColumn, id: AnyPgColumn): SQL[] {
  return [desc(createdAt), desc(id)];
}

export function neighbourQueries(
  createdAt: AnyPgColumn,
  id: AnyPgColumn,
  current: SQLWrapper,
  currentId: string,
): {
  newer: { where: SQL; orderBy: SQL[] };
  older: { where: SQL; orderBy: SQL[] };
} {
  return {
    // The row just above in the list: the oldest of the newer ones.
    newer: {
      where: or(
        gt(createdAt, current),
        and(eq(createdAt, current), gt(id, currentId)),
      )!,
      orderBy: [asc(createdAt), asc(id)],
    },
    // The row just below: the newest of the older ones.
    older: {
      where: or(
        lt(createdAt, current),
        and(eq(createdAt, current), lt(id, currentId)),
      )!,
      orderBy: newestFirst(createdAt, id),
    },
  };
}
