import { lazy, Loading } from "solid-js";

import { asked, setAsked } from "../../../app/openers/new-project";
import { EachOpening } from "../../../ui/layers/opening";

const ProjectForm = lazy(() => import("./project-form").then((m) => ({ default: m.ProjectForm })));

/** Mounted once by the shell, so it outlives the menu or sheet that opened it. */
export const NewProjectForm = () => (
  <Loading fallback={null}>
    <EachOpening of={asked()} onClose={() => setAsked(undefined)}>
      {(from, opening) => (
        <ProjectForm
          {...opening}
          project={from.draft}
          write={from.write}
          onCreated={from.onCreated}
        />
      )}
    </EachOpening>
  </Loading>
);
