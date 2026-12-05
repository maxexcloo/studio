// A route whose screen loads as its own chunk. Code that several such routes share would
// otherwise join the bundle every page loads up front.
import { type ComponentType, lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";

export function lazyScreen(load: () => Promise<{ default: ComponentType }>) {
  const Screen = lazy(load);
  return function LazyScreen() {
    return (
      <Suspense fallback={<Loading />}>
        <Screen />
      </Suspense>
    );
  };
}
