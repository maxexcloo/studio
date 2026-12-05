import { queryOptions } from "@tanstack/react-query";

import type { ImageChangeAction } from "../../../shared/suggestions";
import { api } from "../../api";

/** A fixed assistant option from Library › Templates, in its menu's order. */
export interface AssistantOption {
  id: string;
  label: string;
  /** The brief under the name in its menu. */
  description?: string;
  system?: boolean;
  /** Offered only to accounts with Uncensored Models. */
  uncensored?: boolean;
}
export interface AssistantChangeOption extends AssistantOption {
  actions?: ImageChangeAction[];
  group?: string;
}
interface AssistantStatus {
  available: boolean;
  /** Improve Prompt's styles, then Custom. */
  presets: AssistantOption[];
  /** Animate's themes, then Custom. */
  themes: AssistantOption[];
  /** Fixed AI edits and recreations. */
  changes: AssistantChangeOption[];
  /** Animate's modifiers, enabled accounts only, alphabetically; none to offer when empty. */
  modifiers?: AssistantOption[];
  defaultPreset?: string;
  vision?: boolean;
  loras?: boolean;
  noNegative?: string[];
  /** The account holds Uncensored Models. */
  uncensored?: boolean;
  /** The text models it may pick and the one its writing asks for. */
  models?: string[];
  writingModel?: string;
  defaultTextSide?: "cloud" | "local";
}

/** What the prompt assistant offers this account. */
export const assistantQuery = queryOptions({
  queryKey: ["assistant"],
  queryFn: () => api<AssistantStatus>("/api/assistant"),
});
