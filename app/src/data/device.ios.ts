// The iPhone app's notifications: a tapped notification opens its link in the app.
import { setStringAsync } from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import { router } from "expo-router";
import { Share } from "react-native";
import { mediaSource, useNotifications } from "studio-web";

/** Native bundles have no route chunks to reload. */
export const reloadForChunk = (_error: Error) => false;

export function useDevice() {
  useNotifications((url) => router.push(url as never));
}

/** How push registrations name this device. */
export const deviceLabel = "iPhone";

/** Fetches a Studio file with the session, then offers the share sheet's Save to Photos and Files. */
export async function saveMedia(path: string, name: string) {
  const { headers, uri } = mediaSource(path);
  const file = await File.downloadFileAsync(uri, new File(Paths.cache, name), {
    headers,
    idempotent: true,
  });
  await Share.share({ url: file.uri });
}

/** Copies text to the system pasteboard. */
export const copyText = (text: string) => setStringAsync(text).then(() => undefined);
