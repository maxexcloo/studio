import { useQuery } from "@tanstack/react-query";
import { queries } from "studio-web";

import { icons } from "../../ui/icons";
import { visibleSections } from "../../ui/WorkspaceSections";
import { useGroupFeature, useIsAdmin } from "../auth/AccountGate";

// What the owner manages, in groups A–Z: the models and their files, the text that shapes
// prompts, then each person's own records.
export const librarySections = {
  files: {
    label: "Files",
    icon: icons.files,
    admin: true,
    group: "Model Setup",
  },
  loras: {
    label: "LoRAs",
    icon: icons.loras,
    admin: true,
    group: "Model Setup",
  },
  models: {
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
  templates: {
    label: "Templates",
    icon: icons.templates,
    admin: true,
    group: "Prompting",
  },
  people: {
    label: "People",
    icon: icons.character,
    group: "Yours",
  },
  presets: {
    label: "Presets",
    icon: icons.preset,
    group: "Yours",
    initial: true,
  },
};
/**
 * Administrators see the whole Library, Files only while Studio has the downloader; other accounts
 * see only their People and Presets.
 */
export function useLibraryNavigation() {
  const admin = useIsAdmin();
  const people = useGroupFeature("characters");
  const loras = useGroupFeature("loras");
  const downloader = !!useQuery({ ...queries.deployment(), enabled: admin }).data?.downloader;
  const allowed: Record<string, boolean> = { files: downloader, loras, people };
  return {
    admin,
    options: visibleSections(librarySections, admin, (key) => allowed[key] ?? true),
  };
}
