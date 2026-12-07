import { useEffect, useRef } from "react";

/**
 * The URLs to keep after `wanted` changes: the wanted ones first, in order, then the most recently
 * wanted of the rest, `cap` in all.
 */
export function retained(held: string[], wanted: string[], cap: number) {
  const keep = [...new Set(wanted)].slice(0, cap);
  for (const url of held) {
    if (keep.length >= cap) break;
    if (!keep.includes(url)) keep.push(url);
  }
  return keep;
}

/** The URLs a hook's key joins, so its effect runs only when they change. */
const wanted = (key: string) => (key ? key.split("\n") : []);

/**
 * Downloads and decodes images before they show, in order, keeping up to `cap` of them decoded.
 * One that drops out stops loading.
 */
export function usePrefetchImages(urls: string[], cap: number) {
  const held = useRef(new Map<string, HTMLImageElement>());
  const key = urls.join("\n");
  useEffect(() => {
    const keep = new Map<string, HTMLImageElement>();
    for (const url of retained([...held.current.keys()], wanted(key), cap)) {
      let image = held.current.get(url);
      if (!image) {
        image = new window.Image();
        image.decoding = "async";
        image.fetchPriority = "low";
        image.src = url;
        void image.decode().catch(() => {});
      }
      keep.set(url, image);
    }
    for (const [url, image] of held.current) if (!keep.has(url)) image.src = "";
    held.current = keep;
  }, [key, cap]);
}

type Connection = { effectiveType?: string; saveData?: boolean };

/** Whether the connection asks to save data or is too slow to download videos ahead. */
export function savingData(connection?: Connection) {
  return !!connection?.saveData || /2g/.test(connection?.effectiveType || "");
}

const release = (video: HTMLVideoElement) => {
  video.removeAttribute("src");
  video.load();
};

/**
 * Warms the metadata of upcoming videos, holding up to `cap` of them. The visible player can
 * buffer its clip without competing with full downloads of videos the user may skip.
 */
export function usePrefetchVideos(urls: string[], cap: number) {
  const held = useRef(new Map<string, HTMLVideoElement>());
  const key = urls.join("\n");
  useEffect(() => {
    const connection = (navigator as Navigator & { connection?: Connection }).connection;
    const keep = new Map<string, HTMLVideoElement>();
    const kept = savingData(connection) ? [] : retained([...held.current.keys()], wanted(key), cap);
    for (const url of kept) {
      let video = held.current.get(url);
      if (!video) {
        video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.src = url;
      }
      keep.set(url, video);
    }
    for (const [url, video] of held.current) if (!keep.has(url)) release(video);
    held.current = keep;
  }, [key, cap]);
  useEffect(() => () => held.current.forEach(release), []);
}
