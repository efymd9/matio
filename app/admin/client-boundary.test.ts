import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The server/client boundary of the admin (#512). On the server, every
// export of a "use client" module is a client reference — a function, not
// the value — so a Server Component may pass such an export through as a
// prop, but reading a property off it yields `undefined` (or throws, for a
// CommonJS module). Vitest imports the real module and cannot see it: the
// show page's section nav shipped `href="#undefined"` links that way. This
// guard reads the source of every server file of the admin and fails on any
// `Name.` / `Name?.` / `Name[` where `Name` comes from a client module.

const ROOT = path.resolve(__dirname, "../..");
const SCANNED = ["app/admin", "components/admin"];

const USE_CLIENT = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use client["']/;
const NAMED_IMPORT = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["'];?/g;

function isClientSource(source: string): boolean {
  return USE_CLIENT.test(source);
}

function resolveModule(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = path.join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else return null; // a package: not ours to judge
  for (const candidate of [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    path.join(base, "index.tsx"),
    path.join(base, "index.ts"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Names a server source imports from client modules and then dots into. */
function clientValuesReadOnServer(
  source: string,
  isClientModule: (spec: string) => boolean,
): string[] {
  const offenders: string[] = [];
  const body = source.replace(NAMED_IMPORT, "");
  for (const match of source.matchAll(NAMED_IMPORT)) {
    const [, typeOnly, specifiers, spec] = match;
    if (typeOnly || !isClientModule(spec)) continue;
    for (const raw of specifiers.split(",")) {
      const item = raw.trim();
      if (!item || item.startsWith("type ")) continue;
      const local = item.split(/\s+as\s+/).pop()!.trim();
      if (new RegExp(`\\b${local}\\s*(?:\\?\\.|\\.|\\[)`).test(body)) {
        offenders.push(local);
      }
    }
  }
  return offenders;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    if (!/\.tsx?$/.test(name) || /\.(test|stories)\.tsx?$/.test(name)) return [];
    return [full];
  });
}

describe("admin server files never read a property off a client export", () => {
  it("the detector flags the bug it exists for, and not a pass-through", () => {
    const client = (spec: string) => spec === "@/components/admin/show-form";
    expect(
      clientValuesReadOnServer(
        `import { SHOW_FORM_SECTIONS, ShowForm } from "@/components/admin/show-form";
         const sections = [{ id: SHOW_FORM_SECTIONS.details }];
         const el = <ShowForm initial={EMPTY} />;`,
        client,
      ),
    ).toEqual(["SHOW_FORM_SECTIONS"]);
    expect(
      clientValuesReadOnServer(
        `import { EMPTY_SHOW_FORM as EMPTY, ShowForm } from "@/components/admin/show-form";
         const el = <ShowForm initial={EMPTY} />;`,
        client,
      ),
    ).toEqual([]);
    // The same read off a module with no directive is fine.
    expect(
      clientValuesReadOnServer(
        `import { SHOW_FORM_SECTIONS } from "@/components/admin/show-form-sections";
         const id = SHOW_FORM_SECTIONS.details;`,
        client,
      ),
    ).toEqual([]);
  });

  it("holds for every server file under app/admin and components/admin", () => {
    const files = SCANNED.flatMap((dir) => walk(path.join(ROOT, dir)));
    expect(files.length).toBeGreaterThan(20);
    const clientCache = new Map<string, boolean>();
    const offences: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (isClientSource(source)) continue;
      const isClientModule = (spec: string) => {
        const resolved = resolveModule(file, spec);
        if (!resolved) return false;
        if (!clientCache.has(resolved)) {
          clientCache.set(resolved, isClientSource(readFileSync(resolved, "utf8")));
        }
        return clientCache.get(resolved)!;
      };
      for (const name of clientValuesReadOnServer(source, isClientModule)) {
        offences.push(`${path.relative(ROOT, file)}: ${name}`);
      }
    }
    expect(offences).toEqual([]);
  });
});
