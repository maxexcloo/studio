import { type ComponentProps, type ComponentType, Suspense } from "react";

import { lazyLoaded } from "../../ui/lazyLoaded";
import type { ViewerFrame as Frame } from "./ViewerFrame";
import type { Picture } from "./ViewerPicture";

const [Viewer, preloadViewer] = lazyLoaded(() =>
  import("./MediaViewer").then((module) => module.MediaViewer),
);
export { preloadViewer };

/** The gallery's viewer, loaded as it first opens. */
export function MediaViewer(props: ComponentProps<typeof Viewer>) {
  return (
    <Suspense fallback={null}>
      <Viewer {...props} />
    </Suspense>
  );
}

const [LoadedFrame] = lazyLoaded(() =>
  import("./ViewerFrame").then((module) => module.ViewerFrame as ComponentType<object>),
);

/** The viewer for other surfaces' items and bare previews, loaded as it first opens. */
export function ViewerFrame<T extends Picture>(props: Parameters<typeof Frame<T>>[0]) {
  return (
    <Suspense fallback={null}>
      <LoadedFrame {...props} />
    </Suspense>
  );
}

export const [MediaComparison] = lazyLoaded(() =>
  import("./MediaComparison").then((module) => module.MediaComparison),
);

export const [ZoomImage] = lazyLoaded(() =>
  import("./ZoomImage").then((module) => module.ZoomImage),
);
