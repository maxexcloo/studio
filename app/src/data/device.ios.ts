// The iPhone app's notifications: a tapped notification opens its link in the app.
import { router } from "expo-router";
import { useNotifications } from "studio-web";

/** Native bundles have no route chunks to reload. */
export const reloadForChunk = (_error: Error) => false;

export function useDevice() {
  useNotifications((url) => router.push(url as never));
}

/** How push registrations name this device. */
export const deviceLabel = "iPhone";
