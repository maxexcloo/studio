import sharp from "sharp";

/** Shrink to a pixel budget, preserving framing and never enlarging either side. */
export function inputImageSize(
  width: number | undefined,
  height: number | undefined,
  pixels: number,
  step = 1,
) {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    ![width, height, pixels].every((value) => Number.isFinite(value) && value > 0)
  )
    throw new Error("The input image size could not be read.");
  if (width * height <= pixels) return { width, height };
  const scale = Math.sqrt(pixels / (width * height));
  const snap = (side: number) => Math.max(1, Math.floor((side * scale) / step) * step);
  return { width: snap(width), height: snap(height) };
}

/** Only the generation copy is changed; PNG preserves alpha used as a LoadImage mask. */
export async function prepareInputImage<T extends { buffer: Buffer; name?: string }>(
  bytes: T,
  { pixels, step = 1 }: { pixels?: number; step?: number } = {},
) {
  if (!pixels) return bytes;
  const metadata = await sharp(bytes.buffer, { limitInputPixels: 80_000_000 }).metadata();
  if ((metadata.pages ?? 1) > 1)
    throw new Error("Use a still image as a start or reference image.");
  const orientation = metadata.orientation ?? 1;
  const oriented =
    metadata.autoOrient ||
    (orientation >= 5 && orientation <= 8
      ? { width: metadata.height, height: metadata.width }
      : metadata);
  const size = inputImageSize(oriented.width, oriented.height, pixels, step);
  if (size.width === oriented.width && size.height === oriented.height)
    return { ...bytes, ...size };
  const { data, info } = await sharp(bytes.buffer, { limitInputPixels: 80_000_000 })
    .rotate()
    .resize(size.width, size.height, { fit: "fill", kernel: "lanczos3", withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  return {
    ...bytes,
    buffer: data,
    mime: "image/png",
    name: String(bytes.name || "input").replace(/\.[^.]+$/, "") + ".png",
    width: info.width,
    height: info.height,
    resized: true,
  };
}
