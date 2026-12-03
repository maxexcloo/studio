import { useDisclosure } from "@mantine/hooks";

import { lazyLoaded } from "../../ui/lazyLoaded";
import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { DreamPreferences } from "../dream/DreamSettings";
import { dreamQuery } from "../dream/queries";
import { TasteProfile, tasteQuery } from "../taste/TasteProfile";
import { AboutStudio } from "./AboutStudio";
import { preferencesQuery } from "./accountPreferences";
import { accountAdminQuery, ownAccountQuery } from "./accounts";
import { deploymentQuery } from "./deployment";
import { DreamAdministration } from "./DreamAdministration";
import { GroupsAdmin } from "./GroupsAdmin";
import { OwnAccount } from "./OwnAccount";
import { Preferences } from "./Preferences";
import { useSettingsNavigation } from "./SettingsNavigation";
import { StudioSettings } from "./StudioSettings";
import { UnfinishedItems } from "./UnfinishedItems";
import { UsersAdmin } from "./UsersAdmin";
import { WhereWorkRuns } from "./WhereWorkRuns";

const [WorkerSettings] = lazyLoaded(() =>
  import("./WorkerSettings").then((module) => module.WorkerSettings),
);

export function SettingsPage() {
  const { admin, options } = useSettingsNavigation();
  const [unfinishedOpen, unfinished] = useDisclosure();
  return (
    <>
      <WorkspaceSections
        label="Settings"
        sections={options}
        queries={{
          account: [ownAccountQuery],
          dream: [dreamQuery],
          "dream-policy": [deploymentQuery],
          groups: [accountAdminQuery],
          preferences: [preferencesQuery],
          studio: [deploymentQuery],
          taste: [tasteQuery, preferencesQuery],
          users: [accountAdminQuery],
          "where-work-runs": [deploymentQuery],
        }}
        content={{
          account: <OwnAccount />,
          preferences: <Preferences />,
          "where-work-runs": <WhereWorkRuns />,
          dream: <DreamPreferences />,
          taste: (heading) => <TasteProfile heading={heading} />,
          "dream-policy": <DreamAdministration />,
          groups: (heading) => <GroupsAdmin heading={heading} />,
          studio: <StudioSettings />,
          users: (heading) => <UsersAdmin heading={heading} />,
          workers: (heading) => (
            <WorkerSettings heading={heading} onOpenUnfinished={unfinished.open} />
          ),
          about: <AboutStudio />,
        }}
      />
      {admin && <UnfinishedItems opened={unfinishedOpen} onClose={unfinished.close} />}
    </>
  );
}
