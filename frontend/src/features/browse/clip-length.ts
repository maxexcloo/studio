import { createSignal } from "solid-js";

/** How long each video ran once it loaded, in seconds by its key, for those whose source gives none. */
const [lengths, setLengths] = createSignal<Record<string, number>>({});

export const lengthOf = (key: string) => lengths()[key];
export function noteLength(key: string, video: HTMLVideoElement) {
  const seconds = video.duration;
  if (seconds > 0 && Number.isFinite(seconds) && lengths()[key] !== seconds)
    setLengths((all) => ({ ...all, [key]: seconds }));
}
