import type { StoreChatPreset } from "../../../api/types.gen";
import { sortedBy } from "../../../lib/lists/sort";
import type { ChatModel } from "../../../queries/models/assistant";
import type { Preset } from "../../models/chat-presets";
import type { ChatChange } from "../conversation/queries";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The account's presets with everyone's, whose place one of its own takes by having the same name. */
export const mergePresets = (
  own: StoreChatPreset[] | null | undefined,
  everyones: StoreChatPreset[] | null | undefined,
): Preset[] => [
  ...(own ?? []),
  ...(everyones ?? []).flatMap((p) =>
    own?.some((o) => same(o.name, p.name)) ? [] : [{ ...p, everyone: true }],
  ),
];

/** The account's presets with one saved in place of the one named `saved`. */
export const withPreset = (
  own: StoreChatPreset[] | null | undefined,
  preset: StoreChatPreset,
  saved = preset.name,
) => [...(own ?? []).filter((p) => !same(p.name, saved)), preset];

/** What a preset saves of a chat, and what picking one sets. */
export type Setup = Required<
  Omit<StoreChatPreset, "enhanceAddOns" | "name" | "uncensored" | keyof Extras>
> &
  Extras & {
    /** The chat's own Enhance add-ons, unset while it follows the account's. */
    enhanceAddOns?: string[];
  };
/** What only a preset sets, and a chat keeps until another model is picked. */
export type Extras = Pick<StoreChatPreset, "fallbackModel" | "temperature" | "topP">;

export const extrasOf = (p: Extras): Extras => ({
  fallbackModel: p.fallbackModel || undefined,
  temperature: p.temperature,
  topP: p.topP,
});

/** A preset's setup, with what it leaves out at a chat's defaults. */
export const setupOf = (p: StoreChatPreset): Setup => ({
  model: p.model,
  thinking: p.thinking ?? "",
  instructions: p.instructions ?? "",
  variety: p.variety ?? "",
  enhance: p.enhance ?? "",
  servers: p.servers ?? [],
  enhanceAddOns: p.enhanceAddOns ?? undefined,
  ...extrasOf(p),
});

/** The presets whose model is among those the picker offers, A–Z, each with that model. */
export function offeredPresets(presets: Preset[] | null | undefined, offered: ChatModel[]) {
  const byId = new Map(offered.filter((m) => !m.member).map((m) => [m.id, m]));
  return sortedBy(presets, (p) => p.name).flatMap((preset) => {
    const model = byId.get(preset.model);
    return model ? [{ preset, model }] : [];
  });
}

/** How hard a chat thinks: its choice, or Low on a cloud model where nobody chose; "" is a local model's own default. */
export const thinkingOf = (model: string, thinking: string) =>
  thinking || (model.startsWith("cloud/") ? "low" : "");

/** Everything of a setup as one text; instructions are trimmed, as a saved chat's are, and servers have no order. */
const compared = (s: Setup) =>
  JSON.stringify([
    s.model,
    thinkingOf(s.model, s.thinking),
    s.instructions.trim(),
    s.variety,
    s.servers.toSorted(),
    s.enhance,
    s.enhanceAddOns?.toSorted() ?? null,
    s.fallbackModel || null,
    s.temperature ?? null,
    s.topP ?? null,
  ]);

/** How a chat's prompts are enhanced: its level, none for off, and add-ons of its own. */
export type Enhance = Pick<Setup, "enhance" | "enhanceAddOns">;
/** A setup as a change to a chat, which drops the add-ons of its own where the setup has none. */
export const changeTo = <S extends Pick<Setup, "enhanceAddOns">>(s: S): S & ChatChange => ({
  ...s,
  enhanceDefault: s.enhanceAddOns ? undefined : true,
});

/** The first preset, A–Z, that a chat's setup still matches. */
export const activePreset = (presets: StoreChatPreset[] | null | undefined, setup: Setup) =>
  sortedBy(presets, (p) => p.name).find((p) => compared(setupOf(p)) === compared(setup));
