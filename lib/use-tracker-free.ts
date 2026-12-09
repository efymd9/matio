import { useState } from "react";

import { documentBornTrackerFree, isTrackerFreePath } from "@/lib/ad-pixels";

// Must a third-party loader stay silent right now? (lib/ad-pixels.ts.) True
// for the whole life of a document born on a tracker-free URL, and while the
// current path is a tracker-free one in any other document. The birth is read
// once, on the first render: a document's navigation entry never changes.
export function useTrackerFree(pathname: string | null): boolean {
  const [bornTrackerFree] = useState(documentBornTrackerFree);
  return bornTrackerFree || isTrackerFreePath(pathname);
}
