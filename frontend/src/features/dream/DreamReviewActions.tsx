import { useState } from "react";

import type { MediaItem } from "../../types";
import { ActionBarGroups } from "../../ui/ActionBar";
import { AnimateDialog } from "../gallery/AnimateDialog";
import { ReportIssueDialog, useReportAction } from "../gallery/ReportIssueDialog";
import { useAnimateAction } from "../gallery/useAnimateAction";
import { type AnimateRequest, useMediaIteration } from "../gallery/useMediaAction";

/** Animate stays on this result so the deck's verdicts, Undo and ordering are kept. */
export function useDreamAnimate(item: MediaItem) {
  const [review, setReview] = useState<{
    id: string;
    request: AnimateRequest & { manual?: boolean };
  }>();
  const open = (request: AnimateRequest & { manual?: boolean }) =>
    setReview({ id: item.id, request });
  const iteration = useMediaIteration(item);
  const animate = useAnimateAction(item, {
    busy: iteration.isPending,
    loading: iteration.isPending,
    manualPrompt: true,
    onRun: (request) => iteration.mutate(request),
    onReview: open,
    onEdit: (profileId, instruction) =>
      open({ theme: "custom", manual: true, profileId, instruction }),
  });
  return {
    action: item.type === "image" ? animate : null,
    dialog: review?.id === item.id && (
      <AnimateDialog item={item} {...review.request} onClose={() => setReview(undefined)} />
    ),
  };
}

export function DreamAnimate({ item }: { item: MediaItem }) {
  const { action, dialog } = useDreamAnimate(item);
  return (
    action && (
      <>
        <ActionBarGroups groups={[[action]]} labelled={["animate"]} />
        {dialog}
      </>
    )
  );
}

export function DreamReport({ item }: { item: MediaItem }) {
  const [open, setOpen] = useState(false);
  const report = useReportAction(item, { onCustom: () => setOpen(true), rateSource: false });
  return (
    report && (
      <>
        <ActionBarGroups groups={[[report]]} labelled={["report"]} />
        {open && (
          <ReportIssueDialog item={item} rateSource={false} onClose={() => setOpen(false)} />
        )}
      </>
    )
  );
}
