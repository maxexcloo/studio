import { For, Show } from "solid-js";

import type {
  StoreAdminAccount,
  StoreWorkOverrides,
  StoreWorkOverridesInput,
} from "../../../api/types.gen";
import { useAccountWork } from "../../../queries/admin";
import { useModels } from "../../../queries/models";
import { Modal } from "../../../ui/modal";
import { Select } from "../../../ui/select";
import { Group, Row } from "../form";
import { COUNTS, LENGTHS, ModelSelect, withStudioDefault } from "./defaults";

const MODELS = {
  imageModel: { label: "Image", kind: "image", edit: false, hint: undefined },
  editModel: { label: "Edit", kind: "image", edit: true, hint: "Edit, Recreate and masks use it." },
  videoModel: { label: "Video", kind: "video", edit: false, hint: undefined },
  textModel: {
    label: "Text",
    kind: "chat",
    edit: false,
    hint: "Chats, prompt writing and captions.",
  },
} as const;
type ModelKey = keyof typeof MODELS;

/** An account's own Defaults, over Studio's: its own Settings or an administrator's for a person. */
export function DefaultsGroup(props: {
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverridesInput) => void;
}) {
  const models = useModels();
  const of = (kind: string, edit = false) =>
    (models.data ?? []).filter(
      (m) => m.capabilities.kind === kind && (!edit || m.capabilities.edit),
    );
  return (
    <Group title="Defaults">
      <For each={Object.entries(MODELS)}>
        {([key, m]) => (
          <Row label={m.label} hint={m.hint} stack>
            <ModelSelect
              label={`${m.label} Model`}
              unset="Studio Default"
              value={props.value[key as ModelKey] ?? ""}
              models={of(m.kind, m.edit)}
              onChange={(id) => props.onChange({ [key]: id })}
            />
          </Row>
        )}
      </For>
      <Row label="Image Count" stack>
        <Select
          class="w-40"
          label="Image Count"
          value={String(props.value.imageCount ?? 0)}
          options={withStudioDefault(COUNTS)}
          onChange={(v) => props.onChange({ imageCount: Number(v) })}
        />
      </Row>
      <Row label="Video Length" stack>
        <Select
          class="w-40"
          label="Video Length"
          value={String(props.value.videoSeconds ?? 0)}
          options={withStudioDefault(LENGTHS)}
          onChange={(v) => props.onChange({ videoSeconds: Number(v) })}
        />
      </Row>
    </Group>
  );
}

/** One person's Defaults, over Studio's; each change saves at once. */
export function AccountDefaults(props: { account: StoreAdminAccount; onClose: () => void }) {
  const { work, save } = useAccountWork(() => props.account.id);
  return (
    <Modal open onOpenChange={props.onClose} title={`${props.account.name}'s Defaults`} size="md">
      <div class="px-6 pb-5">
        <Show when={work.data}>
          {(value) => <DefaultsGroup value={value()} onChange={(patch) => save.mutate(patch)} />}
        </Show>
      </div>
    </Modal>
  );
}
