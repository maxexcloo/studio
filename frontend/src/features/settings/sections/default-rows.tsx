import { MAX_IMAGE_COUNT, type StoreWorkOverrides } from "../../../api/types.gen";
import { modelName, useModels } from "../../../queries/models";
import { useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Select } from "../../../ui/select";
import { Stepper } from "../../../ui/stepper";
import { Row } from "../form";

type ModelKey = "imageModel" | "editModel" | "videoModel" | "textModel";
const NONE = "unset";

/**
 * The defaults new work starts with, under the same names for Studio and for one account. An
 * account's unset value follows Studio's; Studio's means the first ready model, the default count
 * and the model's own length.
 */
export function DefaultRows(props: {
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
  account?: boolean;
}) {
  const models = useModels();
  const studio = useStudioDefaults();
  const unset = (key: ModelKey) => {
    if (!props.account) return "Default (First Ready)";
    const id = studio.data?.[key];
    return id ? `Studio Default (${modelName(models.data, id)})` : "Studio Default";
  };
  const zero = (label: string) => (props.account ? "Studio Default" : label);
  const model = (key: ModelKey, label: string, kind: string, hint?: string, edit = false) => (
    <Row label={label} hint={hint} stack>
      <Select
        class="w-56 max-md:w-44"
        label={label}
        value={props.value[key] || NONE}
        options={[
          { value: NONE, label: unset(key) },
          ...(models.data ?? [])
            .filter((m) => m.capabilities.kind === kind && (!edit || m.capabilities.edit))
            .map((m) => ({ value: m.id, label: m.name })),
        ]}
        onChange={(id) => props.onChange({ [key]: id === NONE ? "" : id })}
      />
    </Row>
  );
  return (
    <>
      {model("imageModel", "Image Model", "image")}
      <Row
        label="Image Count"
        hint={props.account ? "0 keeps Studio's default." : "Images a run makes; 0 makes one."}
      >
        <Stepper
          label="Image Count"
          value={props.value.imageCount ?? 0}
          min={0}
          max={MAX_IMAGE_COUNT}
          onChange={(imageCount) => props.onChange({ imageCount })}
        />
      </Row>
      {model("editModel", "Edit Model", "image", "Edit, Recreate and masks use it.", true)}
      {model("videoModel", "Video Model", "video")}
      <Row label="Video Length" stack>
        <Select
          class="w-40"
          label="Video Length"
          value={String(props.value.videoSeconds ?? 0)}
          options={[0, 5, 8, 10, 15].map((n) => ({
            value: String(n),
            label: n ? `${n} seconds` : zero("Auto"),
          }))}
          onChange={(v) => props.onChange({ videoSeconds: Number(v) })}
        />
      </Row>
      {model("textModel", "Text Model", "chat", "Chats, prompt writing and captions.")}
    </>
  );
}

/** One account's own Defaults over Studio's, in its Settings or an administrator's for a person. */
export const DefaultsGroup = (props: {
  title: string;
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
}) => (
  <Group title={props.title}>
    <DefaultRows account value={props.value} onChange={props.onChange} />
  </Group>
);
