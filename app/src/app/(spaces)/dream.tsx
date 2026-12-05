// Dream: the deck loads after first paint, so its stage, card and menus stay out of the entry.
import { lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";
import { Stage } from "@/ui/Stage";

const Deck = lazy(() => import("@/components/dream/Deck"));

export default function Dream() {
  return (
    <Suspense
      fallback={
        <Stage>
          <Loading />
        </Stage>
      }
    >
      <Deck />
    </Suspense>
  );
}
