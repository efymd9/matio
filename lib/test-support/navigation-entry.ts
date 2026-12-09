// Tests only: make the document look as if it had been LOADED on `url` — what
// lib/ad-pixels.ts:documentBornTrackerFree reads from the navigation entry,
// which a client-side navigation never changes. Shadows the method with an
// own property on `performance` (the real one lives on its prototype, or not
// at all); the returned undo removes the shadow.
export function documentLoadedOn(url: string): () => void {
  Object.defineProperty(performance, "getEntriesByType", {
    configurable: true,
    value: (type: string) => (type === "navigation" ? [{ name: url }] : []),
  });
  return () => {
    delete (performance as { getEntriesByType?: unknown }).getEntriesByType;
  };
}
