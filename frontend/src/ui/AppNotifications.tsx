import { useMantineTheme } from "@mantine/core";
import { Notifications, notifications, useNotifications } from "@mantine/notifications";
import { useEffect, useRef } from "react";

import { usePhone } from "./usePhone";

/** Banners below the header: one at a time, dismissed by an upward swipe on phones. */
export function AppNotifications() {
  const phone = usePhone();
  const theme = useMantineTheme();
  const swipe = useRef<{ close: HTMLButtonElement; id: number; x: number; y: number } | null>(null);
  // New feedback replaces what occupies its position. Fading feedback takes no input or focus.
  const { notifications: shown, queue } = useNotifications();
  useEffect(() => {
    if (!queue.length) return;
    for (const { id, position = "top-right", priority = 0 } of shown) {
      const replaces = queue.some(
        (next) => (next.position ?? "top-right") === position && (next.priority ?? 0) >= priority,
      );
      if (!replaces) continue;
      const banner = document.getElementById(id!);
      banner?.setAttribute("inert", "");
      banner?.setAttribute("aria-hidden", "true");
      notifications.hide(id!);
    }
  }, [shown, queue]);
  return (
    <Notifications
      position="top-right"
      limit={1}
      containerWidth={320}
      transitionDuration={theme.other.motionDuration}
      allowDragDismiss={!phone}
      onTouchStart={(event) => {
        swipe.current = null;
        const target = event.target as Element;
        if (!phone || event.touches.length !== 1 || target.closest("button, a, input, textarea"))
          return;
        // Use Mantine's own dismiss control, preserving allowClose and the notification lifecycle.
        const close = target
          .closest(".mantine-Notification-root")
          ?.querySelector<HTMLButtonElement>(".mantine-Notification-closeButton");
        const touch = event.touches[0];
        if (close)
          swipe.current = { close, id: touch.identifier, x: touch.clientX, y: touch.clientY };
      }}
      onTouchCancel={() => (swipe.current = null)}
      onTouchEnd={(event) => {
        const start = swipe.current;
        swipe.current = null;
        if (!start || event.touches.length) return;
        const touch = Array.from(event.changedTouches).find(
          (touch) => touch.identifier === start.id,
        );
        if (!touch) return;
        const up = start.y - touch.clientY;
        if (up > 40 && up > Math.abs(touch.clientX - start.x) && start.close.isConnected)
          start.close.click();
      }}
    />
  );
}
