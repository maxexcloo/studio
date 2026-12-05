import { ActionIcon, Group, Tooltip } from "@mantine/core";

import { icons } from "../../ui/icons";
import { ratingLabel } from "../gallery/itemActions";
import { type Comparison, useCompareActions } from "./comparisons";

/** Like and Dislike Comparison, on its page and card; again clears it. */
export function ComparisonRating({ comparison }: { comparison: Comparison }) {
  const { edit, rate } = useCompareActions();
  if (comparison.archivedAt !== undefined) return null;
  return (
    <Group role="group" aria-label="Comparison Rating" gap={0} wrap="nowrap">
      {(["like", "dislike"] as const).map((rating) => {
        const Icon = icons[rating];
        const label = `${ratingLabel(rating)} Comparison`;
        const pressed = comparison.rating === rating;
        return (
          <Tooltip key={rating} label={label}>
            <ActionIcon
              variant="subtle"
              color={pressed ? undefined : "gray"}
              aria-label={label}
              aria-pressed={pressed}
              disabled={edit.isPending}
              onClick={() => rate(comparison, rating)}
            >
              <Icon size={16} fill={pressed ? "currentColor" : "none"} />
            </ActionIcon>
          </Tooltip>
        );
      })}
    </Group>
  );
}
