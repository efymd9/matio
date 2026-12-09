import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// Every server action of the admin panel is a public POST endpoint: Next
// routes an action call by its id, whatever page it is posted to, so the
// proxy's /admin(.*) gate is not what protects it — the action's own admin
// check is. This suite proves that check runs FIRST in every one of them:
// each exported function of every "use server" file under app/admin/**,
// found on disk (a new action, or a new actions file, is covered without
// touching this test), is called by a signed-in NON-admin with a spread of
// argument shapes, and must consult the admin gate and touch nothing — no
// database access of any kind, no cache revalidation, no Blob delete, no Mux
// or Resend client, no redirect. Anything reaching those before the gate has
// said yes fails here by name.
//
// The gate is faked at its boundary (lib/admin.ts): requireAdmin throws the
// way the real redirect("/") does, getCurrentAdmin answers null. That the
// real gate refuses a non-admin is lib/admin.test.ts's job.
const h = vi.hoisted(() => ({
  /** Side effects observed since the last reset — any one is a breach. */
  effects: [] as string[],
  /** How many times the admin gate was consulted since the last reset. */
  gateCalls: 0,
}));

const effect = (name: string) => () => {
  h.effects.push(name);
};

vi.mock("@/lib/admin", () => ({
  requireAdmin: async () => {
    h.gateCalls += 1;
    throw new Error("NEXT_REDIRECT /");
  },
  getCurrentAdmin: async () => {
    h.gateCalls += 1;
    return null;
  },
  getCurrentUser: async () => null,
  getOrSyncCurrentUser: async () => null,
}));

// Any property read on the database client is a breach: select, insert,
// update, delete, execute, transaction, query… — recorded, and answered with
// a chain that resolves to no rows so the action does not crash before the
// assertion names it.
vi.mock("@/db", () => {
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) =>
      prop === "then"
        ? (resolve: (v: unknown) => unknown) => resolve([])
        : chain,
    apply: () => chain,
  });
  return {
    db: new Proxy(
      {},
      {
        get: (_t, prop) => {
          h.effects.push(`db.${String(prop)}`);
          return chain;
        },
      },
    ),
  };
});

vi.mock("next/cache", () => ({
  revalidatePath: effect("revalidatePath"),
  revalidateTag: effect("revalidateTag"),
  refresh: effect("refresh"),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    h.effects.push(`redirect ${to}`);
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
  notFound: () => {
    h.effects.push("notFound");
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@vercel/blob", () => ({ del: effect("blob.del"), put: effect("blob.put") }));
vi.mock("@/lib/mux", () => ({ getMux: effect("getMux") }));
vi.mock("@/lib/resend", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/resend")>()),
  getResend: effect("getResend"),
  resendConfigured: () => true,
}));
vi.mock("@sentry/nextjs", () => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  // A signed-in account that is not an admin.
  auth: async () => ({ userId: "user_plain_viewer" }),
  currentUser: async () => null,
}));

const ROOT = path.resolve(__dirname);

function serverActionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return serverActionFiles(full);
    if (!/\.tsx?$/.test(entry.name) || /\.(test|stories)\.tsx?$/.test(entry.name)) return [];
    // The directive is the file's first statement (after comments).
    const source = readFileSync(full, "utf8").replace(/^(\s*\/\/[^\n]*\n|\s*\/\*[\s\S]*?\*\/)*/, "");
    return /^\s*["']use server["']/.test(source) ? [full] : [];
  });
}

const UUID = "5b0e7d1c-4a2f-4c3e-8d9b-0a1b2c3d4e5f";

// A FormData that answers every field: a uuid-shaped string, so an action
// that validates its inputs before anything else still gets far enough to
// show whether the admin check came first.
function permissiveForm(): FormData {
  const form = new FormData();
  const get = form.get.bind(form);
  const getAll = form.getAll.bind(form);
  form.get = (name: string) => get(name) ?? UUID;
  form.getAll = (name: string) => (getAll(name).length ? getAll(name) : [UUID]);
  form.has = () => true;
  return form;
}

const ARGUMENT_SHAPES: Array<() => unknown[]> = [
  () => [],
  () => [UUID],
  () => [UUID, UUID],
  () => [UUID, UUID, UUID, UUID],
  () => [permissiveForm()],
  () => [undefined, permissiveForm()],
  () => [UUID, permissiveForm()],
  () => [UUID, undefined, permissiveForm()],
  () => [UUID, UUID, permissiveForm()],
  () => [UUID, UUID, undefined, permissiveForm()],
  () => [{ id: UUID, showId: UUID, episodeId: UUID }],
];

const files = serverActionFiles(ROOT);
const actions: Array<{ name: string; fn: (...args: unknown[]) => Promise<unknown> }> = [];
for (const file of files) {
  const mod = (await import(file)) as Record<string, unknown>;
  for (const [exportName, value] of Object.entries(mod)) {
    if (typeof value !== "function") continue;
    actions.push({
      name: `${path.relative(ROOT, file)}:${exportName}`,
      fn: value as (...args: unknown[]) => Promise<unknown>,
    });
  }
}

beforeEach(() => {
  h.effects = [];
  h.gateCalls = 0;
});

describe("admin server actions — the admin check runs before anything else", () => {
  it("finds the panel's action files and every action in them", () => {
    // A floor, not an exact count: a new action raises it without editing
    // this file; an import that silently found nothing cannot pass.
    expect(files.map((f) => path.relative(ROOT, f)).sort()).toEqual(
      expect.arrayContaining([
        "actions.ts",
        "careers/actions.ts",
        "ideas/actions.ts",
        "links/actions.ts",
        "reminder-actions.ts",
      ]),
    );
    expect(actions.length).toBeGreaterThanOrEqual(27);
  });

  it.each(actions.map((a) => [a.name, a.fn] as const))(
    "%s: a non-admin is stopped at the gate and nothing is touched",
    async (_name, fn) => {
      for (const shape of ARGUMENT_SHAPES) {
        h.effects = [];
        const args = shape();
        await fn(...args).catch(() => undefined);
        expect(h.effects, `called with ${args.length} argument(s)`).toEqual([]);
      }
      // Not merely "touched nothing": the action asked the gate. An action
      // that returns early on its arguments for every shape above would
      // otherwise pass without any admin check at all.
      expect(h.gateCalls).toBeGreaterThan(0);
    },
  );
});
