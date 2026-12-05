import { useDisclosure } from "@mantine/hooks";
import { useEffect } from "react";

import { AppearanceControls } from "../../ui/AppearanceMenu";
import { lazyLoaded } from "../../ui/lazyLoaded";
import { WorkspaceSections } from "../../ui/WorkspaceSections";
import { DreamPreferences } from "../dream/DreamSettings";
import { dreamQuery, keepRatesQuery } from "../dream/queries";
import { LearntTaste } from "../taste/LearntTaste";
import { tasteQuery } from "../taste/queries";
import { TasteProfile } from "../taste/TasteProfile";
import { AboutStudio } from "./AboutStudio";
import { preferencesQuery } from "./accountPreferences";
import { accountAdminQuery, ownAccountQuery } from "./accounts";
import { deploymentQuery } from "./deployment";
import { DreamAdministration } from "./DreamAdministration";
import { GroupsAdmin } from "./GroupsAdmin";
import { KeyboardShortcuts } from "./KeyboardShortcuts";
import { OwnAccount } from "./OwnAccount";
import { Preferences } from "./Preferences";
import { useSettingsNavigation } from "./SettingsNavigation";
import { StudioSettings } from "./StudioSettings";
import { UnfinishedItems } from "./UnfinishedItems";
import { UsageStatistics, usageStatisticsQuery } from "./UsageStatistics";
import { UsersAdmin } from "./UsersAdmin";
import { WhereWorkRuns } from "./WhereWorkRuns";

const [WorkerSettings, preloadWorkers] = lazyLoaded(() =>
  import("./WorkerSettings").then((module) => module.WorkerSettings),
);

export function SettingsPage() {
  const { admin, options } = useSettingsNavigation();
  const [unfinishedOpen, unfinished] = useDisclosure();
  useEffect(() => {
    if (admin) void preloadWorkers();
  }, [admin]);
  return (
    <>
      <WorkspaceSections
        label="Settings"
        sections={options}
        queries={{
          account: [ownAccountQuery],
          dream: [dreamQuery],
          "learnt-taste": [tasteQuery, keepRatesQuery],
          "dream-policy": [deploymentQuery],
          groups: [accountAdminQuery],
          preferences: [preferencesQuery],
          studio: [deploymentQuery],
          taste: [tasteQuery, preferencesQuery],
          users: [accountAdminQuery],
          "usage-statistics": [usageStatisticsQuery],
          "where-work-runs": [deploymentQuery],
        }}
        content={{
          account: <OwnAccount />,
          appearance: <AppearanceControls />,
          preferences: <Preferences />,
          "where-work-runs": <WhereWorkRuns />,
          dream: <DreamPreferences />,
          taste: (heading) => <TasteProfile heading={heading} />,
          "learnt-taste": (heading) => <LearntTaste heading={heading} />,
          "dream-policy": <DreamAdministration />,
          groups: (heading) => <GroupsAdmin heading={heading} />,
          studio: <StudioSettings />,
          users: (heading) => <UsersAdmin heading={heading} />,
          "usage-statistics": (heading) => <UsageStatistics heading={heading} />,
          workers: (heading) => (
            <WorkerSettings heading={heading} onOpenUnfinished={unfinished.open} />
          ),
          shortcuts: <KeyboardShortcuts />,
          about: <AboutStudio />,
        }}
      />
      {admin && <UnfinishedItems opened={unfinishedOpen} onClose={unfinished.close} />}
    </>
  );
}
