/** The words a base model's name starts with, whatever its spacing: "Z-Image" and "ZImageTurbo" agree. */
const words = (name: string) =>
  name
    .replace(/([a-z])(?=[A-Z][a-z])|[\s_-]+/g, "$1 ")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
/**
 * Whether a LoRA for Civitai's `base` runs on a model that takes `taken`: the same name, or a
 * variant of it, such as Krea 2 Turbo for Krea 2, but not Qwen 2.1 for Qwen 2.
 */
export function suits(base: string, taken: string) {
  const want = words(taken).join(""),
    have = words(base);
  for (let i = 1; i <= have.length; i++) if (have.slice(0, i).join("") === want) return true;
  return false;
}
