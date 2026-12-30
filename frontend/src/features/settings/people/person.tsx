import { Show } from "solid-js";

import type { StoreAdminAccount } from "../../../api/types.gen";
import { useAccountPreferences } from "../../../queries/admin";
import { hasPlugin, useMe } from "../../../queries/settings";
import { SwitchRow } from "../../../ui/fields/switch";
import { Modal } from "../../../ui/layers/modal";
import { Group } from "../../../ui/rows/group";
import { TastePreferences } from "../../taste/preferences";
import { DefaultsGroup } from "../models/default-rows";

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
      onOpenChange={(open) => !open && props.onClose()}
      title={`${props.account.name}'s Settings`}
      size="xl"
    >
      {/* Likes sit beside Dislikes on desktop, so the dialog fits the window without a long scroll. */}
      <div class="grid items-start gap-4 md:grid-cols-2">
        <div class="space-y-4 md:col-span-2">
          <Show when={dream.data}>
            {(state) => (
              <Group>
                <SwitchRow
                  label="Dream"
                  hint={`Makes new cards from this person's projects${hasPlugin(me, "taste") ? " and taste" : ""}.`}
                  checked={!state().paused}
                  onChange={(on) => setDream.mutate(on)}
                />
              </Group>
            )}
          </Show>
          <Show when={work.data}>
            {(value) => (
              <DefaultsGroup
                title="Models"
                value={value()}
                uncensored={value().uncensored}
                onChange={(patch) => saveWork.mutate(patch)}
              />
            )}
          </Show>
        </div>
        <Show when={taste.data}>
          {(value) => (
            <TastePreferences
              prefs={value().preferences}
              onSave={(patch) => saveTaste.mutate(patch)}
            />
          )}
        </Show>
      </div>
    </Modal>
  );
}
