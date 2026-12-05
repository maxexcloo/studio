// The web app's service worker: offline shell, Web Push and taking over newer builds.
import { useEffect } from "react";
import { registerServiceWorker } from "studio-web/pwa";

export { reloadForChunk } from "studio-web/pwa";

export function useDevice() {
  useEffect(() => void registerServiceWorker(), []);
}
