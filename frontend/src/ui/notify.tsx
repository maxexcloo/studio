import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";

import { layerAbove } from "./popupClicks";

/** The one failure notice: a compact, timed banner below the header. */
export function failure(error: unknown) {
  notifications.show({
    color: "red",
    message: error instanceof Error ? error.message : String(error),
    position: "top-right",
    role: "alert",
    autoClose: 8000,
  });
}

/** A brief banner saying what just happened ("Disliked"), with Undo. */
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
