import { eq, type SQL } from "drizzle-orm";
import { PgDialect, QueryBuilder } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { ideaSubmissions } from "@/db/schema";
import { neighbourQueries, newestFirst } from "./admin-neighbours";

// The SQL the detail pages' previous/next run, compiled by Drizzle's own
// Postgres dialect — no database. What is pinned: the comparison is against
// the row's created_at READ IN POSTGRES (a parenthesised subquery, never a
// bound JS Date that has lost the microseconds), ties fall to the id, and
// each side is ordered so that LIMIT 1 is the adjacent row.

const dialect = new PgDialect();
const qb = new QueryBuilder();
const ID = "3f0c2a4e-8b1d-4c6a-9e2f-5a7b8c9d0e1f";

const compile = (where: SQL) => dialect.sqlToQuery(where);

const current = qb
  .select({ createdAt: ideaSubmissions.createdAt })
  .from(ideaSubmissions)
  .where(eq(ideaSubmissions.id, ID));

const q = neighbourQueries(ideaSubmissions.createdAt, ideaSubmissions.id, current, ID);

describe("neighbourQueries", () => {
  it("newer: a later timestamp, or the same one with a larger id — read from the row itself", () => {
    const { sql, params } = compile(q.newer.where);
    const sub = `(select "created_at" from "idea_submissions" where "idea_submissions"."id" = $`;
    expect(sql).toContain(`"idea_submissions"."created_at" > ${sub}`);
    expect(sql).toContain(`"idea_submissions"."created_at" = ${sub}`);
    expect(sql).toMatch(/"idea_submissions"\."id" > \$\d+/);
    // Only the id is ever bound — no Date.
    expect(params).toEqual([ID, ID, ID]);
    expect(params.some((p) => p instanceof Date)).toBe(false);
  });

  it("older: an earlier timestamp, or the same one with a smaller id", () => {
    const { sql, params } = compile(q.older.where);
    expect(sql).toContain(`"idea_submissions"."created_at" < (select`);
    expect(sql).toMatch(/"idea_submissions"\."id" < \$\d+/);
    expect(params).toEqual([ID, ID, ID]);
  });

  it("orders each side so that the first row is the adjacent one, and the list order is the older side's", () => {
    const order = (parts: SQL[]) => parts.map((p) => compile(p).sql);
    expect(order(q.newer.orderBy)).toEqual([
      `"idea_submissions"."created_at" asc`,
      `"idea_submissions"."id" asc`,
    ]);
    expect(order(q.older.orderBy)).toEqual([
      `"idea_submissions"."created_at" desc`,
      `"idea_submissions"."id" desc`,
    ]);
    expect(order(newestFirst(ideaSubmissions.createdAt, ideaSubmissions.id))).toEqual(
      order(q.older.orderBy),
    );
  });
});
