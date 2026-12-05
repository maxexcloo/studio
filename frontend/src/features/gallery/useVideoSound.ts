import type { SyntheticEvent } from "react";

import { useRemembered } from "../auth/useRemembered";

/** Whether the person muted a player during this visit. */
let mutedThisVisit = false;

/**
 * User-opened players share the account's explicit mute choice, with sound on by default. Media
 * alone plays with sound unless the person muted during this visit.
 */
export function useVideoSound(alone = false) {
  const [remembered, remember] = useRemembered("video-muted", false);
  const muted = remembered && (!alone || mutedThisVisit);
  const setMuted = (value: boolean) => {
    mutedThisVisit = value;
    remember(value);
  };
  return {
    muted,
    setMuted,
    onVolumeChange: (event: SyntheticEvent<HTMLVideoElement>) => {
      if (event.currentTarget.muted !== muted) setMuted(event.currentTarget.muted);
    },
  };
}
