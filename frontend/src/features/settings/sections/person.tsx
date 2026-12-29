import { Show } from "solid-js";

import type { StoreAdminAccount } from "../../../api/types.gen";
import { useAccountPreferences } from "../../../queries/admin";
import { hasPlugin, useMe } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Modal } from "../../../ui/modal";
import { SwitchRow } from "../../../ui/switch";
import { TastePreferences } from "../../taste/preferences";
import { DefaultsGroup, UncensoredGroup } from "./default-rows";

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
              <>
                <DefaultsGroup
                  title="Generation"
                  value={value()}
                  onChange={(patch) => saveWork.mutate(patch)}
                />
                <Show when={value().uncensored}>
                  <UncensoredGroup
                    account
                    value={value()}
                    onChange={(patch) => saveWork.mutate(patch)}
                  />
                </Show>
              </>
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
