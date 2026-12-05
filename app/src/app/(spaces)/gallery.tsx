// Gallery's body loads as its own chunk shortly after start, so the space costs the entry nothing
// and a first swipe to it seldom waits.
import { lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";

const load = () => import("@/components/galleryScreens");
const Body = lazy(() => load().then((module) => ({ default: module.Gallery })));
setTimeout(() => void load(), 3000);

export default function Gallery() {
  return (
    <Suspense fallback={<Loading />}>
      <Body />
    </Suspense>
  );
}
