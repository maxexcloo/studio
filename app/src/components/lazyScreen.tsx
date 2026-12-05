// A pushed route whose screen loads with every other pushed screen as one chunk (pushed.tsx).
// Code that several separately loaded routes share would otherwise join the bundle every page
// loads up front.
import { type ComponentType, lazy, Suspense } from "react";

import { Loading } from "@/ui/Loading";

type Pushed = typeof import("./pushed");

export function lazyScreen(
  name: { [K in keyof Pushed]: Pushed[K] extends ComponentType ? K : never }[keyof Pushed],
) {
  const Screen = lazy(() =>
    import("./pushed").then((module) => ({ default: module[name] as ComponentType })),
  );
  return function LazyScreen() {
    return (
      <Suspense fallback={<Loading />}>
        <Screen />
      </Suspense>
    );
  };
}
