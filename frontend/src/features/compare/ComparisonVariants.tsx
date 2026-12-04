import { ActionIcon, Group, Text, Tooltip } from "@mantine/core";
import { type CSSProperties, type ComponentProps, type ReactNode } from "react";

import { icons } from "../../ui/icons";

import classes from "./ComparePage.module.css";

export function ComparisonVariants({
  scroll,
  count,
  ...props
}: ComponentProps<"div"> & { scroll: boolean; count: number }) {
  return (
    <div
      {...props}
      className={scroll ? classes.track : classes.grid}
      style={scroll ? undefined : ({ "--columns": Math.min(count || 1, 3) } as CSSProperties)}
      role={scroll ? "region" : undefined}
      aria-label={scroll ? "Comparison Variants" : undefined}
    />
  );
}

export function ComparisonVariant({
  active,
  scroll,
  caption,
  children,
}: {
  active: boolean;
  scroll: boolean;
  caption?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={classes.variant} data-active={active || undefined} inert={scroll && !active}>
      {children}
      {caption && <div className={classes.caption}>{caption}</div>}
    </div>
  );
}

export function VariantNavigation({
  active,
  count,
  kind,
  select,
}: {
  active: number;
  count: number;
  kind: string;
  select: (index: number) => void;
}) {
  return (
    <Group wrap="nowrap" gap={4}>
      <Tooltip label="Previous Variant">
        <ActionIcon
          aria-label="Previous Variant"
          variant="subtle"
          color="gray"
          disabled={active === 0}
          onClick={() => select(active - 1)}
        >
          <icons.previous size={18} />
        </ActionIcon>
      </Tooltip>
      <Text size="xs" c="dimmed" aria-live="polite" className={classes.count}>
        {kind} {active + 1} of {count}
      </Text>
      <Tooltip label="Next Variant">
        <ActionIcon
          aria-label="Next Variant"
          variant="subtle"
          color="gray"
          disabled={active >= count - 1}
          onClick={() => select(active + 1)}
        >
          <icons.next size={18} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

export function winnerKey(key: string) {
  return /^\d$/.test(key) ? (Number(key) + 9) % 10 : undefined;
}
