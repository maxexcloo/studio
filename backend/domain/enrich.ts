import type { Review } from "../../shared/projects.ts";
import { galleryItem, hasGalleryMedia } from "../gallery/store.js";
import { type Caption, type CaptionItem, captionRecord } from "./captions.ts";
import { type CardSource, type InferredCards, mayInferCards } from "./card-inference.ts";
import type { ModelImage } from "./model-content.ts";
import { reviewRecord } from "./review.ts";
import type { SavedResultSteps } from "./suggestions.ts";
import type { PromptWriter } from "./taste.ts";

export interface EnrichItem extends CaptionItem, CardSource {
  /** Where an imported upload came from (gallery/reddit.js); its title is a hint. */
  source?: { title?: string };
}
/** The idle work behind one task (domain/idle-work.ts take), which still does what enrich leaves. */
interface Task<Item> {
  take(items: Item[]): Promise<{ items: Item[]; release(): void }>;
}
/** The assistant gateway (assistant.js). */
interface EnrichWriter {
  enrich(request: {
    image: ModelImage;
    prompt?: string;
    caption: boolean;
    cards: boolean;
    title: boolean;
    brief: string;
    describe: boolean;
    sourceTitle?: string;
    explicit: boolean;
    /** The viewer's next steps task, with its context beside the image and prompt. */
    steps?: { instructions: string; context: string; shape: string };
    signal?: AbortSignal;
    writer?: PromptWriter;
  }): Promise<{
    model: string;
    caption?: { text: string; tags: string[] };
    cards?: InferredCards;
    title?: string;
    review?: { score: number; miss: string };
    prompt?: string;
    steps?: unknown;
  }>;
}
/** What one read saved on the item, as the gallery keeps it. */
export interface Enriched extends SavedResultSteps {
  caption?: Caption;
  cardSuggestions?: InferredCards;
  title?: string;
  review?: Review;
  suggestedPrompt?: string;
}

/**
 * Reads a finished image once for every Background AI task it still needs: its caption, title,
 * self-review, an image's next steps and, without a prompt of its own, a suggested prompt. A new
 * generation's first caption can also propose Library cards. Each
 * task's own idle work (captions, titles, review, next steps, suggested prompts) decides whether
 * the item needs it, under that task's switch, and does whatever this leaves undone. A read
 * happens for a caption, a review or the saved suggestions. A title or suggested prompt alone
 * stays with its own work.
 */
export function createEnricher<Item extends EnrichItem>(options: {
  writer: EnrichWriter | null;
  captions: Task<Item>;
  titles: Task<Item>;
  reviews: Task<Item> & { brief(item: Item): string };
  prompts: Task<Item>;
  /** The next steps work (domain/suggestions.ts) and the read's task for them. */
  steps: Task<Item> & {
    task(item: Item): {
      instructions: string;
      context: string;
      shape: string;
      keep(reply: unknown): SavedResultSteps;
    };
  };
  /** The title the item's owner already has for the same prompt, if any (domain/titles.ts). */
  titled(item: Item): string | undefined;
  /** Whether the owner's results may be read and worded with the uncensored model. */
  explicit(ownerId: string): boolean;
  /** The owner's text writer (account-policy.js `promptWriter`). */
  text(ownerId: string): PromptWriter;
  /** A small (≤512 px) copy of the image, or null when there is none. */
  image(item: Item): Promise<ModelImage | null>;
  save(item: Item, enriched: Enriched): void;
  /** Why a new result's read failed; its tasks' own work still runs. */
  failed(reason: string): void;
  now?: () => number;
}) {
  const { writer, now = Date.now } = options;
  /** One item's read; `captioning` when the caption work already holds it. */
  async function read(item: Item, signal: AbortSignal, captioning: boolean) {
    const claims = await Promise.all([
      captioning ? null : options.captions.take([item]),
      options.titles.take([item]),
      options.reviews.take([item]),
      options.prompts.take([item]),
      // Only an image's steps come from the picture the read sends.
      options.steps.take(item.type === "image" ? [item] : []),
    ]);
    try {
      const [caption, title, review, describe, steps] = claims.map(
        (claim) => !claim || claim.items.length > 0,
      );
      const done: Enriched = {};
      const known = title ? options.titled(item) : undefined;
      if (known) done.title = known;
      const brief = review ? options.reviews.brief(item) : "";
      if (writer && (caption || brief || steps)) {
        const image = await options.image(item);
        if (signal.aborted) return done;
        if (!image) throw new Error("no image to read");
        const ownerId = item.ownerId || "";
        const stepsTask = steps ? options.steps.task(item) : undefined;
        const cards = caption && !item.caption && mayInferCards(item, now());
        const reply = await writer.enrich({
          image,
          prompt: item.prompt,
          caption,
          cards,
          title: title && !known,
          brief,
          describe,
          sourceTitle: item.source?.title,
          explicit: options.explicit(ownerId),
          ...(stepsTask && {
            steps: {
              instructions: stepsTask.instructions,
              context: stepsTask.context,
              shape: stepsTask.shape,
            },
          }),
          signal,
          writer: options.text(ownerId),
        });
        if (signal.aborted) return done;
        const { model } = reply;
        if (reply.caption) done.caption = captionRecord({ ...reply.caption, model }, now());
        if (cards && done.caption && reply.cards) {
          const source = galleryItem(item.id, ownerId);
          if (
            source &&
            source.jobId === item.jobId &&
            !source.caption &&
            mayInferCards(source, now()) &&
            hasGalleryMedia(source)
          )
            done.cardSuggestions = reply.cards;
        }
        if (reply.title) done.title = reply.title;
        if (reply.review) done.review = reviewRecord({ ...reply.review, model }, brief, now());
        if (reply.prompt) done.suggestedPrompt = reply.prompt;
        Object.assign(done, stepsTask?.keep(reply.steps));
      }
      if (Object.keys(done).length) options.save(item, done);
      return done;
    } finally {
      for (const claim of claims) claim?.release();
    }
  }
  return {
    /**
     * Reads new results at once, without waiting for Studio to be idle; answers what each saved.
     * One at a time, so a run's later results take its first one's title. A failed read leaves its
     * tasks to their own work.
     */
    async completed(items: Item[]) {
      const signal = new AbortController().signal;
      const done = new Map<Item, Enriched>();
      for (const item of items)
        done.set(
          item,
          await read(item, signal, false).catch((error: Error): Enriched => {
            options.failed(error.message);
            return {};
          }),
        );
      return done;
    },
    /** The caption work's run (domain/captions.ts enrich): it throws when no caption came back. */
    async caption(item: Item, signal: AbortSignal) {
      const done = await read(item, signal, true);
      if (!signal.aborted && !done.caption) throw new Error("unusable reply");
    },
  };
}
