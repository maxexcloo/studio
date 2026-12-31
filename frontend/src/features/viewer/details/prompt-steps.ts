// How a prompt's history reads: each step's name, who made it, and the words it began with.
import type { StorePromptStep, StorePromptStepKind } from "../../../api/types.gen";

const NAMES: Record<StorePromptStepKind, string> = {
  adapted: "Adapted",
  asked: "Asked For",
  changed: "Changed",
  characters: "Characters Filled In",
  chat: "Chat",
  defaults: "Model Defaults Added",
  dream: "Dream",
  edited: "Changed by Hand",
  enhanced: "Enhanced",
  fixed: "Fixed",
  guide: "Guide Followed",
  idea: "Idea",
  iterate: "Iterate",
  loras: "LoRA Negatives Added",
  mcp: "MCP",
  negative: "Negative Written",
  parts: "Parts Written",
  reworded: "Reworded",
  sent: "Sent",
  skipped: "Skipped",
  switched: "Switched Model",
  taste: "Taste Followed",
  template: "Template",
  triggers: "Trigger Words Added",
  typed: "Typed",
  varied: "Varied",
  written: "Written",
};

/** A step with the words before it, which its own are shown against. */
export type Shown = {
  step: StorePromptStep;
  name: string;
  /** Which guide, change, template, LoRAs or characters, or why the model switched. */
  detail?: string;
  /** Whether its prompt, or its negative prompt, differs from the one before; the first step's always do. */
  prompt: boolean;
  negative: boolean;
  /** Whether its prompt is new words rather than a change to those before, so it shows whole. */
  anew: boolean;
  before: { prompt: string; negative: string };
};

export const promptSteps = (steps: StorePromptStep[]): Shown[] =>
  steps.map((step, i) => {
    const was = steps[i - 1];
    const before = { prompt: was?.prompt ?? "", negative: was?.negative ?? "" };
    return {
      step,
      detail:
        step.step === "enhanced" && step.detail ? `Guide Followed: ${step.detail}` : step.detail,
      name: [NAMES[step.step], step.modelName].filter(Boolean).join(" · "),
      prompt: (step.prompt ?? "") !== before.prompt,
      negative: (step.negative ?? "") !== before.negative,
      anew: !was || step.step === "idea" || step.step === "written",
      before,
    };
  });
