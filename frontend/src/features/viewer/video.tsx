export { saveSound, sound } from "../../lib/sound";

export const togglePlay = (v?: HTMLVideoElement) =>
  v && (v.paused ? void v.play().catch(() => {}) : v.pause());
