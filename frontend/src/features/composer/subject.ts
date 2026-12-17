import { api } from "../../api/client";

/** The picture's subject from Radiance's mask model, as the editor paints a mask: white, opaque over the subject. */
export async function subjectMask(id: number, width: number, height: number, signal: AbortSignal) {
  const grey = await createImageBitmap(
    await api.request("POST /api/media/{id}/mask", { params: { id: String(id) }, signal }),
  );
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(grey, 0, 0, width, height);
  grey.close();
  const d = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i + 3] = d.data[i];
    d.data[i] = d.data[i + 1] = d.data[i + 2] = 255;
  }
  return d;
}
