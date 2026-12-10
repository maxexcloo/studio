import { useLocation, useNavigate } from "react-router";
import { type Kind, object } from "studio-web";
import type { JSONValue, StoreMedia } from "studio-web/types";

import { paramsOf } from "../gallery/MediaDetailsRows";
import { type GalleryState, galleryKind, galleryPath } from "../gallery/viewerLink";
import { type Draft, emptyDraft, type Lora, type Reference, setDraft } from "./composer/draft";

/** Navigation state asking the gallery composer to open and take focus (`ComposerDock`). */
export interface OpenComposerState {
  openComposer?: boolean;
  returnToSource?: string;
}

/**
 * Every action that stages a draft opens the composer through this: going to the page for `kind`
 * opens the composer there. Result actions can keep the source as the previous history entry.
 */
export function useOpenComposer() {
  const navigate = useNavigate();
  const location = useLocation();
  return (kind: Kind, { returnToSource = false } = {}) => {
    const here = galleryKind(location.pathname) === kind;
    const { set, similar } = (here && (location.state as GalleryState | null)) || {};
    navigate(galleryPath(kind), {
      replace: here && !returnToSource,
      state: {
        set,
        similar,
        openComposer: true,
        returnToSource: returnToSource ? crypto.randomUUID() : undefined,
      } satisfies GalleryState & OpenComposerState,
    });
  };
}

/** Radiance fields a gallery item's settings carry that the composer edits. */
const settingKeys = [
  "guidance_scale",
  "n",
  "negative_prompt",
  "num_inference_steps",
  "quality",
  "sampler",
  "seconds",
  "seed",
  "size",
] as const;

/**
 * "detail:0.8" or { name, strength } as the composer's LoRA, with the trigger words the run chose
 * for it (`loraTriggers`), else all of them.
 */
function lora(value: JSONValue, chosen: Record<string, JSONValue>): Lora[] {
  const record = object(value);
  const [name, strength] =
    typeof value === "string"
      ? [value.replace(/:[^:]*$/, ""), Number(value.split(":").at(-1))]
      : [String(record.name ?? ""), Number(record.strength)];
  if (!name) return [];
  const picked = chosen[name];
  const words = Array.isArray(picked)
    ? picked.filter((word): word is string => typeof word === "string")
    : undefined;
  const triggers = !words ? true : words.length ? words : false;
  return [{ enabled: true, name, strength: strength || 1, triggers }];
}

/** A reference ID with its recorded role (`referenceRoles`), or a video's { id, role }. */
function reference(value: JSONValue, recorded: JSONValue | undefined): Reference[] {
  const { id, role } = typeof value === "number" ? { id: value, role: recorded } : object(value);
  return typeof id === "number"
    ? [{ id, role: role === "start" || role === "end" ? role : "reference" }]
    : [];
}

/** A run's model, prompt and recorded request as a draft: its settings, LoRAs and references. */
export function runDraft(
  kind: Kind,
  model: string,
  prompt: string,
  request: JSONValue,
  change: Partial<Draft> = {},
): Draft {
  const params = object(request);
  const settings = Object.fromEntries(
    settingKeys.flatMap((key) => (params[key] == null ? [] : [[key, params[key]]])),
  );
  if (typeof settings.seconds === "string") settings.seconds = Number(settings.seconds);
  return {
    ...emptyDraft(kind),
    model,
    prompt,
    settings: settings as Draft["settings"],
    loras: (Array.isArray(params.loras) ? params.loras : []).flatMap((each) =>
      lora(each, object(params.loraTriggers)),
    ),
    references: (Array.isArray(params.referenceIds) ? params.referenceIds : []).flatMap(
      (each, index) =>
        reference(
          each,
          Array.isArray(params.referenceRoles) ? params.referenceRoles[index] : undefined,
        ),
    ),
    ...change,
  };
}

/**
 * A draft that makes a new version of a gallery item: its model, prompt, settings, LoRAs and
 * references, as Recreate in Composer stages it. `change` adjusts it and its action (Edit in
 * Composer).
 */
export const itemDraft = (item: StoreMedia, change: Partial<Draft> = {}): Draft =>
  runDraft(item.kind === "video" ? "video" : "image", item.model, item.prompt, paramsOf(item), {
    parentId: item.id,
    action: "recreate",
    ...change,
  });

/**
 * Puts a draft in the composer and opens it there; closing it or a successful run returns to
 * the item it came from.
 */
export function useStageDraft() {
  const open = useOpenComposer();
  return (draft: Draft) => {
    setDraft(draft);
    open(draft.kind, { returnToSource: true });
  };
}
