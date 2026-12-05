// Loads Base UI's slider after the first paint; a same-height spacer holds its place meanwhile.
import type { Slider as SliderPrimitive } from "@base-ui/react/slider";
import { lazy, Suspense } from "react";

const Base = lazy(() => import("./slider-base").then((module) => ({ default: module.Slider })));

export function Slider(props: SliderPrimitive.Root.Props) {
  return (
    <Suspense fallback={<div className="h-3.5 w-full" />}>
      <Base {...props} />
    </Suspense>
  );
}
