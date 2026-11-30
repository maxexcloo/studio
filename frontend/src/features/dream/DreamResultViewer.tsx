import type { ComponentProps } from "react";

import { MediaViewer } from "../gallery/MediaViewer";
import { type Verdict, viewerChoices } from "./choices";
import { useDreamAnimate } from "./DreamReviewActions";
import type { DreamItem } from "./queries";

/** An unseen project result keeps its verdicts while an animation is staged or queued. */
export function DreamResultViewer({
  item,
  pending,
  act,
  actions,
  ...props
}: ComponentProps<typeof MediaViewer> & {
  item: DreamItem;
  pending: boolean;
  act?: (verdict: Verdict) => void;
}) {
  const { action, dialog } = useDreamAnimate(item);
  return (
    <>
      <MediaViewer
        item={item}
        actions={
          actions ??
          (act
            ? viewerChoices({ kind: "dream", key: item.id, item }, act, pending, action)
            : undefined)
        }
        {...props}
      />
      {act && dialog}
    </>
  );
}
