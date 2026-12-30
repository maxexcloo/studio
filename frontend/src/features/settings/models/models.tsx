import { Show } from "solid-js";

import type { StoreDraftMode } from "../../../api/types.gen";
import { useMe, usePreferences, useSavePreferences } from "../../../queries/account/settings";
import { Select } from "../../../ui/fields/select";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { AccountRows } from "./default-rows";

const DRAFT_MINS: Array<{ value: string; label: string; description: string }> = [
  { value: "0", label: "Off", description: "Runs use full size." },
  { value: "10", label: "10 Images", description: "Draft 10+ image runs at ~1K." },
  { value: "20", label: "20 Images", description: "Draft 20+ image runs at ~1K." },
  { value: "40", label: "40 Images", description: "Draft 40+ image runs at ~1K." },
  { value: "80", label: "80 Images", description: "Draft 80+ image runs at ~1K." },
];

const DRAFT_UPGRADES: Array<{ value: StoreDraftMode; label: string; description: string }> = [
  { value: "off", label: "Off", description: "Liked drafts stay at ~1K." },
  { value: "upscale", label: "Upscale Liked", description: "Upscale liked drafts." },
  { value: "remake", label: "Native Remake", description: "Remake drafts at full size." },
];

/** Models: what this account's new work starts with, over Studio's in Administration › Models. */
export default function Models() {
  const me = useMe();
  const preferences = usePreferences();
  const savePreferences = useSavePreferences();
  const draftMin = () => preferences.data?.draftBulkMin ?? 0;
  const draftUpgrade = (): StoreDraftMode => preferences.data?.draftBulkImages ?? "off";
  return (
    <>
      <Group>
        <AccountRows
          own
          uncensored={!!me.data?.access.features?.uncensoredModels}
          value={preferences.data ?? {}}
          onChange={(patch) => savePreferences.mutate(patch)}
          afterImages={
            <>
              <Row
                label="Images Bulk Draft"
                hint="Runs batches this big at ~1K."
                stack
                onDefault={
                  draftMin() > 0 ? () => savePreferences.mutate({ draftBulkMin: 0 }) : undefined
                }
              >
                <Select
                  hideLabel
                  label="Images Bulk Draft"
                  value={String(draftMin())}
                  options={DRAFT_MINS}
                  onChange={(v) => savePreferences.mutate({ draftBulkMin: Number(v) })}
                />
              </Row>
              <Show when={draftMin() > 0}>
                <Row
                  label="Images Bulk Draft Upgrade"
                  hint="How a liked bulk draft is upgraded to higher resolution."
                  stack
                  onDefault={
                    draftUpgrade() !== "off"
                      ? () => savePreferences.mutate({ draftBulkImages: "off" })
                      : undefined
                  }
                >
                  <Select
                    hideLabel
                    label="Images Bulk Draft Upgrade"
                    value={draftUpgrade()}
                    options={DRAFT_UPGRADES}
                    onChange={(v) =>
                      savePreferences.mutate({ draftBulkImages: v as StoreDraftMode })
                    }
                  />
                </Row>
              </Show>
            </>
          }
        />
      </Group>
    </>
  );
}
