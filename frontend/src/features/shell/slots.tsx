import { type ComponentProps, lazy, Loading } from "solid-js";

import { fillSlots, type ReferencePreview } from "../../app/pages/slots";
import { fillToolReaders } from "../../app/tools/readers";
import { Bar } from "./top-bar";

const Preview = lazy(() =>
  import("../browse/reference-preview").then((m) => ({ default: m.ReferencePreview })),
);

fillSlots({
  bar: Bar,
  // Its code comes with the first screen that can open one, which it never holds up.
  referencePreview: (props: ComponentProps<typeof ReferencePreview>) => (
    <Loading fallback={null}>
      <Preview {...props} />
    </Loading>
  ),
  review: lazy(() => import("../dream/deck/review").then((m) => ({ default: m.Review }))),
});

fillToolReaders({
  civitai: () => import("../civitai/tool-cards"),
  compare: () => import("../compare/tool-cards"),
  dream: () => import("../dream/tool-cards"),
  reddit: () => import("../reddit/tool-cards"),
  storyboard: () => import("../storyboard/tool-cards"),
  taste: () => import("../taste/tool-cards"),
});
