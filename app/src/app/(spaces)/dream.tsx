// Dream: the deck loads with the pushed screens, which share its data and its views' primitives.
import { lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";
import { Stage } from "@/ui/Stage";

const Deck = lazy(() =>
  import("@/components/pushed").then((module) => ({ default: module.DreamDeck })),
);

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
