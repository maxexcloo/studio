import { definePlugin, type LibraryContribution } from "@/core";
import type { IconName } from "@/kit";

import type { Kind } from "./data";

/** A section backed by a record list: list, detail, edit and delete. Its id names the list. */
export function recordSection(
  id: string,
  kind: Kind,
  order: number,
  icon: IconName,
): LibraryContribution {
  return {
    component: () =>
      import("./Records").then(({ recordList }) => ({ default: recordList(kind, id) })),
    icon,
    id,
    order,
    title: kind.plural,
  };
}

export default definePlugin({
  description: "Models, LoRAs, styles, guides, templates, people, imports",
  id: "library",
  library: [
    recordSection("inbox", { delete: "Decline", noun: "Proposal", plural: "Inbox" }, 0, "list"),
    recordSection(
      "models",
      { delete: "Delete Model", noun: "Model", plural: "Models" },
      10,
      "imagine",
    ),
    recordSection("loras", { delete: "Remove LoRA", noun: "LoRA", plural: "LoRAs" }, 20, "sparkle"),
    recordSection(
      "styles",
      { delete: "Delete Style", noun: "Style", plural: "Prompt Styles" },
      30,
      "edit",
    ),
    recordSection(
      "guides",
      { delete: "Delete Guide", noun: "Guide", plural: "Prompting Guides" },
      40,
      "info",
    ),
    recordSection(
      "instructions",
      { delete: "Delete Instruction", noun: "Instruction", plural: "Writer Instructions" },
      50,
      "chat",
    ),
    recordSection(
      "templates",
      { delete: "Delete Template", noun: "Template", plural: "Templates" },
      60,
      "compare",
    ),
    recordSection(
      "people",
      { delete: "Delete Person", noun: "Person", plural: "People" },
      70,
      "person",
    ),
    recordSection(
      "imports",
      { delete: "Discard Import", noun: "Import", plural: "Imports" },
      80,
      "download",
    ),
  ],
  title: "Library",
});
