import { mediaUrls } from "../persistence/media-paths.ts";

interface UploadRecord {
  createdAt: string;
  durationMs?: number;
  filename: string;
  hash: string;
  height?: number;
  id: string;
  mime: string;
  model?: string;
  name: string;
  negative?: string;
  ownerId?: string;
  prompt?: string;
  resultSet?: Record<string, unknown> & { id?: string; index: number };
  settings?: Record<string, unknown>;
  size: number;
  source?: Record<string, unknown>;
  subfolder: string;
  width?: number;
}

/**
 * An uploaded image or video is a gallery item marked `uploaded`, owned by the uploader and kept in
 * their media folder. Uploads stay out of the gallery until its Uploads filter is on (gallery/store.ts
 * pageGallery), and Dream never takes them (domain/dream.ts). The item's id is the upload's own,
 * so a reference saved with that id keeps resolving. A new upload (references.ts) builds the
 * record here.
 */
export function uploadedGalleryItem(upload: UploadRecord) {
  return {
    id: upload.id,
    ...mediaUrls(upload.filename, upload.subfolder),
    ...(upload.ownerId ? { ownerId: upload.ownerId } : {}),
    type: String(upload.mime).startsWith("video/") ? "video" : "image",
    status: "done" as const,
    uploaded: true as const,
    // An imported picture's own prompt and model (gallery/import.ts).
    prompt: upload.prompt || "",
    ...(upload.negative ? { negative: upload.negative } : {}),
    ...(upload.model ? { model: upload.model } : {}),
    ...(upload.settings ? { settings: upload.settings } : {}),
    ...(upload.resultSet ? { resultSet: upload.resultSet, index: upload.resultSet.index } : {}),
    filename: upload.name,
    outputName: upload.filename,
    mime: upload.mime,
    width: upload.width,
    height: upload.height,
    ...(upload.durationMs ? { durationMs: upload.durationMs } : {}),
    size: upload.size,
    hash: upload.hash,
    // Where an imported upload came from: its post's link and title (gallery/reddit.ts, gallery/import.ts).
    ...(upload.source ? { source: upload.source } : {}),
    createdAt: upload.createdAt,
  };
}
