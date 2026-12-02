import { ActionIcon, Badge, Button } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

import { icons } from "./icons";
import { usePhone } from "./usePhone";

import classes from "./FilterButton.module.css";

/**
 * Every Filter trigger: named with a ▾ where there is room, and counting the filters on. On phones,
 * and in an action bar (`compact`), it is its icon and a small ▾, unbordered like the bar's other
 * actions, or a bordered `chip` in a row of chips.
 */
export function FilterButton({
  label,
  count,
  opened,
  chip,
  compact = false,
  onClick,
  ref,
}: {
  label: string;
  count: number;
  opened: boolean;
  chip?: boolean;
  compact?: boolean;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const phone = usePhone();
  const active = count > 0 || opened;
  const badge = count > 0 && (
    <Badge size="xs" circle variant="filled" pos="absolute" top={-4} right={-4} aria-hidden>
      {count}
    </Badge>
  );
  const props = {
    ref,
    "aria-label": label,
    "aria-haspopup": "dialog",
    "aria-expanded": opened,
    pos: "relative",
    style: { overflow: "visible" },
    onClick,
    onKeyDown: (event: KeyboardEvent) => {
      // Escape on its trigger closes its own popup, not the layer it sits in.
      if (event.key !== "Escape" || !opened) return;
      event.preventDefault();
      event.stopPropagation();
      onClick();
    },
  } as const;
  if ((phone || compact) && !chip)
    return (
      <ActionIcon
        {...props}
        variant={active ? "light" : "subtle"}
        color={active ? undefined : "gray"}
        w="auto"
        px={4}
      >
        <icons.filter size={18} />
        <ChevronDown size={12} />
        {badge}
      </ActionIcon>
    );
  return (
    <Button
      {...props}
      size="sm"
      radius="xl"
      className={phone ? `${classes.button} ${classes.icon}` : classes.button}
      variant={active ? "light" : "default"}
      leftSection={phone ? undefined : <icons.filter size={15} />}
      rightSection={phone ? undefined : <ChevronDown size={14} />}
    >
      {phone ? (
        <>
          <icons.filter size={16} />
          <ChevronDown size={12} />
        </>
      ) : (
        "Filter"
      )}
      {badge}
    </Button>
  );
}
