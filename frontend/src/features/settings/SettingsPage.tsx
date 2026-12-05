import type { ReactNode } from "react";

import { AppearanceSettings } from "../../ui/AppearanceMenu";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { PortingState } from "../../ui/Porting";
import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { useSettingsNavigation } from "./SettingsNavigation";

type Heading = { heading: ReactNode };

// Each section loads as it first opens, so Settings adds little to the page's first load.
const [About] = lazyLoaded(() => import("./AboutStudio").then((m) => m.AboutStudio));
const [Account] = lazyLoaded(() => import("./Account").then((m) => m.Account));
const [Dream] = lazyLoaded(() => import("./DreamPreferences").then((m) => m.DreamPreferences));
const [Learnt] = lazyLoaded<Heading>(() =>
  import("../taste/LearntTaste").then((m) => m.LearntTaste),
);
const [Preferences] = lazyLoaded(() => import("./Preferences").then((m) => m.Preferences));
const [Taste] = lazyLoaded(() => import("../taste/TasteProfile").then((m) => m.TasteProfile));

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
        dream: <Dream />,
        "dream-policy": <PortingState name="Dream Policy" />,
        groups: <PortingState name="Groups" />,
        "learnt-taste": (heading) => <Learnt heading={heading} />,
        preferences: <Preferences />,
        shortcuts: <KeyboardShortcuts />,
        studio: <PortingState name="Studio" />,
        taste: <Taste />,
        "usage-statistics": <PortingState name="Usage Statistics" />,
        users: <PortingState name="Users" />,
        "where-work-runs": <PortingState name="Where Work Runs" />,
        workers: <PortingState name="Workers" />,
      }}
    />
  );
}
