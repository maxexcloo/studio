import { createContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { MediaItem } from "../../types";
import { mediaSource, playbackUrl } from "../gallery/mediaSource";
import { useVideoSound } from "../gallery/useVideoSound";
import { videoLifecycle } from "../gallery/videoPlayback";
import { VideoControls } from "../gallery/VideoPlayButton";
import { VideoProgress } from "../gallery/VideoProgress";

import classes from "./DreamPage.module.css";

export type VideoSlot = "deck";
type Player = Partial<Record<VideoSlot, HTMLElement>> & { video?: HTMLVideoElement };

function videoSlots() {
  const players = new Map<string, Player>();
  let shown = new Set<string>();
  function place(id: string) {
    const player = players.get(id)!;
    const target = shown.has(id) ? player.deck : undefined;
    const video = player.video;
    if (video && target && video.parentElement !== target) {
      // A same-document move keeps the decoded frames and playhead as the card changes.
      if (video.isConnected && target.isConnected && target.moveBefore)
        target.moveBefore(video, null);
      else target.append(video);
    } else if (video && !target) video.remove();
    if (!player.video && !player.deck) players.delete(id);
  }
  return {
    slot(id: string, name: VideoSlot, node: HTMLElement | null) {
      if (!players.has(id)) players.set(id, {});
      players.get(id)![name] = node ?? undefined;
      place(id);
    },
    video(id: string) {
      return players.get(id)?.video;
    },
    player(id: string, video?: HTMLVideoElement) {
      if (!players.has(id)) players.set(id, {});
      players.get(id)!.video = video;
      place(id);
    },
    show(ids: string[]) {
      shown = new Set(ids);
      for (const id of players.keys()) place(id);
    },
  };
}

type Slots = ReturnType<typeof videoSlots>;
export const DreamVideoSlots = createContext<Slots | null>(null);
export const useVideoSlots = () => useState(videoSlots)[0];

export function DreamVideo({
  item,
  metadata = item,
  slots,
  onDisplayed,
}: {
  item: MediaItem;
  metadata?: MediaItem;
  slots: Slots;
  onDisplayed: (item: MediaItem) => void;
}) {
  const source = mediaSource(item);
  const fresh = mediaSource(metadata);
  const poster = fresh.url === source.url ? fresh.thumbnailUrl : source.thumbnailUrl;
  const src = playbackUrl(source.url);
  useLayoutEffect(() => {
    const video = document.createElement("video");
    video.playsInline = true;
    video.muted = true;
    video.preload = "auto";
    video.src = src;
    video.addEventListener("error", () => (video.hidden = true));
    const cleanup = videoLifecycle(video);
    slots.player(item.id, video);
    return () => {
      video.remove();
      slots.player(item.id);
      cleanup();
    };
  }, [item.id, slots, src]);
  useLayoutEffect(() => {
    const video = slots.video(item.id);
    if (!video) return;
    video.setAttribute("aria-label", metadata.prompt || "Dream video");
    if (poster) video.poster = poster;
    else video.removeAttribute("poster");
  }, [item.id, metadata.prompt, poster, slots, src]);
  useEffect(() => {
    const video = slots.video(item.id);
    if (!video) return;
    const loaded = () => {
      if (video.isConnected) onDisplayed(item);
    };
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) loaded();
    video.addEventListener("loadeddata", loaded);
    return () => video.removeEventListener("loadeddata", loaded);
  }, [item, onDisplayed, slots, src]);
  return null;
}

/**
 * Starts the shown videos together once their metadata is ready, without waiting for
 * browsers to preload frames. Each waits for the last to end so they loop together. They pause while the
 * tab is hidden.
 */
export function useDreamPlayback(
  slots: Slots,
  ids: string[],
  itemId?: string,
  audioId?: string,
  bare = false,
) {
  const { muted, setMuted } = useVideoSound(bare);
  const audibleVideo = useRef<HTMLVideoElement | undefined>(undefined);
  const previous = useRef<{ itemId?: string; videos: HTMLVideoElement[] }>(undefined);
  const [progressVideo, setProgressVideo] = useState<HTMLVideoElement>();
  const group = ids.join("\n");
  const playing = Boolean(ids.length);
  useLayoutEffect(() => slots.show(ids), [slots, group]);
  const [fallback, setFallback] = useState<{ itemId?: string }>();
  const autoplayMuted = fallback !== undefined && fallback.itemId === itemId;
  const [retry, setRetry] = useState<{ itemId?: string; play: () => void }>();
  // Pause keeps the clip still until Play, through tab switches and the others ending.
  const [held, setHeld] = useState<{ itemId?: string }>();
  const control = useRef<{ seek: (time: number) => void; pause: () => void; resume: () => void }>(
    undefined,
  );
  // Media alone opens on a tap or key, which lets the sound autoplay withheld start.
  useLayoutEffect(() => {
    setFallback(undefined);
  }, [itemId, bare]);
  useLayoutEffect(() => {
    const videos = ids.flatMap((id) => slots.video(id) ?? []);
    const audible = audioId ? slots.video(audioId) : videos[0];
    for (const video of videos) if (video !== audible) video.muted = true;
    if (audible) audible.muted = muted || autoplayMuted;
    audibleVideo.current = audible;
    setProgressVideo(audible);
  }, [slots, group, audioId, itemId, muted, autoplayMuted]);
  useEffect(() => {
    const videos = ids.flatMap((id) => slots.video(id) ?? []);
    const earlier = previous.current?.itemId === itemId ? (previous.current?.videos ?? []) : [];
    previous.current = { itemId, videos };
    const retained = videos.find((video) => earlier.includes(video));
    for (const video of earlier) if (!videos.includes(video)) video.pause();
    setRetry(undefined);
    if (!playing || !videos.length) return;
    const failed = new Set<HTMLVideoElement>();
    const playable = () =>
      videos.filter((video) => video.isConnected && !video.error && !failed.has(video));
    let started = Boolean(retained);
    let blocked = false;
    let starting = false;
    let attempt = 0;
    let paused = held !== undefined && held.itemId === itemId;
    control.current = {
      seek(time: number) {
        for (const video of playable())
          if (Number.isFinite(video.duration)) video.currentTime = Math.min(time, video.duration);
      },
      pause() {
        paused = true;
        ++attempt;
        starting = false;
        for (const video of videos) video.pause();
        setHeld({ itemId });
      },
      resume() {
        paused = false;
        setHeld(undefined);
        const active = playable();
        const ongoing = active.filter((video) => !video.ended);
        start(ongoing.length ? ongoing : active, !ongoing.length);
      },
    };
    function showPlay() {
      blocked = true;
      starting = false;
      ++attempt;
      for (const video of videos) video.pause();
      setRetry({
        itemId,
        play: () => {
          paused = false;
          setHeld(undefined);
          for (const video of videos) {
            if (!video.isConnected || (!video.error && !failed.has(video))) continue;
            failed.delete(video);
            video.hidden = false;
            video.load();
          }
          const active = playable();
          start(
            active,
            active.every((video) => video.ended),
          );
        },
      });
    }
    function start(active: HTMLVideoElement[], restart: boolean) {
      if (document.hidden || starting || !active.length) return;
      starting = true;
      const current = ++attempt;
      const starts = active.map((video) => {
        if (restart) video.currentTime = 0;
        return video.play();
      });
      void Promise.all(starts).then(
        () => {
          if (current !== attempt) return;
          starting = false;
          started = true;
          blocked = false;
          setRetry(undefined);
        },
        (error) => {
          if (current !== attempt) return;
          starting = false;
          if (document.hidden) return;
          if (error?.name === "NotAllowedError" && active.some((video) => !video.muted)) {
            for (const video of active) video.muted = true;
            setFallback({ itemId });
            start(active, restart);
            return;
          }
          showPlay();
        },
      );
    }
    const advance = () => {
      if (document.hidden || blocked) return;
      const active = playable();
      if (!active.length && (failed.size || videos.some((video) => video.error))) {
        showPlay();
        return;
      }
      if (starting || paused) return;
      if (
        active.length &&
        (started
          ? active.every((video) => video.ended)
          : active.every((video) => video.readyState >= HTMLMediaElement.HAVE_METADATA))
      )
        start(active, started);
    };
    const error = (event: Event) => {
      failed.add(event.currentTarget as HTMLVideoElement);
      advance();
    };
    const pause = (event: Event) => {
      const video = event.currentTarget as HTMLVideoElement;
      if (
        !paused &&
        started &&
        !blocked &&
        !document.hidden &&
        video.isConnected &&
        !video.ended &&
        !video.error
      ) {
        ++attempt;
        starting = false;
        showPlay();
      }
    };
    const visibility = () => {
      if (document.hidden) {
        ++attempt;
        starting = false;
        videos.forEach((video) => video.pause());
        return;
      }
      if (!blocked && !paused && started)
        start(
          playable().filter((video) => !video.ended),
          false,
        );
      advance();
    };
    for (const video of videos) {
      video.addEventListener("loadedmetadata", advance);
      video.addEventListener("ended", advance);
      video.addEventListener("error", error);
      video.addEventListener("pause", pause);
    }
    document.addEventListener("visibilitychange", visibility);
    if (retained) {
      const added = playable().filter((video) => !earlier.includes(video));
      for (const video of added)
        video.currentTime = Math.min(retained.currentTime, video.duration || Infinity);
      if (!paused)
        start(
          playable().filter((video) => video.paused && !video.ended),
          false,
        );
    }
    advance();
    return () => {
      ++attempt;
      control.current = undefined;
      document.removeEventListener("visibilitychange", visibility);
      for (const video of videos) {
        video.removeEventListener("loadedmetadata", advance);
        video.removeEventListener("ended", advance);
        video.removeEventListener("error", error);
        video.removeEventListener("pause", pause);
      }
    };
  }, [slots, group, itemId]);
  const silent = muted || autoplayMuted;
  const toggle = () => {
    const video = audibleVideo.current;
    if (video) video.muted = !silent;
    setFallback(undefined);
    setMuted(!silent);
    if (silent && retry?.itemId === itemId && retry) retry.play();
    else if (silent && video?.paused && !(held && held.itemId === itemId))
      void video.play().catch(() => undefined);
  };
  const refused = playing && retry?.itemId === itemId ? retry?.play : undefined;
  const stopped = Boolean(refused) || (held !== undefined && held.itemId === itemId);
  const playPause = () =>
    refused ? refused() : stopped ? control.current?.resume() : control.current?.pause();
  return {
    play: refused,
    progress: playing && (
      <VideoProgress
        video={progressVideo}
        seek={(time) => control.current?.seek(time)}
        className={classes.videoProgress}
        framed
      />
    ),
    controls: playing && (
      <VideoControls paused={stopped} onPlayPause={playPause} muted={silent} onSound={toggle} />
    ),
  };
}
