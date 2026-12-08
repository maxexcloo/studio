import { useMantineTheme } from "@mantine/core";
import { Notifications, notifications, useNotifications } from "@mantine/notifications";
import { useEffect } from "react";

import themeClasses from "../theme/surfaces.module.css";

/** Banners below the header: one at a time, swiped sideways to dismiss. */
export function AppNotifications() {
  const theme = useMantineTheme();
  // New feedback replaces what occupies its position. Fading feedback takes no input or focus.
  const { notifications: shown, queue } = useNotifications();
  useEffect(() => {
    if (!queue.length) return;
    for (const banner of shown) {
      const { id, position = "top-right", priority = 0 } = banner;
      const replaces = queue.some(
        (next) => (next.position ?? "top-right") === position && (next.priority ?? 0) >= priority,
      );
      if (!replaces) continue;
      // Marked first, so it fades out marked: it takes no presses and hides from readers (Mantine
      // sets `inert` itself).
      if (banner["aria-hidden"]) notifications.hide(id!);
      else
        notifications.update({
          ...banner,
          "aria-hidden": true,
          className: themeClasses.closedLayer,
        });
    }
  }, [shown, queue]);
  return (
    <Notifications
      position="top-right"
      limit={1}
      containerWidth={320}
      transitionDuration={theme.other.motionDuration}
    />
  );
}
