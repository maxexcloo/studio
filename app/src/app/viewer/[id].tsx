// The viewer loads with Gallery's chunk, which shares its iterate menus with the gallery's tiles,
// so that code stays out of the bundle every page loads up front.
import { lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";

const Body = lazy(() =>
  import("@/components/galleryScreens").then((module) => ({ default: module.Viewer })),
);

export default function Viewer() {
  return (
    <Suspense
      fallback={
        <Screen centred>
          <Loading />
        </Screen>
      }
    >
      <Body />
    </Suspense>
  );
}
