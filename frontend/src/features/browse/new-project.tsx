// New Project opened from pictures, a moodboard or a chat, with its brief written from them.
import { createSignal, lazy, Loading, Show } from "solid-js";

import type { DreamProject, DreamProjectInput } from "../../api/types.gen";

const ProjectForm = lazy(() =>
  import("../dream/project-form").then((m) => ({ default: m.ProjectForm })),
);

/** What a brief is written as; its name and styles come with it where what it is read from gives them. */
export type Written = { description: string; name?: string; styles?: string; loras?: string[] };

export type NewProject = {
  draft: DreamProjectInput;
  /** Writes the brief as the form opens, falling back to the draft's own. */
  write?: () => Promise<Written>;
  onCreated: (p: DreamProject) => void;
};

const [asked, setAsked] = createSignal<NewProject>();
const [asking, setAsking] = createSignal(false);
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

/** Mounted once by the shell, so it outlives the menu or sheet that opened it. */
export const NewProjectForm = () => (
  <Loading fallback={null}>
    <Show when={asked()}>
      {(from) => (
        <ProjectForm
          project={asking() ? from().draft : undefined}
          write={from().write}
          onClose={() => setAsking(false)}
          onCreated={from().onCreated}
        />
      )}
    </Show>
  </Loading>
);
