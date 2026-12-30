import type { JSX } from "@solidjs/web";
import { createSignal, createStore, createUniqueId, Show, snapshot, untrack } from "solid-js";

import type { StoreChatPreset } from "../../../api/types.gen";
import { isAdmin, useDeployment, useMe } from "../../../queries/account/settings";
import { Button } from "../../../ui/buttons/button";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { DialogFooter, Modal } from "../../../ui/layers/modal";
import { Group } from "../../../ui/rows/group";

/** Names a preset and says who may use it; `children` edit the rest of it. */
export function PresetForm(props: {
  title: string;
  hint?: string;
  preset: StoreChatPreset;
  /** Lets an administrator offer it to everyone rather than keep it. */
  offers?: boolean;
  /** Why a name can't be used. */
  refuse?: (name: string, everyone?: boolean) => string | undefined;
  open: boolean;
  onDone: () => void;
  onSave: (preset: StoreChatPreset, everyone: boolean) => Promise<unknown>;
  children?: (
    preset: StoreChatPreset,
    set: (patch: Partial<StoreChatPreset>) => void,
  ) => JSX.Element;
}) {
  const me = useMe();
  const deployment = useDeployment();
  const [preset, setPreset] = createStore<StoreChatPreset>(untrack(() => ({ ...props.preset })));
  const set = (patch: Partial<StoreChatPreset>) =>
    setPreset((p) => {
      Object.assign(p, patch);
    });
  const [everyone, setEveryone] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const offers = () =>
    !!props.offers && isAdmin(me) && deployment.isSuccess && !deployment.data.singleUser;
  const mayUncensor = () => !!me.data?.access.features?.uncensoredModels;
  const refused = () => props.refuse?.(preset.name.trim(), everyone());
  const form = createUniqueId();
  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    setPending(true);
    try {
      await props.onSave({ ...snapshot(preset), name: preset.name.trim() }, everyone());
      props.onDone();
    } catch {
      // The failure shows as a notice; the dialog stays for another try.
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      open={props.open}
      onOpenChange={(open) => !open && props.onDone()}
      title={props.title}
      size={props.children ? "xl" : "md"}
      footer={
        <DialogFooter>
          <Button variant="tertiary" onClick={() => props.onDone()}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={form}
            pending={pending()}
            disabled={!preset.name.trim() || !preset.model || !!refused()}
          >
            Save
          </Button>
        </DialogFooter>
      }
    >
      <form id={form} class="space-y-4" onSubmit={save}>
        <TextField
          label="Name"
          placeholder="Storyboard Helper"
          maxLength={60}
          value={preset.name}
          onChange={(name) => set({ name })}
          error={refused()}
        />
        <Show when={props.hint}>
          <p class="text-xs text-muted">{props.hint}</p>
        </Show>
        {untrack(() => props.children?.(preset, set))}
        <Show when={offers() || mayUncensor()}>
          <Group>
            <Show when={offers()}>
              <SwitchRow label="Offer to Everyone" checked={everyone()} onChange={setEveryone} />
            </Show>
            <Show when={mayUncensor()}>
              <SwitchRow
                label="Uncensored"
                hint="Shown only to accounts allowed uncensored models."
                checked={!!preset.uncensored}
                onChange={(uncensored) => set({ uncensored })}
              />
            </Show>
          </Group>
        </Show>
      </form>
    </Modal>
  );
}
