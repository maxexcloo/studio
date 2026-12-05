import { AppearanceSettings } from "../../ui/AppearanceMenu";
import { PortingState } from "../../ui/Porting";
import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { useSettingsNavigation } from "./SettingsNavigation";

// Sections still to be ported show their place until they move onto studio-web.
const porting = [
  "about",
  "account",
  "dream",
  "dream-policy",
  "groups",
  "learnt-taste",
  "preferences",
  "studio",
  "taste",
  "usage-statistics",
  "users",
  "where-work-runs",
  "workers",
] as const;

export function SettingsPage() {
  const { options } = useSettingsNavigation();
  const labels = new Map(options.map((option) => [option.value, option.label]));
  return (
    <WorkspaceSections
      label="Settings"
      sections={options}
      queries={{}}
      content={{
        ...Object.fromEntries(
          porting.map((id) => [
            id,
            <PortingState key={id} name={labels.get(id) ?? "This section"} />,
          ]),
        ),
        appearance: <AppearanceSettings />,
        shortcuts: <KeyboardShortcuts />,
      }}
    />
  );
}
