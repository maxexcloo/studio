import { lazy, Loading, Show } from "solid-js";

import { asked, asking, setAsking } from "../../../app/openers/new-project";

const ProjectForm = lazy(() => import("./project-form").then((m) => ({ default: m.ProjectForm })));

/** Mounted once by the shell, so it outlives the menu or sheet that opened it. */
export const NewProjectForm = () => (
  <Loading fallback={null}>
    {/* Each has a form of its own, so one still being created doesn't change or close the next. */}
    <Show when={asked()} keyed>
      {(from) => (
        <ProjectForm
          project={asking() ? from.draft : undefined}
          write={from.write}
          onClose={() => asked() === from && setAsking(false)}
          onCreated={from.onCreated}
        />
      )}
    </Show>
  </Loading>
);
