import { watchSeen } from "./seen";

/** Videos stopped by hand, which nothing starts again by itself. */
const stopped = new WeakSet<HTMLVideoElement>();

/**
 * Plays a video. Autoplay may be refused; falling back to muted keeps it moving. A pause also rejects
 * a play still starting, which stays paused. A video that failed to load is loaded again, so Play retries it.
 */
export const play = (v: HTMLVideoElement) => {
  stopped.delete(v);
  if (v.error) v.load();
  void v.play().catch((error: unknown) => {
    if (!(error instanceof DOMException) || error.name !== "NotAllowedError") return;
    if (stopped.has(v)) return;
    v.muted = true;
    return v.play().catch(() => {});
  });
};

/** Pauses a video as its viewer asked, so `playOn` leaves it paused. */
export const stop = (v: HTMLVideoElement) => {
  stopped.add(v);
  v.pause();
};

/** Plays a video whose start was lost, as WebKit's can be while it loads, unless it was stopped since. */
export const playOn = (v: HTMLVideoElement) => {
  if (v.paused && !stopped.has(v)) play(v);
};

/** Stops a video (or one inside a container) from loading and frees its decoder buffer when dropped or closed. */
export function releaseVideo(el: Element | undefined) {
  const v = el instanceof HTMLVideoElement ? el : el?.querySelector("video");
  if (!v) return;
  v.pause();
  v.removeAttribute("src");
  v.load();
}

/**
 * Keeps a video from playing unseen (`lib/playback/seen.ts`): it pauses as it leaves sight, however it was
 * started, and plays on when it is back. Returns what stops this.
 */
export function playWhileSeen(v: HTMLVideoElement) {
  let seen = true;
  // Paused here, so it plays on once seen again.
  let held = false;
  const hold = () => {
    if (seen || v.paused) return;
    held = true;
    v.pause();
  };
  v.addEventListener("play", hold);
  const unwatch = watchSeen(v, (now) => {
    seen = now;
    if (!now) return hold();
    if (held) play(v);
    held = false;
  });
  return () => {
    v.removeEventListener("play", hold);
    unwatch();
  };
}
