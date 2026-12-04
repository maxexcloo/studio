import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { editsReferences } from "../../../../shared/characters";
import type { MediaKind } from "../../../../shared/media";
import { profileForRun } from "../../../../shared/profiles.ts";
import type { Action } from "../../ui/ActionBar";
import { modelsQuery } from "../generation/GenerationProvider";
import { takesReferences } from "../generation/payload";
import { profileOptions } from "../generation/ProfilePicker";
import { useActionSetting } from "../settings/accountPreferences";
import { referenceProfilePriority } from "./editProfile";

export function useActionProfile(kind: MediaKind) {
  const [saved, select] = useActionSetting(kind === "image" ? "edit-profile" : "animate-profile");
  const models = useQuery(modelsQuery).data;
  const profiles = models?.profiles;
  const options = useMemo(() => {
    const eligible = (profiles || []).filter((profile) => {
      const run = profileForRun(profile, true);
      return (
        profile.kind === kind &&
        run &&
        run.ready !== false &&
        takesReferences(profile) &&
        (kind === "video" || editsReferences(run))
      );
    });
    const priorities = new Map(
      eligible.map((profile) => [profile.id, referenceProfilePriority(profile)]),
    );
    return profileOptions(eligible)
      .flatMap(({ items }) => items)
      .sort((left, right) => priorities.get(left.value)! - priorities.get(right.value)!);
  }, [profiles, kind]);
  const current = options.find((option) => option.value === saved);
  const menu: Action[] = options.length
    ? [
        {
          id: `${kind}-action-profile`,
          label: "Model",
          description: current?.label || "Automatic",
          menu: [
            [
              {
                id: "automatic",
                label: "Automatic",
                selected: !current,
                keepOpen: true,
                onClick: () => select(null),
              },
              ...options.map(({ label, value }) => ({
                id: value,
                label,
                selected: current?.value === value,
                keepOpen: true,
                onClick: () => select(value),
              })),
            ],
          ],
        },
      ]
    : [];
  return { menu, profileId: current?.value, profiles, editModel: models?.defaults?.editModel };
}
