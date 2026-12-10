// Tests only (#542): ONE in-memory `episodes` row behind a fake postgres-js
// client, so a test runs the real Drizzle builders and asserts on the row a
// sequence of writes leaves behind — what the SQL really does — rather than
// on which builder was called. Shared by the Mux webhook's route tests and
// the admin upload actions' tests. Not shipped: only tests import it.
//
// The evaluator reads exactly the grammar the episode writes emit: and / or
// / not, parentheses, `col = $n`, `col is [not] null`, `col IS DISTINCT FROM
// $n`, and the release stamp's `season_id in (select …)`, answered by
// `published`. SQL's three-valued logic: a comparison with NULL is unknown,
// and an unknown WHERE does not match.

type Cell = string | number | null;
export type Row = Record<string, Cell>;

export type FakeEpisodeDb = {
  row: Row | null;
  /** What the stamp's season subquery answers: the show is published (and
   *  not deleted). The branch rule is the row's own column. */
  published: boolean;
  statements: Array<{ sql: string; params: unknown[] }>;
  selectBarrier: number;
  heldSelects: Array<() => void>;
  /** A statement whose SQL matches fails the way the driver does. */
  failWhen?: RegExp | null;
};

type Tri = boolean | null;

export function evalWhere(where: string, params: unknown[], row: Row, published: boolean): Tri {
  const tokens = where.match(/"[^"]+"(?:\."[^"]+")?|\$\d+|\(|\)|=|[A-Za-z_]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i]?.toLowerCase();
  const next = () => tokens[i++];
  const expect_ = (t: string) => {
    if (peek() !== t) throw new Error(`fake db: expected ${t} at ${tokens.slice(i).join(" ")}`);
    i++;
  };
  const col = (t: string) => t.replace(/^.*"\.?"?([^"]+)"$/, "$1");
  const param = (t: string) => {
    const v = params[Number(t.slice(1)) - 1];
    return v === undefined ? null : (v as Cell);
  };
  const and3 = (a: Tri, b: Tri): Tri => (a === false || b === false ? false : a === null || b === null ? null : true);
  const or3 = (a: Tri, b: Tri): Tri => (a === true || b === true ? true : a === null || b === null ? null : false);

  function orExpr(): Tri {
    let v = andExpr();
    while (peek() === "or") {
      next();
      v = or3(v, andExpr());
    }
    return v;
  }
  function andExpr(): Tri {
    let v = notExpr();
    while (peek() === "and") {
      next();
      v = and3(v, notExpr());
    }
    return v;
  }
  function notExpr(): Tri {
    if (peek() === "not") {
      next();
      const v = notExpr();
      return v === null ? null : !v;
    }
    return primary();
  }
  function primary(): Tri {
    if (peek() === "(") {
      next();
      const v = orExpr();
      expect_(")");
      return v;
    }
    const name = col(next());
    const value = row[name] ?? null;
    const op = peek();
    if (op === "=") {
      next();
      const p = param(next());
      return value === null || p === null ? null : String(value) === String(p);
    }
    if (op === "is" && tokens[i + 1]?.toLowerCase() === "distinct") {
      i += 3; // IS DISTINCT FROM
      const p = param(next());
      return value === null || p === null ? value !== p : String(value) !== String(p);
    }
    if (op === "is") {
      next();
      const negated = peek() === "not";
      if (negated) next();
      expect_("null");
      return negated ? value !== null : value === null;
    }
    if (op === "in") {
      next();
      expect_("(");
      for (let depth = 1; depth > 0; ) {
        const t = next();
        if (t === "(") depth++;
        if (t === ")") depth--;
      }
      if (name !== "season_id") throw new Error(`fake db: unexpected IN on ${name}`);
      return published;
    }
    throw new Error(`fake db: cannot read ${tokens.slice(i - 1).join(" ")}`);
  }

  const v = orExpr();
  if (i !== tokens.length) throw new Error(`fake db: trailing ${tokens.slice(i).join(" ")}`);
  return v;
}

/** Run ONE statement the episode writes and reads emit against the row in
 *  `state`, recording it. Returns postgres-js "values" rows. */
export function runStatement(state: FakeEpisodeDb, sql: string, params: unknown[]): unknown[][] {
  state.statements.push({ sql, params });
  if (state.failWhen?.test(sql)) {
    throw Object.assign(new Error("fake db: statement failed"), { name: "PostgresError" });
  }
  const row = state.row;
  const select = sql.match(/^select (.+) from "episodes" where (.+) limit \$\d+$/);
  if (select) {
    const columns = select[1].split(", ").map((c) => c.replace(/"/g, ""));
    if (!row || evalWhere(select[2], params, row, state.published) !== true) return [];
    return [columns.map((c) => row[c] ?? null)];
  }
  const update = sql.match(/^update "episodes" set (.+?) where (.+?)(?: returning (.+))?$/);
  if (update) {
    if (!row || evalWhere(update[2], params, row, state.published) !== true) return [];
    for (const assignment of update[1].split(", ")) {
      const [, column, p] = assignment.match(/^"([^"]+)" = \$(\d+)$/)!;
      const v = params[Number(p) - 1];
      row[column] = v === undefined ? null : (v as Cell);
    }
    return update[3] ? [[row.id]] : [];
  }
  throw new Error(`fake db: unexpected statement ${sql}`);
}

/** A postgres-js stand-in for `drizzle(client)`: every statement goes to
 *  runStatement. With `selectBarrier` > 0 every SELECT is held until that
 *  many have been issued — parallel delivery: each handler reads the row
 *  before either writes. */
export function fakePostgresClient(state: FakeEpisodeDb) {
  return {
    options: { parsers: {}, serializers: {} },
    unsafe(sql: string, params: unknown[]) {
      const run = () => runStatement(state, sql, params);
      const isSelect = sql.startsWith("select");
      const rows =
        isSelect && state.selectBarrier > 0
          ? new Promise<unknown[][]>((resolve) => {
              state.heldSelects.push(() => resolve(run()));
              if (state.heldSelects.length >= state.selectBarrier) {
                state.selectBarrier = 0;
                for (const release of state.heldSelects.splice(0)) release();
              }
            })
          : Promise.resolve().then(run);
      return Object.assign(rows, { values: () => rows });
    },
    /** `db.transaction`: the statements run against the same row; a throw
     *  inside puts the row back as it was at BEGIN (a rollback). */
    async begin<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      const snapshot = state.row ? { ...state.row } : null;
      try {
        return await fn(this);
      } catch (e) {
        state.row = snapshot;
        throw e;
      }
    },
  };
}
