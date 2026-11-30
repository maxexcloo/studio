import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";

import { icons } from "../../ui/icons";
import { WorkspaceSectionSelect, visibleSections } from "../../ui/WorkspaceSections";
import { useGroupFeature, useIsAdmin } from "../auth/AccountGate";
import { cardInboxQuery } from "./queries";

// Inbox leads Personal, with Presets the default section when nothing is requested.
export const librarySections = {
  inbox: {
    label: "Inbox",
    description: "Review suggested characters, outfits and scenes from your generated images.",
    icon: icons.inbox,
    group: "Personal",
  },
  presets: {
    label: "Presets",
    description: "Open a saved prompt or set of generation settings in Composer.",
    icon: icons.preset,
    group: "Personal",
    initial: true,
  },
  cards: {
    label: "Cards",
    description: "Reuse characters, outfits and scenes in Composer.",
    icon: icons.character,
    group: "Personal",
  },
  // Imports come first: they bring in what Files, LoRAs and Models then manage.
  imports: {
    label: "Imports",
    description: "Import shared models, LoRAs and recipes from Civitai, Hugging Face or images.",
    icon: icons.import,
    admin: true,
    group: "Model Setup",
  },
  files: {
    label: "Files",
    description:
      "Manage the shared checkpoints, diffusion models, text encoders and VAEs that models use.",
    icon: icons.files,
    admin: true,
    group: "Model Setup",
  },
  loras: {
    label: "LoRAs",
    description: "Manage the shared style and subject adapters offered in Composer.",
    icon: icons.loras,
    admin: true,
    group: "Model Setup",
  },
  profiles: {
    label: "Models",
    description: "Manage the shared models and their workflows. Every saved version is kept.",
    icon: icons.profile,
    admin: true,
    group: "Model Setup",
  },
  guides: {
    label: "Guides",
    description:
      "Manage the prompting guides models and families use. Every saved version is kept.",
    icon: icons.guide,
    admin: true,
    group: "Prompting",
  },
  instructions: {
    label: "Instructions",
    description:
      "Manage the instructions Studio uses for each workflow. Every saved version is kept.",
    icon: icons.writing,
    admin: true,
    group: "Prompting",
  },
  templates: {
    label: "Templates",
    description: "Manage the templates offered by Animate, Edit, Recreate and Improve Prompt.",
    icon: icons.templates,
    admin: true,
    group: "Prompting",
  },
};
/** Administrators see the whole Library; other accounts only their Presets and cards. */
export function useLibraryNavigation() {
  const admin = useIsAdmin();
  const characters = useGroupFeature("characters");
  const { hash } = useLocation();
  const inbox = useQuery({ ...cardInboxQuery, enabled: characters, refetchOnMount: "always" });
  const showInbox = hash === "#inbox" || !inbox.isSuccess || inbox.data.hasPendingSuggestions;
  return {
    admin,
    options: visibleSections(librarySections, admin, (key) =>
      key === "inbox" ? characters && showInbox : key !== "cards" || characters,
    ),
  };
}
export function LibraryTitle() {
  const { options } = useLibraryNavigation();
  return <WorkspaceSectionSelect label="Library" sections={options} />;
}
