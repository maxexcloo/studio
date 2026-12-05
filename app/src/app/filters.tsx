import { lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";

const Body = lazy(() =>
  import("@/components/galleryScreens").then((module) => ({ default: module.GalleryFilters })),
);

export default function Filters() {
  return (
    <Suspense fallback={<Loading />}>
      <Body />
    </Suspense>
  );
}
