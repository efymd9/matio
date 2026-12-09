// A canonical UUID, the shape of every record id. Universal and pure.
//
// Any version, as Postgres's own `uuid` type accepts. Checked on an id that
// arrives from OUTSIDE — an admin URL, a public server action's argument, an
// /api/v1 body — BEFORE it reaches Postgres: `uuid = 'garbage'` is a 22P02
// there, which the admin pages render as the error page with a digest
// instead of their 404, and which a public action would throw as a masked
// 500 into the error tracker. A truncated or pasted link is the usual way to
// hit it; a forged request the other.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}
