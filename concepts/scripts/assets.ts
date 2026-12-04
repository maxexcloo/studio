// Generates PWA icons and synthetic sample media into public/generated. Skips files that exist.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";

import sharp from "sharp";

import { catalogue, type MediaItem } from "../src/media/catalogue.ts";

const root = new URL("../public/", import.meta.url);
const icons = new URL("generated/icons/", root);
const media = new URL("generated/media/", root);
mkdirSync(icons, { recursive: true });
mkdirSync(media, { recursive: true });

const THUMB_EDGE = 480;
const mark = readFileSync(new URL("icon.svg", root));

async function iconFiles() {
  for (const [name, size] of [
    ["apple-touch-icon", 180],
    ["icon-192", 192],
    ["icon-512", 512],
  ] as const) {
    const out = new URL(`${name}.png`, icons);
    if (!existsSync(out)) await sharp(mark).resize(size, size).png().toFile(out.pathname);
  }
  const maskable = new URL("icon-maskable-512.png", icons);
  if (!existsSync(maskable)) {
    // The mark sits in the 80 % safe zone on a full-bleed background.
    const inner = await sharp(mark).resize(410, 410).png().toBuffer();
    await sharp({ create: { background: "#07060d", channels: 4, height: 512, width: 512 } })
      .composite([{ input: inner, left: 51, top: 51 }])
      .png()
      .toFile(maskable.pathname);
  }
}

function painting(item: MediaItem) {
  const { height: h, hues, width: w } = item;
  const [a, b, c] = hues.map(
    (hue, index) => `hsl(${Math.round(hue)} ${70 - index * 10}% ${48 + index * 6}%)`,
  );
  const r = Math.min(w, h);
  const rings = Array.from({ length: 6 }, (_, index) => {
    const radius = r * (0.12 + index * 0.09);
    return `<circle cx="${w * 0.62}" cy="${h * 0.42}" r="${radius}" fill="none" stroke="${c}" stroke-opacity="${0.5 - index * 0.07}" stroke-width="${r * 0.012}"/>`;
  }).join("");
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="#05040a"/></linearGradient>
      <radialGradient id="sun" cx="0.62" cy="0.42" r="0.35"><stop offset="0" stop-color="${b}"/><stop offset="1" stop-color="${b}" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#sky)"/>
    <rect width="${w}" height="${h}" fill="url(#sun)"/>
    ${rings}
    <path d="M0 ${h * 0.78} C ${w * 0.3} ${h * 0.62}, ${w * 0.6} ${h * 0.92}, ${w} ${h * 0.7} L ${w} ${h} L 0 ${h} Z" fill="${c}" fill-opacity="0.55"/>
    <path d="M0 ${h * 0.88} C ${w * 0.35} ${h * 0.76}, ${w * 0.7} ${h}, ${w} ${h * 0.84} L ${w} ${h} L 0 ${h} Z" fill="#05040a" fill-opacity="0.7"/>
  </svg>`);
}

async function imageFiles(item: MediaItem) {
  const full = new URL(`${item.id}.webp`, media);
  const thumb = new URL(`${item.id}-thumb.webp`, media);
  if (!existsSync(full)) await sharp(painting(item)).webp({ quality: 82 }).toFile(full.pathname);
  if (!existsSync(thumb))
    await sharp(full.pathname)
      .resize(THUMB_EDGE, THUMB_EDGE, { fit: "inside" })
      .webp({ quality: 70 })
      .toFile(thumb.pathname);
}

async function videoFiles(item: MediaItem) {
  const video = new URL(`${item.id}.mp4`, media);
  const thumb = new URL(`${item.id}-thumb.webp`, media);
  if (!existsSync(video)) {
    const filter = `scale=${item.width}:${item.height},format=yuv420p`;
    const input = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      item.source ?? "",
    ];
    const output = [
      "-t",
      "4",
      "-vf",
      filter,
      "-c:v",
      "libx264",
      "-crf",
      "28",
      "-preset",
      "veryfast",
    ];
    execFileSync("ffmpeg", [...input, ...output, "-movflags", "+faststart", "-an", video.pathname]);
  }
  if (!existsSync(thumb)) {
    const frame = execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-i",
      video.pathname,
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-c:v",
      "png",
      "-",
    ]);
    await sharp(frame)
      .resize(THUMB_EDGE, THUMB_EDGE, { fit: "inside" })
      .webp({ quality: 70 })
      .toFile(thumb.pathname);
  }
}

await iconFiles();
await Promise.all(
  catalogue.map((item) => (item.kind === "image" ? imageFiles(item) : videoFiles(item))),
);
