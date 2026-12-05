/** A short menu title and brief, with the complete prompt applied on selection. */
export interface PromptIdea {
  label: string;
  brief?: string;
  prompt: string;
}
/** A suggestion names a change. Studio writes the new prompt when the person chooses it. */
export interface NextStep {
  label: string;
  brief?: string;
  request: string;
  prompt?: string;
}
/** The number of distinct ideas requested for a generated suggestion picker. */
export const maxSuggestions = 10;
/** Maximum length of the line under a suggestion or template name. */
export const maxMenuBrief = 60;
/** A brief within the limit, cut at a word with an ellipsis rather than mid-word. */
export const menuBrief = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= maxMenuBrief) return line;
  const cut = line.slice(0, maxMenuBrief - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,;:.-]+$/, "")}…`;
};
/** Maximum reference images supplied to a composer suggestion. */
export const maxSuggestionReferences = 4;
/** Improve Prompt's general-purpose choices, in menu order. */
export const improveMainPresets = ["enhance", "guide", "structure", "concise", "fix"];
export const isAestheticPreset = (id: string) =>
  id !== "custom" && !improveMainPresets.includes(id);
/** How a requested change is carried out; a composer draft has nothing to upscale. */
export const changeActions = ["edit", "recreate", "animate", "upscale"] as const;
export type ChangeAction = (typeof changeActions)[number];
export const imageChangeActions = ["edit", "recreate"] as const;
export type ImageChangeAction = (typeof imageChangeActions)[number];

/** One of the assistant's fixed options, as Library › Templates edits it. */
export interface PromptStyle {
  id: string;
  /** The menu it belongs to: Improve Prompt, Animate or fixed AI edits. */
  kind: "improve" | "animate" | "change";
  actions?: ImageChangeAction[];
  label: string;
  description: string;
  instruction: string;
  enabled: boolean;
  uncensored?: boolean;
  /** Animate only: applied on top of a chosen theme, never offered as one. */
  modifier?: boolean;
}

export type ChangeRequest = string | { templateId: string };
/** A change asked for in plain words: the action the text model chose, with its prompt. */
export interface Change extends NextStep {
  action: ChangeAction;
  prompt: string;
  /** What changed and why, in a sentence or two for the person. */
  summary?: string;
}
export type ResultSuggestionMenus = Record<"viewer" | ImageChangeAction | "animate", NextStep[]>;
/** `POST /api/suggestions`: none, with the reason, where the account or the text model can't. */
export type Suggestions<T = PromptIdea> =
  | { suggestions: T[]; reason?: undefined; notice?: string; resultMenus?: ResultSuggestionMenus }
  | { suggestions: []; reason: string; notice?: undefined; resultMenus?: undefined };

export type ImageInspection =
  | { status: "issue"; issue: string }
  | { status: "clear" }
  | { status: "unavailable"; reason: string };

export const reportPromptRequest = (issue: string) =>
  `Rewrite the prompt to fix this issue, keeping everything else: ${issue}`;
