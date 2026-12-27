import type { StoreChatPreset } from "../../api/types.gen";
import { sortedBy } from "../../lib/sort";
import type { ChatModel } from "../../queries/chat";

/** What a preset saves of a chat, and what picking one sets. */
export type Setup = Required<Omit<StoreChatPreset, "name">>;

/** A preset's setup, with what it leaves out at a chat's defaults. */
export const setupOf = (p: StoreChatPreset): Setup => ({
  model: p.model,
  thinking: p.thinking ?? "",
  instructions: p.instructions ?? "",
  variety: p.variety ?? "",
  servers: p.servers ?? [],
});

/** The presets whose model is among those the picker offers, A–Z, each with that model. */
export function offeredPresets(
  presets: StoreChatPreset[] | null | undefined,
  offered: ChatModel[],
) {
  const byId = new Map(offered.filter((m) => !m.member).map((m) => [m.id, m]));
  return sortedBy(presets, (p) => p.name).flatMap((preset) => {
    const model = byId.get(preset.model);
    return model ? [{ preset, model }] : [];
  });
}

/** Everything of a setup as one text; instructions are trimmed, as a saved chat's are, and servers have no order. */
const compared = (s: Setup) =>
  JSON.stringify([s.model, s.thinking, s.instructions.trim(), s.variety, s.servers.toSorted()]);

/** The first preset, A–Z, that a chat's setup still matches. */
export const activePreset = (presets: StoreChatPreset[] | null | undefined, setup: Setup) =>
  sortedBy(presets, (p) => p.name).find((p) => compared(setupOf(p)) === compared(setup));
