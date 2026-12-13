import { persisted } from "../../lib/persisted";

/** The sound choice, remembered across items and visits. */
export const [sound, saveSound] = persisted("viewer-sound", { muted: true });

export const togglePlay = (v?: HTMLVideoElement) =>
  v && (v.paused ? void v.play().catch(() => {}) : v.pause());
