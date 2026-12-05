// Loads the web form rows (web/form-base.tsx) with the first form shown, so their controls stay
// out of the bundle every page loads up front.
import { lazy, Suspense } from "react";

import type { FormViewProps } from "./types";

const load = () => import("./web/form-base");
const BaseFormView = lazy(() => load().then((module) => ({ default: module.FormView })));
const BaseSections = lazy(() => load().then((module) => ({ default: module.Sections })));

export function FormView(props: FormViewProps) {
  return (
    <Suspense>
      <BaseFormView {...props} />
    </Suspense>
  );
}

export function Sections(props: FormViewProps) {
  return (
    <Suspense>
      <BaseSections {...props} />
    </Suspense>
  );
}
