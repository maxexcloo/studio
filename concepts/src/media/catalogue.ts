// Synthetic sample media, deterministic so the asset script and the app agree. No real data.

export type MediaItem = {
  height: number;
  /** Hues the generator paints with. */
  hues: [number, number, number];
  id: string;
  kind: "image" | "video";
  /** Generator for videos: an ffmpeg lavfi source. */
  source?: string;
  src: string;
  thumb: string;
  /** Placeholder colour painted before the thumbnail decodes. */
  tint: string;
  title: string;
  width: number;
};

const RATIOS: [number, number][] = [
  [1, 1],
  [2, 3],
  [3, 2],
  [3, 4],
  [4, 5],
  [9, 16],
  [16, 9],
  [21, 9],
];
const ADJECTIVES = [
  "Amber",
  "Cobalt",
  "Drifting",
  "Electric",
  "Gilded",
  "Hollow",
  "Lunar",
  "Molten",
  "Quiet",
  "Velvet",
];
const NOUNS = [
  "Bloom",
  "Canyon",
  "Choir",
  "Dune",
  "Garden",
  "Harbour",
  "Orbit",
  "Signal",
  "Tide",
  "Veil",
];
const LONG_EDGE = 1600;
const IMAGE_COUNT = 60;

const VIDEOS = [
  { height: 1280, source: "mandelbrot=s=720x1280:rate=30", title: "Fractal Descent", width: 720 },
  {
    height: 720,
    source:
      "life=s=320x180:mold=10:r=30:ratio=0.1:death_color=0x14082a:life_color=0xa395ff,scale=1280:720:flags=neighbor",
    title: "Living Grid",
    width: 1280,
  },
  {
    height: 720,
    source: "gradients=s=720x720:speed=0.03:n=4:seed=7",
    title: "Slow Gradient",
    width: 720,
  },
];

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

function hsl(hue: number, saturation: number, lightness: number) {
  return `hsl(${Math.round(hue)} ${saturation}% ${lightness}%)`;
}

function build(): MediaItem[] {
  const next = random(42);
  const images = Array.from({ length: IMAGE_COUNT }, (_, index): MediaItem => {
    const [rw, rh] = RATIOS[Math.floor(next() * RATIOS.length)] ?? [1, 1];
    const scale = LONG_EDGE / Math.max(rw, rh);
    const hue = next() * 360;
    const id = `image-${String(index + 1).padStart(2, "0")}`;
    return {
      height: Math.round(rh * scale),
      hues: [hue, (hue + 40 + next() * 80) % 360, (hue + 180 + next() * 60) % 360],
      id,
      kind: "image",
      src: `/generated/media/${id}.webp`,
      thumb: `/generated/media/${id}-thumb.webp`,
      tint: hsl(hue, 35, 22),
      title: `${ADJECTIVES[Math.floor(next() * ADJECTIVES.length)]} ${NOUNS[Math.floor(next() * NOUNS.length)]}`,
      width: Math.round(rw * scale),
    };
  });
  const videos = VIDEOS.map((video, index): MediaItem => {
    const id = `video-${index + 1}`;
    const hue = 200 + index * 60;
    return {
      ...video,
      hues: [hue, hue + 30, hue + 60],
      id,
      kind: "video",
      src: `/generated/media/${id}.mp4`,
      thumb: `/generated/media/${id}-thumb.webp`,
      tint: hsl(hue, 30, 18),
    };
  });
  // Interleave videos through the feed.
  const items = [...images];
  videos.forEach((video, index) => items.splice(4 + index * 9, 0, video));
  return items;
}

export const catalogue = build();
