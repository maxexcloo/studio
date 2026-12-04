import { ActionIcon, Menu } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { type Action, OptionsMenu } from "../../ui/ActionBar";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { AnimateDialog } from "../gallery/AnimateDialog";
import { ReportIssueDialog, useReportAction } from "../gallery/ReportIssueDialog";
import { useAnimateAction } from "../gallery/useAnimateAction";
import { type AnimateRequest, useMediaIteration } from "../gallery/useMediaAction";

import classes from "./DreamPage.module.css";

export const sideControl = { variant: "subtle", color: "gray", size: "lg", radius: "xl" } as const;
export const sideIconSize = 20;

function DeckActionMenu({ action }: { action: Action }) {
  const { label, icon: Icon, disabled, loading } = action;
  return (
    <OptionsMenu
      action={action}
      position="top"
      target={
        <PopupTooltip label={label}>
          <Menu.Target>
            <ActionIcon
              {...sideControl}
              className={classes.menuControl}
              data-touch-target
              aria-label={label}
              disabled={disabled}
              loading={loading}
            >
              {Icon && <Icon size={sideIconSize} />}
              <ChevronDown size={10} className={classes.menuMark} aria-hidden />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
      }
    />
  );
}

/**
 * Animate stays on this result so the deck's verdicts, Undo and ordering are kept. An image
 * animates; a clip's themes continue it.
 */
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
    action: animate,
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
        <DeckActionMenu action={action} />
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
        <DeckActionMenu action={report} />
        {open && (
          <ReportIssueDialog item={item} rateSource={false} onClose={() => setOpen(false)} />
        )}
      </>
    )
  );
}
