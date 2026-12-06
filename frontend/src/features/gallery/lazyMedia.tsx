import { type ComponentProps, type ComponentType, Suspense } from "react";

import { lazyLoaded } from "../../ui/lazyLoaded";
import type { ViewerFrame as Frame } from "./ViewerFrame";
import type { Picture } from "./ViewerPicture";

const [Viewer, preloadViewer] = lazyLoaded(() =>
  import("./MediaViewer").then((module) => module.MediaViewer),
);
/**
 * The viewer with no loading fallback, for a list that opens it in a transition (`SharedMedia`):
 * the list stays as it is until the viewer has loaded, then the media morphs into it.
 */
export { Viewer as TransitionViewer, preloadViewer };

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

export type { TimelineDay } from "./DateScrubber";

const [Scrubber] = lazyLoaded(() => import("./DateScrubber").then((module) => module.DateScrubber));

/** The gallery's date scrubber, which follows a moment after the first tiles. */
export function DateScrubber(props: ComponentProps<typeof Scrubber>) {
  return (
    <Suspense fallback={null}>
      <Scrubber {...props} />
    </Suspense>
  );
}
