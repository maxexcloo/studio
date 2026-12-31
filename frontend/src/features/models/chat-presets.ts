import type { StoreChatPreset } from "../../api/types.gen";

/** A preset as lists show it: the account's own, or one offered to everyone. */
export type Preset = StoreChatPreset & { everyone?: boolean };

/** What names a preset wherever a text model is chosen, as the server's `ChatPreset.ID`. */
export const presetId = (p: Preset) => `preset:${p.everyone ? "everyone" : "own"}:${p.name}`;

/** The name in a preset's ID, for one no list offers any more; undefined for a model's ID. */
export const presetName = (id: string) => /^preset:(?:everyone|own):(.+)$/s.exec(id)?.[1];

const includesName = (text: string, model: string) =>
  !!model && text.toLowerCase().includes(model.toLowerCase());

/** A preset's picker label: its name with its model when the preset doesn't already name it. */
export const presetLabel = (name: string, model: string) =>
  !model || includesName(name, model) ? name : `${name} · ${model}`;

/** A preset's picker subtitle: its model name, omitted when the preset already names it. */
export const presetSubtitle = (name: string, model?: string) =>
  model && !includesName(name, model) ? model : undefined;
