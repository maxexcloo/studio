import { Show } from "solid-js";

import { MAX_IMAGE_COUNT, type StoreWorkOverrides } from "../../../api/types.gen";
import { firstReady } from "../../../data/models";
import { useChatFamily, useChatModels, useTextModel } from "../../../queries/chat";
import { type MediaModel, modelName, useMediaModels, useModels } from "../../../queries/models";
import { hasPlugin, useMe, usePreferences, useStudioDefaults } from "../../../queries/settings";
import { Group } from "../../../ui/group";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { ModelSelect } from "../model-select";

type ModelKey = "imageModel" | "videoModel" | "textModel";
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

type ModelProps = {
  value: StoreWorkOverrides;
  onChange: (patch: StoreWorkOverrides) => void;
  account?: boolean;
};

/** One default model's row. Unset, it names the model it comes to: Studio's default for an account, else `automatic`. */
function ModelRow(
  props: ModelProps & {
    name: ModelKey;
    label: string;
    hint: string;
    models: MediaModel[];
    automatic?: string;
  },
) {
  const models = useModels();
  const studio = useStudioDefaults();
  const unset = () => {
    const studioModel = props.account && studio.data?.[props.name];
    if (studioModel) return `Default · ${name(studioModel)}`;
    return props.automatic ? `Automatic · ${name(props.automatic)}` : "Automatic";
  };
  const name = (id: string) =>
    props.models.find((m) => m.id === id)?.name ?? modelName(models.data, id);
  return (
    <Row label={props.label} hint={props.hint} stack>
      <ModelSelect
        label={props.label}
        models={props.models.toSorted((a, b) => a.name.localeCompare(b.name))}
        value={props.value[props.name] || undefined}
        unset={unset()}
        onChange={(id) => props.onChange({ [props.name]: id ?? "" })}
      />
    </Row>
  );
}

/** The text model's row, of the models Chat lists: Radiance's, and the cloud's while Cloud runs. */
function TextModelRow(props: ModelProps) {
  const models = useModels();
  const chat = useChatModels();
  const family = useChatFamily();
  const text = useTextModel();
  const preferences = usePreferences();
  const list = () =>
    (chat.data ?? [])
      .filter((m) => !m.member)
      .map((m): MediaModel => ({
        id: m.id,
        name: m.name,
        state: m.cloud ? "resident" : (models.data?.find((x) => x.id === m.id)?.state ?? ""),
        cloud: m.cloud,
        family: family(m),
        caps: { kind: "chat" },
      }));
  return (
    <ModelRow
      {...props}
      name="textModel"
      label="Text Model"
      hint="New chats and prompt writing start on this model."
      models={list()}
      // The text model in use is this account's, so it names Studio's only while the account has none.
      automatic={props.account || !preferences.data?.textModel ? text.data : undefined}
    />
  );
}

/**
 * The models new work starts with, Radiance's and the cloud's as the composer lists them. Edits
 * have no row: the Edit menu keeps its own model.
 */
export function ModelRows(props: ModelProps) {
  const me = useMe();
  const media = useMediaModels();
  return (
    <>
      <ModelRow
        {...props}
        name="imageModel"
        label="Image Model"
        hint="New images start on this model."
        models={media.list("image")}
        automatic={firstReady(media.list("image"))?.id}
      />
      <Show when={hasPlugin(me, "chat")}>
        <TextModelRow {...props} />
      </Show>
      <ModelRow
        {...props}
        name="videoModel"
        label="Video Model"
        hint="New videos and Animate start on this model."
        models={media.list("video")}
        automatic={firstReady(media.list("video"))?.id}
      />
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
