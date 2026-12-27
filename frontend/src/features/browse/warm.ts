const MAX_WARMED = 500;
const warmed = new Set<string>();

/**
 * Loads pictures ahead of what shows them, each once, so scrolling or dealing lands on them.
 * `background` lets what is on screen load first; `onShape` hears each one's width over height.
 */
export function warmImages(
  urls: (string | undefined)[],
  background = false,
  onShape?: (ratio: number) => void,
) {
  for (const url of urls) {
    if (!url || warmed.has(url)) continue;
    if (warmed.size >= MAX_WARMED) warmed.delete(warmed.values().next().value!);
    warmed.add(url);
    const img = new Image();
    if (background) {
      img.fetchPriority = "low";
      img.decoding = "async";
    }
    if (onShape)
      img.onload = () => {
        if (img.naturalHeight) onShape(img.naturalWidth / img.naturalHeight);
      };
    img.src = url;
  }
}
