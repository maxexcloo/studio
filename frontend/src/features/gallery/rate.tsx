// Like and Dislike over Studio's media. They teach taste; a dislike hides the item from the
// gallery with a brief Undo, and the Disliked filter shows it again.
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useMutation } from "@tanstack/react-query";
import { useVerdict } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { layerAbove } from "../../ui/popupClicks";
import { bulkMedia } from "./bulk";

export type Rating = "dislike" | "like";

/** A brief Undo beside the gallery once something is disliked. */
export const showDisliked = (count: number, undo: () => void, owner?: HTMLElement | null) =>
  showUndo(count === 1 ? "Disliked" : `${count} disliked`, undo, owner);

/** A brief banner saying what just happened, with Undo. */
export function showUndo(
  message: string,
  undo: () => void,
  owner = document.activeElement?.closest<HTMLElement>('[role="dialog"]'),
) {
  const notification = notifications.show({
    autoClose: 8000,
    position: "top-right",
    priority: 1,
    role: "status",
    withCloseButton: false,
    message: (
      <Group gap="xs" wrap="nowrap">
        <Text size="sm">{message}</Text>
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={(event) => {
            notifications.hide(notification);
            undo();
            // Focus leaves the closing banner: back to its dialog, else to the page.
            if (owner?.isConnected && !layerAbove(owner)) owner.focus({ preventScroll: true });
            else event.currentTarget.blur();
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}

/** Rates one item; rating it as it already is clears the rating. */
export function useRate() {
  const verdict = useVerdict();
  return (item: StoreMedia, rating: Rating) => {
    if (verdict.isPending && verdict.variables?.id === item.id) return;
    const next = item.verdict === rating ? "neutral" : rating;
    verdict.mutate(
      { id: item.id, verdict: next },
      {
        // Undo asks Studio to put back the verdict this replaced.
        onSuccess: () =>
          next === "dislike" &&
          showDisliked(1, () => verdict.mutate({ id: item.id, verdict: null })),
      },
    );
  };
}

/** Rates many items at once; resolves with the IDs Studio could not change. */
export function useRateMany() {
  return useMutation({
    mutationFn: ({ ids, rating }: { ids: number[]; rating: Rating | "neutral" }) =>
      bulkMedia(rating, ids),
  });
}
