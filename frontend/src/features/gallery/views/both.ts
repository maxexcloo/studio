import type { StoreGalleryCounts } from "../../../api/types.gen";

/** What each view lists of videos and audio together; Review deals videos alone. */
export const withBoth = (
  videos: StoreGalleryCounts,
  audio: StoreGalleryCounts,
): StoreGalleryCounts => ({
  ...(Object.fromEntries(
    Object.entries(videos).map(([view, n]) => [
      view,
      typeof n === "number" ? n + Number(audio[view as keyof StoreGalleryCounts] ?? 0) : n,
    ]),
  ) as StoreGalleryCounts),
  best: videos.best || audio.best,
  review: videos.review,
});
