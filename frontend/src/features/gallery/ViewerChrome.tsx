import { ActionIcon, Box, Group, Paper, Text, type TextProps, Tooltip } from "@mantine/core";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import type { MediaItem } from "../../../../shared/media";
import { icons } from "../../ui/icons";
import { useGenerationActions } from "../generation/GenerationProvider";
import {
  comparisonVariant,
  mediaTimestamp,
  mediaTitle,
  modelSummary,
  videoDuration,
} from "./mediaLabels";
import { mediaSource } from "./mediaSource";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaViewer.module.css";

/**
 * Its model and steps, then its size and length, under its title in the viewer header and
 * Details; `full` wraps rather than truncating.
 */
export function ViewerMetadata({
  item,
  full,
  variant,
  showDuration = true,
}: {
  item: MediaItem;
  full?: boolean;
  showDuration?: boolean;
  variant?: string;
}) {
  const { profiles } = useGenerationActions();
  const summary = modelSummary(item, profiles);
  const { width, height } = mediaSource(item);
  // A comparison's variant may name the model or steps the summary also gives; each shows once.
  const line = [
    ...new Set([
      variant ?? comparisonVariant(item),
      ...summary.split(" · "),
      width && height ? `${width} × ${height}` : "",
      showDuration ? videoDuration(item) : "",
    ]),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    line && (
      <Text size="xs" lh={1.25} truncate={!full}>
        {line}
      </Text>
    )
  );
}

/** An item's title with when it was made beside it, as the viewer header and Details show it. */
export function ViewerTitle({
  item,
  title = mediaTitle(item),
  ...props
}: TextProps & { item: MediaItem; title?: string; component?: "h2" }) {
  const timestamp = mediaTimestamp(item);
  return (
    <Text size="sm" lh={1.25} {...props}>
      <Text component="strong" inherit fw={700}>
        {title}
      </Text>
      {timestamp && (
        <>
          {" · "}
          <Text component="time" dateTime={timestamp.value} inherit>
            {timestamp.label}
          </Text>
        </>
      )}
    </Text>
  );
}

/**
 * The viewer header's title and metadata panel. `wrap` lets the title take two lines and the
 * metadata wrap, where nothing beside it needs the room.
 */
export function ViewerInfo({
  item,
  variant,
  wrap,
  durationBadge,
}: {
  item: MediaItem;
  variant?: string;
  wrap?: boolean;
  durationBadge?: boolean;
}) {
  const duration = durationBadge ? videoDuration(item) : "";
  return (
    <Paper withBorder radius="md" px="sm" py={4} miw={0}>
      <Group gap="xs" wrap="nowrap">
        <VideoDurationBadge duration={duration} inline />
        <Box miw={0}>
          <ViewerTitle item={item} {...(wrap ? { lineClamp: 2 } : { truncate: true })} />
          <ViewerMetadata item={item} variant={variant} full={wrap} showDuration={!durationBadge} />
        </Box>
      </Group>
    </Paper>
  );
}

export function ViewerChrome({
  item,
  label,
  actions,
  hidden,
  hideInfo,
  close,
  closeLabel,
  details,
  focusClose,
}: {
  item?: MediaItem;
  label?: ReactNode;
  actions?: ReactNode;
  hidden?: boolean;
  hideInfo?: boolean;
  close: () => void;
  closeLabel: string;
  details?: { opened: boolean; phone: boolean; toggle: () => void };
  focusClose?: boolean;
}) {
  if (hidden) return null;
  return (
    <Group
      className={classes.topBar}
      data-chrome
      role="group"
      aria-label="Viewer Header"
      justify="space-between"
      align="flex-start"
      wrap="nowrap"
      onClick={(event) => event.stopPropagation()}
    >
      <Group gap={6} wrap="nowrap" miw={0}>
        {/* Docked Details carries the title itself. */}
        {item && !hideInfo && !(details?.opened && !details.phone) && <ViewerInfo item={item} />}
        {label}
      </Group>
      <Group gap={6} wrap="nowrap" className={classes.topActions}>
        {actions}
        {details && (
          <Tooltip
            label={details.phone ? "Details" : details.opened ? "Hide Details" : "Show Details"}
          >
            <ActionIcon
              data-autofocus={!focusClose || undefined}
              variant="default"
              aria-label="Generation Details"
              aria-expanded={details.opened}
              onClick={details.toggle}
            >
              <icons.details size={18} />
            </ActionIcon>
          </Tooltip>
        )}
        <Tooltip label="Close (Esc)">
          <ActionIcon
            data-autofocus={focusClose || !details || undefined}
            variant="default"
            aria-label={closeLabel}
            onClick={close}
          >
            <X size={18} />
          </ActionIcon>
        </Tooltip>
      </Group>
    </Group>
  );
}
