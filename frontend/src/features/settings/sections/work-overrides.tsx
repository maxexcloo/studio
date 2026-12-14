import { For } from "solid-js";

import {
  MAX_IMAGE_COUNT,
  type StoreWorkOverrides,
  type StoreWorkOverridesInput,
} from "../../../api/types.gen";
import { useModels } from "../../../queries/models";
import { Group } from "../../../ui/group";
import { Select } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { Row } from "../form";
import { LENGTHS, ModelSelect, withStudioDefault } from "./defaults";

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
      <Row label="Image Count" hint="0 keeps Studio's default.">
        <Stepper
          label="Image Count"
          value={props.value.imageCount ?? 0}
          min={0}
          max={MAX_IMAGE_COUNT}
          onChange={(imageCount) => props.onChange({ imageCount })}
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
