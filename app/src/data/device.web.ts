// The web app's service worker: offline shell, Web Push, and a newer build taking over at the next
// in-app navigation.
import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";
import { registerServiceWorker, reloadForUpdate } from "studio-web/pwa";

export { reloadForChunk } from "studio-web/pwa";

export function useDevice() {
  useEffect(() => void registerServiceWorker(), []);
  const path = usePathname();
  const opened = useRef(path);
  useEffect(() => {
    if (path !== opened.current) reloadForUpdate();
  }, [path]);
}

/** How push registrations name this device. */
export const deviceLabel = "Browser";
