/**
 * The gallery's order, as SQLite reads it from the indexed columns (persistence/gallery-rows.ts):
 * newest first with unreadable times last, then by job, output index and id. Keys compare as
 * SQLite does, so a page's cursor and JS sorting agree with the query.
 */

import { galleryOrigin } from "../../shared/gallery-origin.ts";

const varietyAgeMs = 90 * 24 * 60 * 60 * 1000;

/** Take one member per set or batch at a time, then alternate origin, model and age. */
export function galleryVariety(seedKey) {
  const depths = new Map();
  const lanes = new Map();
  return (item, row) => {
    const batch = item.dream?.pair?.id || item.resultSet?.id || row.job_id || row.key;
    const depth = depths.get(batch) ?? 0;
    depths.set(batch, depth + 1);

    const model = item.settings?.profileId || item.model || "";
    const age = Math.floor(row.created_ms / varietyAgeMs);
    const lane = JSON.stringify([galleryOrigin(item), model, age]);
    let queue = lanes.get(lane);
    if (!queue) {
      queue = { order: seedKey(lane), positions: new Map() };
      lanes.set(lane, queue);
    }
    const position = queue.positions.get(depth) ?? 0;
    queue.positions.set(depth, position + 1);
    return [depth, position, queue.order];
  };
}

/** Date.parse's time of the gallery position, null when unreadable. */
function galleryTime(item) {
  const time = Date.parse(item?.galleryAt || item?.createdAt || "");
  return Number.isFinite(time) ? time : null;
}

const text = (value) => (value === undefined || value === null ? null : String(value));

function galleryOrderKey(item) {
  return {
    time: galleryTime(item),
    jobId: text(item.jobId),
    index: Number(item.index) || 0,
    id: text(item.id),
  };
}

// Descending, with null last; ties compare as 0.
const descending = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? 1 : -1);

export function compareGalleryKeys(a, b, sort = "newest") {
  const time =
    sort === "oldest" && a.time !== null && b.time !== null
      ? a.time - b.time
      : descending(a.time, b.time);
  return (
    (sort === "random" ? descending(b.random, a.random) : 0) ||
    (sort === "variety" && a.variety && b.variety
      ? a.variety[0] - b.variety[0] ||
        a.variety[1] - b.variety[1] ||
        descending(b.variety[2], a.variety[2])
      : 0) ||
    (sort === "liked" || sort === "disliked" ? Number(b[sort]) - Number(a[sort]) : 0) ||
    time ||
    descending(a.jobId, b.jobId) ||
    a.index - b.index ||
    descending(a.id, b.id)
  );
}

export function compareGalleryItems(a, b) {
  return compareGalleryKeys(galleryOrderKey(a), galleryOrderKey(b));
}
