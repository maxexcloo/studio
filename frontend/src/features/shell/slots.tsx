import {
  type ComponentProps,
  createMemo,
  createSignal,
  getOwner,
  isDisposed,
  lazy,
  Loading,
  runWithOwner,
  untrack,
} from "solid-js";

import {
  fillSlots,
  type Posted,
  type PostRows,
  type ReferencePreview,
} from "../../app/pages/slots";
import { fillToolReaders } from "../../app/tools/readers";
import { noop } from "../../queries/client/client";
import { Bar } from "./top-bar";

const Preview = lazy(() =>
  import("../browse/reference-preview").then((m) => ({ default: m.ReferencePreview })),
);
const postingRows = () => import("../civitai/posting");
const PostedRows = lazy(() => postingRows().then((m) => ({ default: m.Posted })));

/**
 * Post to Civitai's row, whose code stays out of the first page load as the menus' own does. Its hooks are
 * set up in the menu's owner, in a memo of their own, once it is here; until then there is no row.
 */
function usePostRows(): PostRows {
  const owner = getOwner();
  const [rows, setRows] = createSignal<PostRows>();
  postingRows().then((m) => {
    if (owner && isDisposed(owner)) return;
    const mounted = runWithOwner(owner, () => createMemo(() => untrack(m.usePostRows)));
    setRows(() => untrack(mounted));
  }, noop);
  return (items, done) => rows()?.(items, done) ?? [];
}

fillSlots({
  bar: Bar,
  posted: (props: ComponentProps<typeof Posted>) => (
    <Loading fallback={null}>
      <PostedRows {...props} />
    </Loading>
  ),
  usePostRows,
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
