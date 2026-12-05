// The composer's model, size and count chips as menu actions. Each list is built from what the
// chosen model takes, so a chip only offers what will run.
import type { Profile } from "@/data/models";
import { type Compose, setModel, setSettings, valueOf } from "@/state/compose";
import { notify, prompt } from "@/ui/feedback";
import type { Action } from "@/ui/types";

import {
  ASPECTS,
  aspectOf,
  customSize,
  EDGES,
  edgeLabel,
  edgeOf,
  parseSize,
  sizeLabel,
  sizeOf,
} from "./size";

/** What a model can do beyond the prompt, such as "Edits · Sound". */
const abilities = (profile: Profile) =>
  [
    profile.edit && "Edits",
    profile.videoReferences > 0
      ? `Frames or ${profile.videoReferences} References`
      : profile.kind === "video" && profile.references > 0 && "First Frame",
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
/** Asks for a width and height; Studio's check under the prompt says if the model refuses them. */
async function askCustomSize(current: string | undefined) {
  const text = await prompt({
    confirm: "Use",
    message: "Width × height in pixels, rounded to multiples of 64.",
    placeholder: "1024 × 1536",
    title: "Custom Size",
    ...(current ? { value: current.replace("x", " × ") } : {}),
  });
  if (text === null) return;
  const size = customSize(text);
  if (size) setSettings({ size });
  else notify("Enter a width and a height, such as 1024 × 1536", "warning");
}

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
      detail: parsed ? `${parsed.width} × ${parsed.height}` : undefined,
      key: "custom",
      onPress: () => void askCustomSize(size),
      title: "Custom Size…",
    },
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
