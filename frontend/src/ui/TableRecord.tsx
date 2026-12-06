import { Anchor, Text, Tooltip } from "@mantine/core";
import type { ReactNode } from "react";

import { NameWithFlags } from "./NameWithFlags";

import classes from "./DataTable.module.css";

/** A filename's underscores and dots offer line breaks, so it wraps between its words. */
const softBreaks = (name: ReactNode) =>
  typeof name === "string"
    ? name
        .split(/(?<=[_.])/)
        .flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]))
    : name;

/**
 * A record's name, any `flags` after it and its detail in its table's main cell; with `onOpen` the
 * name opens the record (its row menu's first action, named by `openLabel`) and shows any
 * `tooltip` on hover or focus. Flags sit outside the name's link.
 */
export function TableRecord({
  name,
  flags,
  detail,
  onOpen,
  openLabel,
  tooltip,
}: {
  name: ReactNode;
  flags?: ReactNode;
  detail?: ReactNode;
  onOpen?: () => void;
  openLabel?: string;
  tooltip?: ReactNode;
}) {
  const title = onOpen ? (
    <Tooltip
      label={tooltip}
      // Undefined keeps the theme's touch default.
      disabled={tooltip ? undefined : true}
      events={{ hover: true, focus: true, touch: false }}
    >
      <Anchor
        component="button"
        type="button"
        size="sm"
        fw={500}
        maw="100%"
        ta="start"
        className={classes.recordText}
        aria-label={openLabel}
        onClick={onOpen}
      >
        {softBreaks(name)}
      </Anchor>
    </Tooltip>
  ) : (
    <Text size="sm" fw={500} className={classes.recordText}>
      {softBreaks(name)}
    </Text>
  );
  return (
    <>
      <NameWithFlags name={title} flags={flags} />
      {detail && (
        <Text size="xs" c="dimmed" className={classes.recordText}>
          {detail}
        </Text>
      )}
    </>
  );
}
