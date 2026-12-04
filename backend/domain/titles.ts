import { type IdleDocument, type IdleItem, createIdleWork } from "./idle-work.ts";
import type { PromptWriter } from "./taste.ts";

export interface TitleItem extends IdleItem {
  prompt?: string;
  /** A few words the text model summarised from the prompt (assistant.ts title). */
  title?: string;
}
/** The assistant gateway (assistant.ts). */
interface TitleWriter {
  title(request: {
    prompt: string;
    signal?: AbortSignal;
    writer?: PromptWriter;
  }): Promise<{ title: string }>;
}

/**
 * Titles finished images and videos from their prompts: new results as they complete, and the
 * rest of the gallery as idle work (domain/idle-work.ts), newest first. Only for owners
 * `allowed` to use the prompt assistant, where each runs text (`text`). A result whose owner
 * already has a title for the same prompt (another result of its run, Run Again) takes that one
 * without a call.
 */
export function createTitler(options: {
  /** The Settings › Studio switch (STUDIO_GALLERY_TITLES). */
  enabled(): boolean;
  writer: TitleWriter | null;
  idle(): boolean;
  requestsInFlight?(): boolean;
  allowed(ownerId: string): boolean;
  /** The owner's text writer (account-policy.ts `promptWriter`). */
  text(ownerId: string): PromptWriter;
  items(since?: number, after?: TitleItem, ownerId?: string): Iterable<TitleItem>;
  /** The title the item's owner already has for the same prompt, if any. */
  titled(item: TitleItem): string | undefined;
  changes?(): number;
  visible(item: TitleItem): boolean | Promise<boolean>;
  save(item: TitleItem, title: string): void;
  load?(): IdleDocument | null;
  persist?(document: IdleDocument): void;
  now?: () => number;
  log?: { info(message: string): void };
}) {
  const { writer } = options;
  return createIdleWork<TitleItem>({
    ...options,
    name: "Gallery titles",
    enabled: () => Boolean(writer) && options.enabled(),
    off: "Gallery Titles is off or a text model is unavailable.",
    unavailable: async () => "",
    wanted: (item) =>
      (item.type === "image" || item.type === "video") && !item.title && Boolean(item.prompt),
    async run(item, signal) {
      const title = options.titled(item);
      if (title) return options.save(item, title);
      const reply = await writer!.title({
        prompt: item.prompt!,
        signal,
        writer: options.text(item.ownerId || ""),
      });
      if (!signal.aborted) options.save(item, reply.title);
    },
  });
}
