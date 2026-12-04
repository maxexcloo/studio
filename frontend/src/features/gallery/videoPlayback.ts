import { useLayoutEffect } from "react";

/** Pause hidden videos and release the player when its surface closes. */
export function videoLifecycle(media: HTMLVideoElement) {
  const pause = () => {
    if (document.hidden) media.pause();
  };
  document.addEventListener("visibilitychange", pause);
  return () => {
    document.removeEventListener("visibilitychange", pause);
    media.pause();
    media.removeAttribute("src");
    media.load();
  };
}

export type PlaybackFailure = "autoplay" | "media";

/** Try the chosen sound first, then play silently if the browser needs a gesture for audio. */
export function playVideo(
  media: HTMLVideoElement,
  failed: (reason: PlaybackFailure) => void,
  silent: (value: boolean) => void,
) {
  let closed = false;
  const reason = (error: unknown): PlaybackFailure | undefined => {
    const name = (error as { name?: string })?.name;
    if (media.error) return "media";
    if (name === "NotAllowedError") return "autoplay";
    if (name !== "AbortError") return "media";
  };
  if (media.error) media.load();
  void media.play().catch(async (error: unknown) => {
    if (closed) return;
    const failure = reason(error);
    if (failure !== "autoplay" || media.muted) {
      if (failure) failed(failure);
      return;
    }
    if (document.hidden) return;
    silent(true);
    media.muted = true;
    try {
      await media.play();
    } catch (error) {
      if (closed) return;
      silent(false);
      media.muted = false;
      const failure = reason(error);
      if (failure) failed(failure);
    }
  });
  return () => {
    closed = true;
  };
}

/**
 * Keeps `target` on the picture `video` shows (object-fit: contain), through --frame-left,
 * --frame-right and --frame-bottom from the edges of the target's offset parent.
 */
export function useVideoFrame(video: HTMLVideoElement | undefined, target: HTMLElement | null) {
  useLayoutEffect(() => {
    const parent = target?.offsetParent;
    if (!video || !target || !(parent instanceof HTMLElement)) return;
    const place = () => {
      if (!parent.contains(video)) return;
      let left = 0;
      let top = 0;
      for (let node: HTMLElement | null = video; node && node !== parent;) {
        left += node.offsetLeft;
        top += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      const { offsetWidth: width, offsetHeight: height, videoWidth, videoHeight } = video;
      const scale =
        videoWidth && videoHeight ? Math.min(width / videoWidth, height / videoHeight) : 0;
      // Offset sizes are rounded to CSS pixels, so a subpixel difference isn't a letterbox.
      const shownWidth = scale && width - videoWidth * scale > 1 ? videoWidth * scale : width;
      const shownHeight = scale && height - videoHeight * scale > 1 ? videoHeight * scale : height;
      const [x, y] = getComputedStyle(video)
        .objectPosition.split(" ")
        .map((value) => (value.endsWith("%") ? parseFloat(value) / 100 : 0.5));
      left += (width - shownWidth) * x;
      top += (height - shownHeight) * y;
      target.style.setProperty("--frame-left", `${left}px`);
      target.style.setProperty("--frame-right", `${parent.clientWidth - left - shownWidth}px`);
      target.style.setProperty("--frame-bottom", `${parent.clientHeight - top - shownHeight}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(video);
    observer.observe(parent);
    video.addEventListener("resize", place);
    place();
    return () => {
      observer.disconnect();
      video.removeEventListener("resize", place);
    };
  }, [video, target]);
}
