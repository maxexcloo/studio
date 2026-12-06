import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { FilesSection } from "./FilesSection";
import { GuidesSection } from "./GuidesSection";
import { InstructionsSection } from "./InstructionsSection";
import { useLibraryNavigation } from "./LibraryNavigation";
import { LorasSection } from "./LorasSection";
import { ModelsSection } from "./ModelsSection";
import { PeopleSection } from "./PeopleSection";
import { PresetsSection } from "./PresetsSection";
import { TemplatesSection } from "./TemplatesSection";

/** Library: its sections in the shared workspace, each mounted on first visit. */
export function LibraryPage() {
  const { options } = useLibraryNavigation();
  return (
    <WorkspaceSections
      label="Library"
      sections={options}
      content={{
        characters: (heading) => <PeopleSection heading={heading} />,
        files: (heading) => <FilesSection heading={heading} />,
        guides: (heading) => <GuidesSection heading={heading} />,
        instructions: (heading) => <InstructionsSection heading={heading} />,
        loras: (heading) => <LorasSection heading={heading} />,
        presets: (heading) => <PresetsSection heading={heading} />,
        profiles: (heading) => <ModelsSection heading={heading} />,
        templates: (heading) => <TemplatesSection heading={heading} />,
      }}
    />
  );
}
