/** The parts of a draft a preset may hold, by their input fields; Model & Settings has the rest. */
export const presetParts = [
  { value: "prompt", label: "Prompt", noun: "prompt", keys: ["prompt", "cardParts"] },
  { value: "negative", label: "Negative", noun: "negative prompt", keys: ["negative"] },
  { value: "settings", label: "Model & Settings", noun: "model and settings", keys: [] },
  {
    value: "size",
    label: "Size",
    noun: "size",
    keys: ["width", "height", "resolution", "resolutionTier", "tiledDecode"],
  },
  { value: "loras", label: "LoRAs", noun: "LoRAs", keys: ["loras"] },
  {
    value: "references",
    label: "References",
    noun: "references",
    keys: ["referenceAssets", "referenceDetails"],
  },
] as const;
export type PresetPart = (typeof presetParts)[number]["value"];
const partOf = (key: string): PresetPart =>
  presetParts.find((part) => (part.keys as readonly string[]).includes(key))?.value ?? "settings";
/** The input's fields in `parts`, or all of it. */
export const presetInput = <Input extends Record<string, unknown>>(
  input: Input,
  parts?: readonly string[],
) =>
  (parts
    ? Object.fromEntries(Object.entries(input).filter(([key]) => parts.includes(partOf(key))))
    : input) as Input;
/** A partial preset overlays the supplied draft. A full preset replaces it. */
export function loadPresetInput<Input extends Record<string, unknown>>(
  preset: { input: Input; parts?: readonly string[] },
  current: Input,
): Input {
  return preset.parts
    ? {
        ...current,
        ...(preset.parts.includes("prompt") ? { cardParts: undefined } : {}),
        ...preset.input,
      }
    : preset.input;
}
