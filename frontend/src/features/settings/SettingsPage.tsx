import type { ReactNode } from "react";

import { AppearanceSettings } from "../../ui/AppearanceMenu";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { useSettingsNavigation } from "./SettingsNavigation";

type Heading = { heading: ReactNode };

// Each section loads as it first opens, so Settings adds little to the page's first load.
const [About] = lazyLoaded(() => import("./AboutStudio").then((m) => m.AboutStudio));
/** Account opens first, so Settings loads it before showing (`preloadSettings`). */
export const [Account, preloadAccount] = lazyLoaded(() =>
  import("./Account").then((m) => m.Account),
);
const [Configuration] = lazyLoaded(() => import("./Configuration").then((m) => m.Configuration));
const [DreamPolicy] = lazyLoaded(() => import("./DreamPolicy").then((m) => m.DreamPolicy));
const [Groups] = lazyLoaded<Heading>(() => import("./GroupsAdmin").then((m) => m.GroupsAdmin));
const [Preferences] = lazyLoaded(() => import("./Preferences").then((m) => m.Preferences));
const [Studio] = lazyLoaded(() => import("./StudioSettings").then((m) => m.StudioSettings));
const [Taste] = lazyLoaded<Heading>(() =>
  import("../taste/TasteProfile").then((m) => m.TasteProfile),
);
const [Users] = lazyLoaded<Heading>(() => import("./UsersAdmin").then((m) => m.UsersAdmin));
const [WhereWorkRuns] = lazyLoaded(() => import("./WhereWorkRuns").then((m) => m.WhereWorkRuns));
const [Workers] = lazyLoaded<Heading>(() =>
  import("./WorkerSettings").then((m) => m.WorkerSettings),
);

export function SettingsPage() {
  const { options } = useSettingsNavigation();
  return (
    <WorkspaceSections
      label="Settings"
      sections={options}
      content={{
        about: <About />,
        account: <Account />,
        appearance: <AppearanceSettings />,
        configuration: <Configuration />,
        "dream-policy": <DreamPolicy />,
        groups: (heading) => <Groups heading={heading} />,
        preferences: <Preferences />,
        shortcuts: <KeyboardShortcuts />,
        studio: <Studio />,
        taste: (heading) => <Taste heading={heading} />,
        users: (heading) => <Users heading={heading} />,
        "where-work-runs": <WhereWorkRuns />,
        workers: (heading) => <Workers heading={heading} />,
      }}
    />
  );
}
