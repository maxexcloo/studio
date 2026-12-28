/** Words a key spells differently from its label. */
const WORDS: Record<string, string> = {
  api: "API",
  apns: "APNs",
  by: "by",
  dir: "Directory",
  dirs: "Directories",
  env: "Variable",
  gpu: "GPU",
  hf: "Hugging Face",
  id: "ID",
  lora: "LoRA",
  loras: "LoRAs",
  mcp: "MCP",
  oidc: "OIDC",
  per: "per",
  url: "URL",
};
/**
 * A setting key's words as a Title Case label; a kind ending a longer key follows a colon, so
 * `daily-limit-images` reads `Daily Limit: Images` and sorts beside `Daily Limit: Videos`.
 */
export const keyTitle = (words: string[]) => {
  const label = words
    .flatMap((w) => w.split("-"))
    .map((w) => WORDS[w] ?? w[0].toUpperCase() + w.slice(1))
    .join(" ");
  return label.replace(/ (Images|Text|Videos)$/, ": $1");
};
