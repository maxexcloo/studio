import type { BinaryLike } from "node:crypto";

import { digest } from "../values.js";

/** The image types Studio takes as references and reuses as results. */
export const imageMimes = ["image/png", "image/jpeg", "image/webp"];

/** A stored upload's or reference's file extension. */
export function mimeExtension(mime = "") {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "video/mp4") return "mp4";
  if (mime === "video/webm") return "webm";
  return "png";
}

/**
 * The name an image gets in ComfyUI's input folder when a run uses it as a
 * reference (references.js). It is named by its content, so the same
 * picture is uploaded once.
 */
export function referenceInputName(buffer: BinaryLike, mime = "") {
  const hash = digest(buffer).slice(0, 32);
  return `studio-reference-${hash}.${mimeExtension(mime)}`;
}
