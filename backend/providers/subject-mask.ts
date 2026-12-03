import { createHash } from "node:crypto";

import sharp from "sharp";

import { dataDir } from "../persistence/data-dir.ts";
import { createModelFiles, createOnnxRunner } from "./onnx.ts";

const file = "u2netp.onnx";
const checksum = "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8";
const model = createModelFiles({
  dataDir,
  folder: "subject-mask",
  revision: checksum,
  files: { [file]: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx" },
  label: "subject selection model (about 5 MB)",
  async fetch(url) {
    const answer = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!answer.ok) return answer;
    const bytes = await answer.arrayBuffer();
    if (createHash("sha256").update(new Uint8Array(bytes)).digest("hex") !== checksum)
      throw new Error("The subject selection model did not match its checksum.");
    return new Response(bytes);
  },
});
const runner = createOnnxRunner("subject selection");
const side = 320;
const area = side * side;
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];

export async function subjectMask(bytes: Uint8Array, stop?: AbortSignal) {
  await model.ensureDownloaded();
  stop?.throwIfAborted();
  const rgb = await sharp(bytes, { limitInputPixels: 80_000_000 })
    .rotate()
    .resize(side, side, { fit: "fill", kernel: "lanczos3" })
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer();
  let brightest = 1;
  for (const value of rgb) brightest = Math.max(brightest, value);
  const pixels = new Float32Array(area * 3);
  for (let channel = 0; channel < 3; channel++)
    for (let i = 0; i < area; i++)
      pixels[channel * area + i] =
        (rgb[i * 3 + channel] / brightest - mean[channel]) / deviation[channel];
  stop?.throwIfAborted();
  const { "1959": result } = await runner.run({
    model: model.file(file),
    input: "input.1",
    type: "float32",
    data: pixels,
    dims: [1, 3, side, side],
    outputs: ["1959"],
  });
  let low = Infinity;
  let high = -Infinity;
  for (const score of result) {
    low = Math.min(low, score);
    high = Math.max(high, score);
  }
  if (!(high > low)) throw new Error("Studio could not find a subject in this reference.");
  const mask = Buffer.alloc(area);
  for (let i = 0; i < area; i++) mask[i] = Math.round((255 * (result[i] - low)) / (high - low));
  return sharp(mask, { raw: { width: side, height: side, channels: 1 } })
    .toColourspace("b-w")
    .png()
    .toBuffer();
}
