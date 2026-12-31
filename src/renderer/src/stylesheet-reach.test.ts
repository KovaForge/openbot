import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const renderer = import.meta.dirname;
const ui = resolve(renderer, "../../../packages/ui/src");
const specifiers = /(?:@import|\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g;

function resolveImport(from: string, specifier: string): string | undefined {
  let base: string;
  if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else if (specifier.startsWith("@openbot/ui/")) base = join(ui, specifier.slice("@openbot/ui/".length));
  else return undefined;
  return [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(
    (path) => /\.(css|tsx?)$/.test(path) && existsSync(path),
  );
}

function imports(file: string): string[] {
  return [...readFileSync(file, "utf8").matchAll(specifiers)]
    .map(([, specifier]) => resolveImport(file, specifier ?? ""))
    .filter((path) => path !== undefined);
}

function reachable(entries: string[]): Set<string> {
  const seen = new Set(entries);
  for (const file of seen) for (const next of imports(file)) seen.add(next);
  return seen;
}

describe("fork stylesheets", () => {
  it("reaches every stylesheet of styles.css from the browser or desktop app", () => {
    const entries = ["index.tsx", "helper.tsx", "features/web-client/WebWorkspace.tsx"];
    const app = reachable(entries.map((entry) => join(renderer, entry)));
    const lost = imports(join(renderer, "styles.css")).filter((path) => !app.has(path));

    expect(lost).toEqual([]);
  });
});
