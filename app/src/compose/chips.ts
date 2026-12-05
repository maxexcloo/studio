// The composer's chips as menu actions: model, references, LoRAs, size and count. Each list is
// built from what the chosen model takes, so a chip only offers what will run.
import type { StoreMedia } from "studio-web/types";

import { titleOf } from "@/data/media";
import type { Profile } from "@/data/models";
import {
  addReference,
  type Compose,
  leadReference,
  removeReference,
  setModel,
  setSettings,
  valueOf,
} from "@/state/compose";
import { notify } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import { ASPECTS, EDGES, edgeLabel, edgeOf, parseSize, sizeLabel, sizeOf, aspectOf } from "./size";
import { uploadReference } from "./upload";

/** What a model can do beyond the prompt, such as "Edits · Sound". */
const abilities = (profile: Profile) =>
  [
    profile.edit && "Edits",
    profile.kind === "video" && profile.references > 0 && "First Frame",
    profile.audio && "Sound",
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * Models of the chosen kind under their state (Ready, Loads on Use, Cloud and so on), each with
 * what it can do; cloud models show the day's use against the account's limit.
 */
export const modelActions = (
  state: Compose,
  profiles: Profile[],
  current: Profile | undefined,
  cloudUsage: string | undefined,
): Action[] =>
  profiles
    .filter((profile) => profile.kind === state.kind)
    .map((profile) => {
      const detail = profile.cloud ? cloudUsage : abilities(profile);
      return {
        ...(detail ? { detail } : {}),
        key: profile.id,
        onPress: () => setModel(profile),
        section: profile.group,
        selected: profile.id === current?.id,
        title: profile.name,
        tone: profile.tone,
      };
    });

/** Aspects at the current long edge, then the long edges, then the model's own size. */
export function sizeActions(state: Compose, profile: Profile | undefined): Action[] {
  const size = valueOf(state, profile, "size");
  const parsed = parseSize(size);
  const aspect = parsed ? aspectOf(parsed.width, parsed.height) : undefined;
  const edge = edgeOf(size);
  return [
    ...ASPECTS.map((each) => ({
      key: each,
      onPress: () => setSettings({ size: sizeOf(each, edge) }),
      selected: each === aspect,
      title: each,
    })),
    ...EDGES.map((each) => ({
      detail: "Long Edge",
      key: String(each),
      onPress: () => setSettings({ size: sizeOf(aspect ?? "1:1", each) }),
      selected: parsed !== undefined && each === edge,
      title: edgeLabel(each),
    })),
    {
      key: "auto",
      onPress: () => setSettings({ size: undefined }),
      selected: !state.settings.size,
      title: profile?.defaults.size
        ? `Model Default (${sizeLabel(String(profile.defaults.size))})`
        : "Auto Size",
    },
  ];
}

export const sizeChipLabel = (state: Compose, profile: Profile | undefined) =>
  sizeLabel(valueOf(state, profile, "size"));

/** "4 Images", "1 Video". */
export const countLabel = (kind: Compose["kind"], n: number) =>
  `${n} ${kind === "video" ? "Video" : "Image"}${n === 1 ? "" : "s"}`;

/**
 * Radiance gap: the card states no result limit (Radiance's max_n is server-wide and unpublished),
 * so the composer offers legacy's one to eight; a cloud model makes one result a run.
 */
export const countActions = (state: Compose, profile: Profile | undefined): Action[] =>
  (profile?.cloud ? [1] : [1, 2, 3, 4, 5, 6, 7, 8]).map((n) => ({
    key: String(n),
    onPress: () => setSettings({ n }),
    selected: (valueOf(state, profile, "n") ?? 1) === n,
    title: countLabel(state.kind, n),
  }));

/** Upload, saved references and recent gallery images, then the chosen ones to remove. */
export function referenceActions(
  state: Compose,
  profile: Profile,
  references: StoreMedia[],
  gallery: StoreMedia[],
): Action[] {
  const chosen = state.settings.referenceIds ?? [];
  const known = new Map([...gallery, ...references].map((item) => [item.id, item]));
  const full = chosen.length >= profile.references;
  const name = (id: number) => (known.get(id) ? titleOf(known.get(id)!) : "Reference");
  const pick =
    (detail: string) =>
    (item: StoreMedia): Action => ({
      detail,
      icon: "image",
      key: `${detail}-${item.id}`,
      onPress: () => addReference(item.id, profile.references),
      title: titleOf(item),
    });
  const offered = (list: StoreMedia[]) =>
    list.filter((item) => item.kind === "image" && !chosen.includes(item.id)).slice(0, 6);
  return [
    ...(full
      ? []
      : [
          {
            icon: "upload" as const,
            key: "upload",
            onPress: () =>
              void uploadReference(profile.references).catch((error: Error) =>
                notify(`Could not upload the image: ${error.message}`, "warning"),
              ),
            title: "Upload Image",
          },
          ...offered(references).map(pick("Reference")),
          ...offered(gallery).map(pick("Gallery")),
        ]),
    ...chosen.slice(1).map((id): Action => ({
      icon: "reference",
      key: `lead-${id}`,
      onPress: () => leadReference(id),
      section: "Chosen",
      title: `Use ${name(id)} First`,
    })),
    ...chosen.map((id): Action => ({
      destructive: true,
      key: `remove-${id}`,
      onPress: () => removeReference(id),
      title: `Remove ${name(id)}`,
    })),
  ];
}
