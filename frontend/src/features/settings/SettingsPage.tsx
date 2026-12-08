import type { ReactNode } from "react";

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
const [Appearance] = lazyLoaded(() => import("./Appearance").then((m) => m.Appearance));
const [Configuration] = lazyLoaded(() => import("./Configuration").then((m) => m.Configuration));
const [Defaults] = lazyLoaded(() => import("./Defaults").then((m) => m.Defaults));
const [DreamPolicy] = lazyLoaded(() => import("./DreamPolicy").then((m) => m.DreamPolicy));
const [Groups] = lazyLoaded<Heading>(() => import("./GroupsAdmin").then((m) => m.GroupsAdmin));
const [Notifications] = lazyLoaded(() => import("./Notifications").then((m) => m.Notifications));
const [Taste] = lazyLoaded<Heading>(() =>
  import("../taste/TasteProfile").then((m) => m.TasteProfile),
);
const [Usage] = lazyLoaded(() => import("./Usage").then((m) => m.Usage));
const [Users] = lazyLoaded<Heading>(() => import("./UsersAdmin").then((m) => m.UsersAdmin));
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
        appearance: <Appearance />,
        configuration: <Configuration />,
        defaults: <Defaults />,
        "dream-policy": <DreamPolicy />,
        groups: (heading) => <Groups heading={heading} />,
        notifications: <Notifications />,
        shortcuts: <KeyboardShortcuts />,
        taste: (heading) => <Taste heading={heading} />,
        usage: <Usage />,
        users: (heading) => <Users heading={heading} />,
        workers: (heading) => <Workers heading={heading} />,
      }}
    />
  );
}
