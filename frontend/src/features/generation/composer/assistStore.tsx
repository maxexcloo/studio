// What the prompt assistant left standing in the draft: a proposal (an asked-for change written
// into the prompt) or a picked idea, each undoable while the prompt still holds it. One store, so
// the compact and full composer show the same label and Undo.
import { Button, Group, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useSyncExternalStore } from "react";
import type { JSONValue } from "studio-web/types";

import { changeSummary } from "../changeSummary";
import { type Draft, getDraft, setDraft, type Settings } from "./draft";

export type Standing = {
  /** "proposal" shows its action badge and summary; "idea" its label. */
  type: "idea" | "proposal";
  /** The action badge (Edit, Generate, Animate) of a proposal. */
  badge?: string;
  label: string;
  /** The prompt it wrote, so editing the text ends it. */
  prompt: string;
  /** The draft it replaced, for Undo. */
  before: Draft;
};

let standing: Standing | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function setStanding(next: Standing | null) {
  standing = next;
  for (const listener of listeners) listener();
}

/** The proposal or idea while the prompt still holds what it wrote. */
export function useStanding(prompt: string) {
  const current = useSyncExternalStore(subscribe, () => standing);
  return current && current.prompt === prompt && current.before.kind === getDraft().kind
    ? current
    : null;
}

/** Puts back the draft a proposal or idea replaced, keeping the prompt's typed text for Undo. */
export function undoStanding() {
  if (standing) setDraft(standing.before);
  setStanding(null);
}

const settingKeys = new Set([
  "guidance_scale",
  "negative_prompt",
  "num_inference_steps",
  "sampler",
  "seed",
]);

/**
 * Writes an asked-for change into the draft as a proposal under `badge`, the action that will
 * carry it out, noting settings the composer can't change.
 */
export function applyProposal(
  patch: Record<string, JSONValue>,
  ignored: string[] | undefined,
  before: Draft,
  badge: string,
) {
  const { prompt: written, ...fields } = patch;
  const settings = Object.fromEntries(
    Object.entries(fields).filter(([key]) => settingKeys.has(key)),
  );
  const skipped = [
    ...(ignored ?? []),
    ...Object.keys(fields).filter((key) => !settingKeys.has(key)),
  ];
  if (skipped.length) notifications.show({ message: `Not changed: ${skipped.join(", ")}` });
  if (typeof written !== "string" && !Object.keys(settings).length)
    return void notifications.show({ message: "Nothing to change for that request." });
  const next = typeof written === "string" && written.trim() ? written : getDraft().prompt;
  setDraft((draft) => ({
    ...draft,
    prompt: next,
    settings: { ...draft.settings, ...(settings as Partial<Settings>) },
  }));
  setStanding({
    badge,
    before,
    label: changeSummary(before.prompt, next, 160) || "Changed the prompt",
    prompt: next,
    type: "proposal",
  });
}

/**
 * Applies an assistant result with a timed notification offering Undo, which restores only the
 * fields still holding what it applied.
 */
export function applyWithUndo(message: string, patch: (draft: Draft) => Draft) {
  const before = getDraft();
  const after = patch(before);
  setDraft(after);
  const id = notifications.show({
    autoClose: 10000,
    message: (
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm">{message}</Text>
        <Button
          data-composer-layer
          size="compact-sm"
          variant="subtle"
          onClick={() => {
            notifications.hide(id);
            setDraft((current) => {
              if (current.kind !== before.kind) return current;
              const negative = (draft: Draft) => draft.settings.negative_prompt;
              return {
                ...current,
                ...(current.prompt === after.prompt && { prompt: before.prompt }),
                ...(negative(current) === negative(after) && {
                  settings: { ...current.settings, negative_prompt: negative(before) },
                }),
                loras: current.loras.filter(
                  (lora) =>
                    before.loras.some((prior) => prior.name === lora.name) ||
                    !after.loras.some((added) => added.name === lora.name),
                ),
              };
            });
          }}
        >
          Undo
        </Button>
      </Group>
    ),
  });
}

/** "1. A fox…\n2. …" or paragraphs, as separate prompts without their numbering. */
export function splitIdeas(text: string) {
  const lines = text
    .split(/\n+/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/^\*\*(.+?)\*\*:?\s*/, "$1: ")
        .trim(),
    )
    .filter((line) => line.length > 12);
  return lines.length ? lines.slice(0, 10) : [text.trim()].filter(Boolean);
}

/** An idea's short label: its words up to the first colon, else its first few words. */
export const ideaLabel = (idea: string) => {
  const [head, rest] = idea.split(/:\s+/, 2);
  if (rest && head!.length <= 60) return head!;
  const words = idea.split(/\s+/);
  return words.length > 8 ? `${words.slice(0, 8).join(" ")}…` : idea;
};
