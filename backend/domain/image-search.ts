import type { DatabaseSync } from "node:sqlite";

import type { PassScope } from "../../shared/gallery-pass.ts";
import { logger } from "../runtime/crash-log.ts";
import { type IdleDocument, type IdleItem, createIdleWork, pictured } from "./idle-work.ts";

/** The SigLIP 2 encoders (providers/siglip.ts). */
export interface ImageEncoder {
  /** Why the encoders can't run now, such as a model still downloading; "" when they can. */
  unavailable(): string;
  /** Whether the model is on disk, so a search never starts a download. */
  downloaded(): boolean;
  embedImage(bytes: Uint8Array): Promise<Float32Array>;
  embedText(text: string): Promise<Float32Array>;
}
/**
 * The least cosine similarity between a search and an image that counts as a match. SigLIP 2
 * scores a fitting description at about 0.10–0.15 and unrelated ones mostly below 0.07.
 */
const nearThreshold = 0.08;
/**
 * The least likeness to the source that Find Similar keeps at each strictness. Gallery images are
 * mostly 0.5–0.9 alike to each other, so these keep about a handful, a few dozen and a few hundred.
 */
export const similarThresholds = { close: 0.94, similar: 0.9, loose: 0.86 };
export type SimilarStrictness = keyof typeof similarThresholds;
const key = (item: IdleItem) => item.url || item.id || "";
/** Cosine similarity: SigLIP vectors are unit length. */
function likeness(a: Float32Array, b: Float32Array) {
  let similarity = 0;
  for (let index = 0; index < a.length; index += 1) similarity += a[index] * b[index];
  return similarity;
}

/**
 * Image vectors in `studio_image_vectors` (float16, one row per gallery item) and in memory for
 * brute-force search, which is quick enough for tens of thousands of images. Rows from another
 * model `version` are dropped on load: they can't be compared with the current text encoder.
 */
export function createImageVectors(db: DatabaseSync, version: string) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS studio_image_vectors (key TEXT PRIMARY KEY, version TEXT NOT NULL, vector BLOB NOT NULL)",
  );
  db.prepare("DELETE FROM studio_image_vectors WHERE version != ?").run(version);
  const vectors = new Map<string, Float32Array>();
  // Read in pages between turns of the event loop: tens of thousands of rows would stall Studio's start.
  const page = db.prepare(
    "SELECT key, vector FROM studio_image_vectors WHERE key > ? ORDER BY key LIMIT 1000",
  );
  let loaded = false;
  const ready = (async () => {
    for (let after = ""; ;) {
      const rows = page.all(after) as { key: string; vector: Uint8Array }[];
      for (const row of rows)
        if (!vectors.has(row.key))
          vectors.set(row.key, Float32Array.from(new Float16Array(row.vector.slice().buffer)));
      if (rows.length < 1000) break;
      after = rows[rows.length - 1].key;
      await new Promise((resolve) => setImmediate(resolve));
    }
    loaded = true;
  })();
  const remove = db.prepare("DELETE FROM studio_image_vectors WHERE key = ?");
  const save = db.prepare(
    "INSERT INTO studio_image_vectors (key, version, vector) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET version = excluded.version, vector = excluded.vector",
  );
  return {
    get: (item: IdleItem) => vectors.get(key(item)),
    has: (item: IdleItem) => vectors.has(key(item)),
    /** Settles once every stored vector is in memory; until then `has` and `size` are partial. */
    ready,
    get loaded() {
      return loaded;
    },
    get size() {
      return vectors.size;
    },
    entries: () => vectors.entries(),
    set(item: IdleItem, vector: Float32Array) {
      save.run(key(item), version, new Uint8Array(new Float16Array(vector).buffer));
      vectors.set(key(item), vector);
    },
    /** Forgets the vectors of items that left the gallery. */
    delete(items: Iterable<IdleItem>) {
      for (const item of items) if (vectors.delete(key(item))) remove.run(key(item));
    },
    /** Forgets every vector whose item is no longer among `items`. */
    retain(items: Iterable<IdleItem>) {
      const kept = new Set([...items].map(key));
      this.delete([...vectors.keys()].filter((name) => !kept.has(name)).map((url) => ({ url })));
    },
  };
}
type ImageVectors = ReturnType<typeof createImageVectors>;

/**
 * Image search: SigLIP 2 vectors of finished gallery images, made on the CPU while Studio is idle
 * (domain/idle-work.ts), as a trickle of new images or an administrator's Image Search catch-up, and
 * `near`, which matches a search against them. Images never leave Studio, so every owner's are read.
 */
export function createImageSearch(options: {
  /** The Settings › Studio switch (STUDIO_IMAGE_SEARCH). */
  enabled(): boolean;
  encoder: ImageEncoder;
  vectors: ImageVectors;
  idle(): boolean;
  requestsInFlight?(): boolean;
  items(since?: number): Iterable<IdleItem>;
  changes?(): number;
  visible(item: IdleItem): boolean | Promise<boolean>;
  /** The image file's bytes. */
  image(item: IdleItem): Promise<Uint8Array>;
  load(): IdleDocument | null;
  persist(document: IdleDocument): void;
  now?: () => number;
  log?: { info(message: string): void };
}) {
  const { encoder, vectors, log = logger } = options;
  const work = createIdleWork<IdleItem>({
    ...options,
    name: "Image search",
    off: "Image Search is off in Settings › Studio.",
    allowed: () => true,
    unavailable: async () => encoder.unavailable(),
    wanted: (item) => pictured(item) && vectors.loaded && !vectors.has(item),
    async run(item) {
      // Once read, the vector is kept even if other work arrived meanwhile.
      vectors.set(item, await encoder.embedImage(await options.image(item)));
    },
  });
  const queries = new Map<string, Promise<Float32Array>>();
  let failed = "";
  return {
    ...work,
    /**
     * Loads the text encoder (about two seconds, a second of it blocking the event loop) so the
     * first search doesn't wait for it. Studio awaits it before listening.
     */
    async warm() {
      if (options.enabled() && encoder.downloaded()) await encoder.embedText("").catch(() => {});
    },
    /** A pass first forgets vectors of images that left the gallery. */
    startPass(scope: PassScope) {
      vectors.retain(options.items());
      work.startPass(scope);
    },
    /** Deleted gallery items take their vectors with them. */
    forget: (items: Iterable<IdleItem>) => vectors.delete(items),
    /**
     * A test for gallery items that look like `text`, with the gallery keys it passes (`keys`), or
     * null when there is nothing to compare: Image Search off, no image read yet or the model not
     * downloaded.
     */
    async near(text: string) {
      const query = text.trim().toLowerCase();
      if (!query || !options.enabled() || !vectors.size || !encoder.downloaded()) return null;
      let embedding = queries.get(query);
      let wanted: Float32Array;
      try {
        if (!embedding) {
          // Gallery listings and their date index can ask for the same text concurrently.
          embedding = encoder.embedText(query);
          if (queries.size >= 50) queries.delete(queries.keys().next().value!);
          queries.set(query, embedding);
        }
        wanted = await embedding;
      } catch (error) {
        if (queries.get(query) === embedding) queries.delete(query);
        const reason = (error as Error).message;
        if (reason !== failed) log.info(`Image search skip: ${reason}`);
        failed = reason;
        return null;
      }
      const keys = new Set<string>();
      for (const [name, vector] of vectors.entries())
        if (likeness(vector, wanted) >= nearThreshold) keys.add(name);
      return Object.assign((item: IdleItem) => keys.has(key(item)), { keys });
    },
    /** How alike two items' images are, undefined where either has no vector or search is off. */
    likeness(a: IdleItem, b: IdleItem) {
      const first = options.enabled() ? vectors.get(a) : undefined;
      const second = vectors.get(b);
      return first && second ? likeness(first, second) : undefined;
    },
    /**
     * Find Similar: each item's likeness to `source`'s image, undefined for items not read yet or
     * less alike than `strictness` keeps, or null when `source` has no vector (Image Search off or
     * not read yet). Uses stored vectors only.
     */
    similar(source: IdleItem, strictness: SimilarStrictness) {
      const wanted = options.enabled() ? vectors.get(source) : undefined;
      if (!wanted) return null;
      const least = similarThresholds[strictness];
      return (item: IdleItem) => {
        const vector = vectors.get(item);
        const score = vector && likeness(vector, wanted);
        return score !== undefined && score >= least ? score : undefined;
      };
    },
  };
}
