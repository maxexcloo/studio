import { Show } from "solid-js";

import { MAX_IMAGE_COUNT, type StoreWorkOverrides } from "../../../api/types.gen";
import { firstReady } from "../../../data/models";
import { localModel, modelName, useMediaModels, useModels } from "../../../queries/models";
import { useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { ModelSelect } from "../model-select";

type ModelKey = "imageModel" | "editModel" | "videoModel" | "textModel";
const COUNTS = [0, 1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];
const SECONDS = [0, 5, 8, 10, 15];
const seconds = (n: number) => `${n} Seconds`;
/** The choices, with a value set elsewhere (the API, an older choice) kept so the select shows it. */
const withCurrent = (list: number[], value?: number) =>
  value && !list.includes(value) ? [...list, value].sort((a, b) => a - b) : list;

/**
 * The counts and lengths new work starts with, under the same names for Studio and for one account.
 * An account's unset value follows Studio's; Studio's means one image and the model's own length.
 */
export function DefaultRows(props: {
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
  account?: boolean;
}) {
  const studio = useStudioDefaults();
  // 0 is unset, shown with what it comes to: an account follows Studio's value, and Studio's own
  // falls back to `studioUnset`.
  const unsetNumber = (
    studioValue: number | undefined,
    name: (n: number) => string,
    studioUnset: string,
    studioLabel: string,
  ) => (props.account ? `Default · ${studioValue ? name(studioValue) : studioUnset}` : studioLabel);
  return (
    <>
      <Row label="Image Count" hint="Images a run makes unless the composer sets a count." stack>
        <Select
          label="Image Count"
          value={String(props.value.imageCount ?? 0)}
          options={withCurrent(COUNTS, props.value.imageCount).map((n) => ({
            value: String(n),
            label: n
              ? String(n)
              : unsetNumber(studio.data?.imageCount, String, "1", "Automatic · 1"),
          }))}
          onChange={(v) => props.onChange({ imageCount: Number(v) })}
        />
      </Row>
      <Row
        label="Video Length"
        hint="How long a video runs unless the composer sets a length."
        stack
      >
        <Select
          label="Video Length"
          value={String(props.value.videoSeconds ?? 0)}
          options={withCurrent(SECONDS, props.value.videoSeconds).map((n) => ({
            value: String(n),
            label: n
              ? seconds(n)
              : unsetNumber(studio.data?.videoSeconds, seconds, "Model's Own", "Model's Own"),
          }))}
          onChange={(v) => props.onChange({ videoSeconds: Number(v) })}
        />
      </Row>
    </>
  );
}

/**
 * The models new work starts with. An account's unset model follows Studio's; Studio's means the
 * first ready model.
 */
export function ModelRows(props: {
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
  account?: boolean;
}) {
  const models = useModels();
  const media = useMediaModels();
  const studio = useStudioDefaults();
  const model = (
    key: ModelKey,
    label: string,
    kind: "image" | "video" | "chat",
    hint?: string,
    edit = false,
  ) => {
    // Image, edit and video models are Radiance's and the cloud's, as the composer lists them.
    const list = () =>
      (kind === "chat"
        ? (models.data ?? []).filter((m) => m.capabilities.kind === kind).map(localModel)
        : media.list(kind).filter((m) => !edit || m.caps.edit)
      ).toSorted((a, b) => a.name.localeCompare(b.name));
    const name = (id: string) =>
      list().find((m) => m.id === id)?.name ?? modelName(models.data, id);
    const studioModel = () => (props.account ? studio.data?.[key] : undefined);
    return (
      <Row label={label} hint={hint} stack>
        <ModelSelect
          label={label}
          models={list()}
          value={props.value[key] || undefined}
          unset={
            studioModel()
              ? `Default · ${name(studioModel()!)}`
              : // An image or a video starts on the first ready model; an edit's or a chat's depends on the work.
                ["Automatic", !edit && kind !== "chat" && firstReady(list())?.name]
                  .filter(Boolean)
                  .join(" · ")
          }
          onChange={(id) => props.onChange({ [key]: id ?? "" })}
        />
      </Row>
    );
  };
  return (
    <>
      {model("editModel", "Edit Model", "image", "Used for Edit, Recreate and masks.", true)}
      {model("imageModel", "Image Model", "image", "New images start on this model.")}
      {model("textModel", "Text Model", "chat", "Chats, prompt writing and captions.")}
      {model("videoModel", "Video Model", "video", "New videos and Animate start on this model.")}
    </>
  );
}

/** One account's own Defaults over Studio's, in its Settings or an administrator's for a person, whose models show here too. */
export const DefaultsGroup = (props: {
  title: string;
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
  models?: boolean;
}) => (
  <Group title={props.title}>
    <Show when={props.models}>
      <ModelRows account value={props.value} onChange={props.onChange} />
    </Show>
    <DefaultRows account value={props.value} onChange={props.onChange} />
  </Group>
);
