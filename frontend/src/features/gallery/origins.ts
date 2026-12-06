// Where an item or job came from: who asked (its origin) and what it did to a parent (its action).
import type { LucideIcon } from "lucide-react";
import type { StoreMedia } from "studio-web/types";

import { icons } from "../../ui/icons";

type Named = { icon: LucideIcon; label: string };

/** Each origin's icon and label; Composer is the default, so tiles leave it unmarked. */
export const origins: Record<string, Named> = {
  chat: { icon: icons.chat, label: "Chat" },
  civitai: { icon: icons.import, label: "Civitai" },
  compare: { icon: icons.compare, label: "Compare" },
  composer: { icon: icons.prompt, label: "Composer" },
  dream: { icon: icons.dream, label: "Dream" },
  import: { icon: icons.import, label: "Import" },
  mcp: { icon: icons.mcp, label: "MCP" },
  reddit: { icon: icons.import, label: "Reddit" },
  share: { icon: icons.uploads, label: "Share" },
  upload: { icon: icons.uploads, label: "Upload" },
};

/** Each action's icon, label and how Details names its parent ("Edit of Fox at Dawn"). */
export const actions: Record<string, Named & { of: string }> = {
  animate: { icon: icons.animate, label: "Animate", of: "Animation of" },
  edit: { icon: icons.edit, label: "Edit", of: "Edit of" },
  extend: { icon: icons.extend, label: "Extend", of: "Extension of" },
  frame: { icon: icons.saveFrame, label: "Frame", of: "Frame of" },
  recreate: { icon: icons.recreate, label: "Recreate", of: "Recreation of" },
  upscale: { icon: icons.upscale, label: "Upscale", of: "Upscale of" },
  "video-edit": { icon: icons.edit, label: "Edit", of: "Edit of" },
};

/** An origin value's label, as the Origin filter lists it. */
export const originName = (origin: string) => origins[origin]?.label ?? origin;

type Source = Pick<StoreMedia, "origin" | "originDetail">;

/** "MCP · LibreChat", "Reddit · r/birds" or "Chat", naming any thread `thread` resolves. */
export function originLabel({ origin, originDetail }: Source, thread?: string) {
  return [originName(origin), thread || originDetail].filter(Boolean).join(" · ");
}

/** A tile's corner marks: its origin unless Composer, then its action; each named for its tooltip. */
export function originMarks(item: Source & Pick<StoreMedia, "action">) {
  const origin = item.origin !== "composer" && origins[item.origin];
  const action = item.action && actions[item.action];
  return [
    ...(origin ? [{ icon: origin.icon, label: originLabel(item) }] : []),
    ...(action ? [{ icon: action.icon, label: action.label }] : []),
  ];
}
