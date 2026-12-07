import { Group, Text, Tooltip } from "@mantine/core";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";
import type { Side } from "./comparisons";

import classes from "./ComparePage.module.css";

/** A side's name, after a trophy once it won. */
export function SideHeading({ side, winner }: { side: Side; winner: boolean }) {
  return (
    <Group gap="xs" wrap="nowrap" miw={0}>
      {winner && (
        <Tooltip label="Winner">
          <span className={classes.winner} role="img" aria-label="Winner">
            <icons.winner size={iconSizes.sm} fill="currentColor" />
          </span>
        </Tooltip>
      )}
      <Text span size="sm" fw={600} truncate title={side.label}>
        {side.label}
      </Text>
    </Group>
  );
}
