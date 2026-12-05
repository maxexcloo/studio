import { createContext, useEffect, useLayoutEffect, useState } from "react";

import { videoLifecycle } from "../gallery/videoPlayback";
import type { Picture } from "../gallery/ViewerPicture";

type Player = { target?: HTMLElement; video?: HTMLVideoElement };

function videoSlots() {
  const players = new Map<string, Player>();
  let shown = new Set<string>();
  function place(id: string) {
    const player = players.get(id)!;
    const target = shown.has(id) ? player.target : undefined;
    const video = player.video;
    if (video && target && video.parentElement !== target) {
      // A same-document move keeps the decoded frames and playhead as the card changes.
      if (video.isConnected && target.isConnected && target.moveBefore)
        target.moveBefore(video, null);
      else target.append(video);
    } else if (video && !target) video.remove();
    if (!player.video && !player.target) players.delete(id);
  }
  return {
    target(id: string, node: HTMLElement | null) {
      if (!players.has(id)) players.set(id, {});
      players.get(id)!.target = node ?? undefined;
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

export type Slots = ReturnType<typeof videoSlots>;
export const DreamVideoSlots = createContext<Slots | null>(null);
export const useVideoSlots = () => useState(videoSlots)[0];

/** A card's video element, which the slots move between the cards showing it. */
export function DreamVideo({
  item,
  slots,
  onDisplayed,
}: {
  item: Picture;
  slots: Slots;
  onDisplayed: () => void;
}) {
  const poster = item.thumbnailUrl;
  const src = item.url ?? "";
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
    video.setAttribute("aria-label", item.prompt || "Dream video");
    if (poster) video.poster = poster;
    else video.removeAttribute("poster");
  }, [item.id, item.prompt, poster, slots, src]);
  useEffect(() => {
    const video = slots.video(item.id);
    if (!video) return;
    const loaded = () => {
      if (video.isConnected) onDisplayed();
    };
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) loaded();
    video.addEventListener("loadeddata", loaded);
    return () => video.removeEventListener("loadeddata", loaded);
  }, [item, onDisplayed, slots, src]);
  return null;
}
