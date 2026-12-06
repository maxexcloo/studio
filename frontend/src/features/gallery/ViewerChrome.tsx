import {
  ActionIcon,
  Box,
  Group,
  Paper,
  Text,
  type TextProps,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import { X } from "lucide-react";
import type { ReactNode } from "react";

import { ActionBarRow } from "../../ui/ActionBar";
import { formatDate, formatShortDate, formatTime } from "../../ui/dates";
import { icons } from "../../ui/icons";
import { VideoDurationBadge } from "./VideoDurationBadge";

import classes from "./MediaViewer.module.css";

/** What the viewer header and Details name an item by. */
export type Heading = {
  title: string;
  /** When it was made, in milliseconds. */
  at?: number;
  /** Its model, steps, size and length, joined by "·". */
  meta: string;
  /** Where it came from, leading the metadata (`OriginChip`). */
  origin?: ReactNode;
  /** A video's length, for the header's badge. */
  duration?: string;
};

/** "11:30 am, Today" or "11:30 am, 2 Dec" */
function timestamp(at: number, now = new Date()) {
  const date = new Date(at);
  const day =
    date.toDateString() === now.toDateString()
      ? "Today"
      : (date.getFullYear() === now.getFullYear() ? formatShortDate : formatDate)(date);
  return `${formatTime(date)}, ${day}`;
}

/** An item's title with when it was made beside it, as the viewer header and Details show it. */
export function ViewerTitle({
  heading,
  ...props
}: TextProps & { heading: Heading; component?: "h2" }) {
  return (
    <Text size="sm" lh={1.25} {...props}>
      <Text component="strong" inherit fw={700}>
        {heading.title}
      </Text>
      {heading.at !== undefined && (
        <>
          {" · "}
          <Text component="time" dateTime={new Date(heading.at).toISOString()} inherit>
            {timestamp(heading.at)}
          </Text>
        </>
      )}
    </Text>
  );
}

/** Its origin, model, size and length under its title; `full` wraps rather than truncating. */
export function ViewerMetadata({ heading, full }: { heading: Heading; full?: boolean }) {
  return (
    (heading.meta || heading.origin) && (
      <Text size="xs" lh={1.25} truncate={!full}>
        {heading.origin}
        {heading.origin && heading.meta && " · "}
        {heading.meta}
      </Text>
    )
  );
}

/**
 * The viewer header's title and metadata panel. `wrap` lets the title take two lines and the
 * metadata wrap, where nothing beside it needs the room; `durationBadge` shows a video's length
 * as a badge before them.
 */
export function ViewerInfo({
  heading,
  wrap,
  durationBadge,
}: {
  heading: Heading;
  wrap?: boolean;
  durationBadge?: boolean;
}) {
  return (
    <Paper withBorder radius="md" px="sm" py={4} miw={0}>
      <Group gap="xs" wrap="nowrap">
        <VideoDurationBadge duration={durationBadge ? (heading.duration ?? "") : ""} inline />
        <Box miw={0}>
          <ViewerTitle heading={heading} {...(wrap ? { lineClamp: 2 } : { truncate: true })} />
          <ViewerMetadata heading={heading} full={wrap} />
        </Box>
      </Group>
    </Paper>
  );
}

export function ViewerChrome({
  heading,
  position,
  actions,
  hidden,
  close,
  closeLabel,
  details,
  focusClose,
}: {
  heading?: Heading;
  /** "3 / 40", or the shown side's name, for assistive technology. */
  position?: string;
  actions?: ReactNode;
  hidden?: boolean;
  close: () => void;
  closeLabel: string;
  details?: { opened: boolean; phone: boolean; toggle: () => void };
  focusClose?: boolean;
}) {
  if (hidden) return null;
  return (
    <ActionBarRow
      className={classes.topBar}
      data-chrome
      aria-label="Viewer Header"
      onClick={(event) => event.stopPropagation()}
    >
      <Group gap={6} wrap="nowrap" miw={0}>
        {/* Docked Details carries the title itself. */}
        {heading && !(details?.opened && !details.phone) && <ViewerInfo heading={heading} />}
        {position && (
          <VisuallyHidden role="status" aria-label="Current Result">
            {position}
          </VisuallyHidden>
        )}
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
    </ActionBarRow>
  );
}
