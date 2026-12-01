import { lazyLoaded } from "../../ui/lazyLoaded";

export const [ZoomImage, loadZoomImage] = lazyLoaded(() =>
  import("./ZoomImage").then((module) => module.ZoomImage),
);
