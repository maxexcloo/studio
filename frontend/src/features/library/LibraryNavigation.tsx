import { cardKinds } from "../../../../shared/characters";
import { icons } from "../../ui/icons";
import { WorkspaceSectionSelect, visibleSections } from "../../ui/WorkspaceSections";
import { useGroupFeature, useIsAdmin } from "../auth/AccountGate";

export const librarySections = {
  inbox: {
    label: "Inbox",
    icon: icons.inbox,
    group: "Cards",
  },
  characters: {
    label: "Characters",
    icon: icons.character,
    group: "Cards",
  },
  outfits: {
    label: "Outfits",
    icon: icons.outfit,
    group: "Cards",
  },
  scenes: {
    label: "Scenes",
    icon: icons.scene,
    group: "Cards",
  },
  // Imports come first: they bring in what Files, LoRAs and Models then manage.
  imports: {
    label: "Imports",
    icon: icons.import,
    admin: true,
    group: "Model Setup",
  },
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
};
/** Administrators see the whole Library; other accounts only their Presets and cards. */
export function useLibraryNavigation() {
  const admin = useIsAdmin();
  const characters = useGroupFeature("characters");
  return {
    admin,
    options: visibleSections(
      librarySections,
      admin,
      (key) => characters || librarySections[key].group !== "Cards",
    ),
  };
}

/** Older Library links and the saved section used one hash for all three card types. */
export function libraryCardsRedirect(search: string) {
  const params = new URLSearchParams(search);
  const kind = params.get("card");
  params.delete("card");
  return {
    hash: `#${kind && Object.hasOwn(cardKinds, kind) ? kind : "characters"}`,
    search: params.toString(),
  };
}

export function LibraryTitle() {
  const { options } = useLibraryNavigation();
  return <WorkspaceSectionSelect label="Library" sections={options} />;
}
