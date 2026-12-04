import { Switch } from "@mantine/core";

import type { Flag } from "../../../../shared/deployment";
import { SettingRow } from "../../ui/SettingRows";
import { lockedNote } from "./deployment";

export function DeploymentFlagRow({
  flag,
  onChange,
}: {
  flag: Flag;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingRow label={flag.label} description={flag.description + lockedNote(flag)}>
      <Switch
        aria-label={flag.label}
        checked={flag.value}
        disabled={flag.locked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </SettingRow>
  );
}
