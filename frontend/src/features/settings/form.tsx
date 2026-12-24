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
  url: "URL",
};
/** A setting key's words as a Title Case label. */
export const keyTitle = (words: string[]) =>
  words
    .flatMap((w) => w.split("-"))
    .map((w) => WORDS[w] ?? w[0].toUpperCase() + w.slice(1))
    .join(" ");

/** A row's value set in studio.yaml: shown, never editable here. */
export const Locked = () => (
  <span class="inline-flex items-center gap-1 align-middle whitespace-nowrap">
    <Icon of={Lock} class="size-3" />
    Set in studio.yaml
  </span>
);
