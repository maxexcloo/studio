// Gallery's row of unfinished runs, which loads only for accounts that choose to show them.
import { lazy, Suspense } from "react";
import type { StoreGalleryWork } from "studio-web/types";

const UnfinishedWork = lazy(() => import("./UnfinishedWork"));

export function UnfinishedWorkRow({ work }: { work: StoreGalleryWork | null | undefined }) {
  if (!work || work === "none") return null;
  return (
    <Suspense>
      <UnfinishedWork show={work} />
    </Suspense>
  );
}
