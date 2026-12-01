import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// #506 — React Native on Android throws on an accessibility role outside its
// own enum (ReactAccessibilityDelegate.AccessibilityRole.fromValue), and the
// throw is a crash on the frame that mounts the view. iOS accepts more roles
// («tabbar»), so a literal that VoiceOver reads fine can kill the Android app
// on launch — which is how the first Android build died. This pins every
// literal role in the app's source against the enum of the React Native the
// app actually ships, read from the package itself.

const ROOT = join(__dirname, "..");
const DELEGATE =
  "node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/uimanager/ReactAccessibilityDelegate.kt";

function androidRoles(): Set<string> {
  const kt = readFileSync(join(ROOT, DELEGATE), "utf8");
  const body = kt.slice(kt.indexOf("enum class AccessibilityRole"));
  const block = body.slice(body.indexOf("{") + 1, body.indexOf(";"));
  return new Set(
    block
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("accessibility roles exist on Android (#506)", () => {
  it("the enum is read from the installed React Native", () => {
    const roles = androidRoles();
    expect(roles.has("button")).toBe(true);
    expect(roles.has("tablist")).toBe(true);
    expect(roles.has("tabbar")).toBe(false);
  });

  // `role` (the ARIA prop) is left out: RN maps it in JS first («heading» →
  // header), so its values are not the native enum's.
  it("no literal accessibilityRole in the app's source is unknown to Android", () => {
    const roles = androidRoles();
    const found: string[] = [];
    const bad: string[] = [];
    for (const file of sourceFiles(join(ROOT, "src"))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/\baccessibilityRole=\{?["']([a-z_]+)["']/g)) {
        found.push(m[1]);
        if (!roles.has(m[1])) bad.push(`${file.slice(ROOT.length + 1)}: ${m[1]}`);
      }
    }
    expect(found.length).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });
});
