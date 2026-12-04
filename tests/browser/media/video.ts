import { readFileSync } from "node:fs";

export function readVideoClip(browserName: string | undefined) {
  const format = browserName === "webkit" ? "mp4" : "webm";
  const mimeType = `video/${format}`;
  const buffer = readFileSync(new URL(`./dream-preview.${format}`, import.meta.url));
  return {
    format,
    mimeType,
    buffer,
    dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
  };
}
