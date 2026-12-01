import { Badge, Button, Tooltip } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { Ref } from "react";

import { icons } from "./icons";
import { usePhone } from "./usePhone";

import classes from "./FilterButton.module.css";

/**
 * Every Filter trigger: named with a ▾ where there is room, its icon alone on phones, and counting
 * the filters on.
 */
export function FilterButton({
  label,
  count,
  opened,
  onClick,
  ref,
}: {
  label: string;
  count: number;
  opened: boolean;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const phone = usePhone();
  return (
    <Tooltip label={label} disabled={!phone || opened}>
      <Button
        ref={ref}
        size="sm"
        radius="xl"
        className={phone ? `${classes.button} ${classes.icon}` : classes.button}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={opened}
        variant={count || opened ? "light" : "default"}
        leftSection={phone ? undefined : <icons.filter size={15} />}
        rightSection={phone ? undefined : <ChevronDown size={14} />}
        pos="relative"
        style={{ overflow: "visible" }}
        onClick={onClick}
        onKeyDown={(event) => {
          // Escape on its trigger closes its own popup, not the layer it sits in.
          if (event.key !== "Escape" || !opened) return;
          event.preventDefault();
          event.stopPropagation();
          onClick();
        }}
      >
        {phone ? <icons.filter size={16} /> : "Filter"}
        {count > 0 && (
          <Badge size="xs" circle variant="filled" pos="absolute" top={-4} right={-4} aria-hidden>
            {count}
          </Badge>
        )}
      </Button>
    </Tooltip>
  );
}
