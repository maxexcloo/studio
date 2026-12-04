import { type ComponentProps, Suspense } from "react";

import { lazyLoaded } from "../../ui/lazyLoaded";

const [Viewer] = lazyLoaded(() => import("./MediaViewer").then((module) => module.MediaViewer));

export function MediaViewer(props: ComponentProps<typeof Viewer>) {
  return (
    <Suspense fallback={null}>
      <Viewer {...props} />
    </Suspense>
  );
}

export const [MediaComparison] = lazyLoaded(() =>
  import("./MediaComparison").then((module) => module.MediaComparison),
);

export const [ZoomImage] = lazyLoaded(() =>
  import("./ZoomImage").then((module) => module.ZoomImage),
);
