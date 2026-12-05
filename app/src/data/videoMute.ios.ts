// Whether videos play muted, remembered on this iPhone across videos and launches.
import { getItem, setItem } from "expo-secure-store";

const KEY = "studio-video-muted";

export const videoMuted = () => getItem(KEY) === "true";
export const rememberVideoMuted = (muted: boolean) => setItem(KEY, String(muted));
