import { lazy, Loading, Show } from "solid-js";

import { asked, asking, setAsking } from "../../../app/new-project";

const ProjectForm = lazy(() => import("./project-form").then((m) => ({ default: m.ProjectForm })));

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
