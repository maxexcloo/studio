// One form per Library kind. Kinds whose data the backend leaves free fall back to Other Fields.
import { bindingForm } from "./bindings";
import type { KindForm } from "./fields";
import { instructionForm, styleForm } from "./instructions";
import { loraForm, profileForm } from "./loras";
import { modelForm } from "./models";
import { personForm } from "./people";
import { presetForm } from "./presets";

export const FORMS: Record<string, KindForm> = {
  "guide-bindings": bindingForm,
  guides: instructionForm,
  instructions: instructionForm,
  loras: loraForm,
  models: modelForm,
  people: personForm,
  presets: presetForm,
  profiles: profileForm,
  "shared-presets": presetForm,
  styles: styleForm,
  templates: instructionForm,
};

export const formFor = (kind: string): KindForm => FORMS[kind] ?? { keys: [], sections: () => [] };

export type { Data, FormContext, KindForm } from "./fields";
export { merged, otherOf, otherSection, withOther } from "./fields";
