import { Show } from "solid-js";

import type { StoreAdminAccount } from "../../../api/types.gen";
import { desktop } from "../../../lib/viewport";
import { useAccountPreferences } from "../../../queries/admin";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Modal } from "../../../ui/modal";
import { SwitchRow } from "../../../ui/switch";
import { TastePreferences } from "../../taste/preferences";
import { DefaultsGroup } from "./default-rows";

/** What an administrator sets for one person, with the components of their own Settings; each change saves at once. */
export function PersonSettings(props: {
  open: boolean;
  account: StoreAdminAccount;
  onClose: () => void;
}) {
  const me = useMe();
  const { dream, saveTaste, saveWork, setDream, taste, work } = useAccountPreferences(
    () => props.account.id,
    { dream: hasPlugin(me, "dream"), taste: hasPlugin(me, "taste") },
  );
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onClose}
      title={`${props.account.name}'s Settings`}
      size="xl"
    >
      {/* Desktop sets Defaults beside Dream and Taste, so the dialog fits the window without a long scroll. */}
      <div class={desktop() ? "grid grid-cols-2 items-start gap-4" : "space-y-4"}>
        <Show when={work.data}>
          {(value) => (
            <DefaultsGroup
              title="Generation"
              models
              value={value()}
              onChange={(patch) => saveWork.mutate(patch)}
            />
          )}
        </Show>
        <div class="space-y-4">
          <Show when={dream.data}>
            {(state) => (
              <Group title="Dream">
                <SwitchRow
                  label="Dream"
                  hint="Make new media from this person's taste."
                  checked={!state().paused}
                  onChange={(on) => setDream.mutate(on)}
                />
              </Group>
            )}
          </Show>
          <Show when={taste.data}>
            {(value) => (
              <TastePreferences
                prefs={value().preferences}
                onSave={(patch) => saveTaste.mutate(patch)}
              />
            )}
          </Show>
        </div>
      </div>
    </Modal>
  );
}
