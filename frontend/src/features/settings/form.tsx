import { Lock } from "lucide";

import { Icon } from "../../ui/icon";

/** Words a key spells differently from its label. */
const WORDS: Record<string, string> = {
  api: "API",
  by: "by",
  gpu: "GPU",
  dir: "Directory",
  id: "ID",
  lora: "LoRA",
  loras: "LoRAs",
  mcp: "MCP",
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

/** A row's value set in studio.yaml: shown, never editable here. */
export const Locked = () => (
  <span class="inline-flex items-center gap-1 align-middle whitespace-nowrap">
    <Icon of={Lock} class="size-3" />
    Set in studio.yaml
  </span>
);
