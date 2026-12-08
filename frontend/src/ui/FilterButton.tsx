import { ActionIcon, Badge, Button } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { KeyboardEvent, Ref } from "react";

import { iconSizes } from "../theme";
import { icons } from "./icons";
import { usePhone } from "./usePhone";

import classes from "./FilterButton.module.css";

/**
 * Filter triggers show the active count. A `chip` leaves out the chevron.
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
        px="2xs"
      >
        <icons.filter />
        <ChevronDown size={iconSizes.xs} />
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
      leftSection={phone ? undefined : <icons.filter />}
      rightSection={chip ? undefined : <ChevronDown size={iconSizes.sm} />}
    >
      {phone ? <icons.filter size={iconSizes.md} /> : "Filter"}
      {badge}
    </Button>
  );
}
