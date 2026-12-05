// A canonical UUID, the shape of every admin record id. Universal and pure.
//
// The admin pages check an id from the URL with this BEFORE it reaches
// Postgres: `uuid = 'garbage'` is a 22P02 there, which renders as the error
// page with a digest instead of the admin's 404. A truncated or pasted link
// is the usual way to hit it.
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
