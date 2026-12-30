// New Project opened from pictures, a moodboard or a chat, with its brief written from them.
import { createSignal } from "solid-js";

import type { DreamProject, DreamProjectInput } from "../../api/types.gen";

/** What a brief is written as; its name and styles come with it where what it is read from gives them. */
export type Written = { description: string; name?: string; styles?: string; loras?: string[] };

export type NewProject = {
  draft: DreamProjectInput;
  /** Writes the brief as the form opens, falling back to the draft's own. */
  write?: () => Promise<Written>;
  onCreated?: (p: DreamProject) => void;
};

export const [asked, setAsked] = createSignal<NewProject>();
export const [asking, setAsking] = createSignal(false);
export const openNewProject = (from: NewProject) => {
  setAsked(from);
  setAsking(true);
};

/** A draft holding only a name and brief, for `openNewProject`. */
export const plainDraft = (name = "", description = ""): DreamProjectInput => ({
  name,
  brief: { description },
  constraints: {},
  enabled: true,
});
