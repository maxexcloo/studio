import { icons } from "../../ui/icons";
import { WorkspaceSectionSelect, visibleSections } from "../../ui/WorkspaceSections";
import { useGroupFeature, useIsAdmin } from "../auth/AccountGate";

export const librarySections = {
  files: {
    label: "Files",
    icon: icons.files,
    admin: true,
    group: "Model Setup",
  },
  imports: {
    label: "Imports",
    icon: icons.import,
    admin: true,
    group: "Model Setup",
  },
  loras: {
    label: "LoRAs",
    icon: icons.loras,
    admin: true,
    group: "Model Setup",
  },
  profiles: {
    label: "Models",
    icon: icons.profile,
    admin: true,
    group: "Model Setup",
  },
  guides: {
    label: "Guides",
    icon: icons.guide,
    admin: true,
    group: "Prompting",
  },
  instructions: {
    label: "Instructions",
    icon: icons.writing,
    admin: true,
    group: "Prompting",
  },
  presets: {
    label: "Presets",
    icon: icons.preset,
    group: "Prompting",
    initial: true,
  },
  templates: {
    label: "Templates",
    icon: icons.templates,
    admin: true,
    group: "Prompting",
  },
  characters: {
    label: "People",
    icon: icons.character,
    group: "Yours",
  },
};
/** Administrators see the whole Library; other accounts only their Presets and People. */
export function useLibraryNavigation() {
  const admin = useIsAdmin();
  const characters = useGroupFeature("characters");
  return {
    admin,
    options: visibleSections(librarySections, admin, (key) => characters || key !== "characters"),
  };
}

export function LibraryTitle() {
  const { options } = useLibraryNavigation();
  return <WorkspaceSectionSelect label="Library" sections={options} />;
}
