// Whether videos play muted, remembered on this browser across videos and visits.
const KEY = "studio-video-muted";

export const videoMuted = () => localStorage.getItem(KEY) === "true";
export const rememberVideoMuted = (muted: boolean) => localStorage.setItem(KEY, String(muted));
