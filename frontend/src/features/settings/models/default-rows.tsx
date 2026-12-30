import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

import { MAX_IMAGE_COUNT, type StoreWorkDefaults } from "../../../api/types.gen";
import { useStudioDefaults } from "../../../queries/account/settings";
import { ready } from "../../../queries/client/client";
import { useAutomaticTextModel } from "../../../queries/models/assistant";
import {
  type MediaModel,
  useMediaModels,
  useModelName,
  useUpscalers,
} from "../../../queries/models/models";
import { useModelClasses, type WorkOverrides } from "../../../queries/models/work";
import { Select } from "../../../ui/fields/select";
import { SwitchRow } from "../../../ui/fields/switch";
import { SPEEDS } from "../../../ui/menus/menu-items";
import { Group } from "../../../ui/rows/group";
import { Row } from "../../../ui/rows/row";
import { useChatModelLists } from "../../models/chat-model-options";
import { ModelSelect } from "../../models/model-select";

const COUNTS = [0, 1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];
const SECONDS = [0, 5, 8, 10, 15];
const seconds = (n: number) => `${n} Seconds`;
/** The choices, with a value set elsewhere (the API, an older choice) kept so the select shows it. */
const withCurrent = (list: number[], value?: number) =>
  value && !list.includes(value) ? [...list, value].sort((a, b) => a - b) : list;

type NumberProps = {
  value: { imageCount?: number; videoSeconds?: number };
  onChange: (patch: { imageCount?: number; videoSeconds?: number }) => void;
  /** An account's own, which names Studio's where it sets one. */
  account?: boolean;
};

// 0 is unset, shown with what it comes to: an account's is `Default` where Studio sets a value, and
// otherwise `Automatic`, as Studio's own is.
const unset = (studio: number | undefined, name: (n: number) => string, automatic: string) =>
  studio ? `Default · ${name(studio)}` : automatic;

/** How many images a run makes. */
export function ImageCountRow(props: NumberProps) {
  const studio = useStudioDefaults();
  return (
    <Row
      label="Image Count"
      hint="Images a run makes unless the composer sets a count."
      stack
      onDefault={props.value.imageCount ? () => props.onChange({ imageCount: 0 }) : undefined}
    >
      <Select
        hideLabel
        label="Image Count"
        value={String(props.value.imageCount ?? 0)}
        options={withCurrent(COUNTS, props.value.imageCount).map((n) => ({
          value: String(n),
          label: n
            ? String(n)
            : unset(props.account ? studio.data?.imageCount : 0, String, "Automatic · 1"),
        }))}
        onChange={(v) => props.onChange({ imageCount: Number(v) })}
      />
    </Row>
  );
}

/** How long a video runs. */
export function VideoLengthRow(props: NumberProps) {
  const studio = useStudioDefaults();
  return (
    <Row
      label="Video Length"
      hint="How long a video runs unless the composer sets a length."
      stack
      onDefault={props.value.videoSeconds ? () => props.onChange({ videoSeconds: 0 }) : undefined}
    >
      <Select
        hideLabel
        label="Video Length"
        value={String(props.value.videoSeconds ?? 0)}
        options={withCurrent(SECONDS, props.value.videoSeconds).map((n) => ({
          value: String(n),
          label: n
            ? seconds(n)
            : unset(
                props.account ? studio.data?.videoSeconds : 0,
                seconds,
                "Automatic · Model's Own",
              ),
        }))}
        onChange={(v) => props.onChange({ videoSeconds: Number(v) })}
      />
    </Row>
  );
}

type AccountProps = {
  value: WorkOverrides;
  onChange: (patch: WorkOverrides) => void;
  /** The signed-in account's own, whose presets only it can choose. */
  own?: boolean;
  /** Whether the account may use uncensored models. */
  uncensored?: boolean;
  /** Extra image rows placed right after Image Model so image settings stay grouped A–Z. */
  afterImages?: JSX.Element;
};

/**
 * What an account's new work starts with, A–Z: a model for each kind of work, the counts and
 * lengths. An unset one follows Administration › Models, and names what that comes to; Image, Edit
 * and Video Model may also be Fast or Quality, whose models Studio chooses.
 */
export function AccountRows(props: AccountProps) {
  const media = useMediaModels();
  const studio = useStudioDefaults();
  const classes = useModelClasses();
  const chat = useChatModelLists();
  const automatic = useAutomaticTextModel();
  const upscalers = useUpscalers();
  const engines = () => ready(upscalers) ?? [];
  const texts = () => {
    const models = [...chat.local(), ...chat.cloud()];
    return [...models, ...chat.presets(models, props.own)];
  };
  // An unset image or video starts on Fast, or on Quality where nothing is fast.
  const start = (kind: "image" | "video") => classes.rows(kind)[0]?.comesTo;
  const chosen = (key: keyof StoreWorkDefaults) => !!studio.data?.[key];
  return (
    <>
      <ModelRow
        {...props}
        name="editModel"
        label="Edit Model"
        hint="Edits start on this model."
        models={media.known("image").filter((m) => m.caps.edit)}
        classes={classes.rows("edit")}
      />
      <ImageCountRow account value={props.value} onChange={props.onChange} />
      <ModelRow
        {...props}
        name="imageModel"
        label="Image Model"
        hint="New images start on this model, Fast as ~1K drafts."
        models={media.known("image")}
        classes={classes.rows("image")}
        comesTo={start("image")}
        studio={chosen("imageModelFast")}
      />
      {props.afterImages}
      <Show when={props.uncensored}>
        <SwitchRow
          label="Prefer Uncensored"
          hint="A default model gives way to its uncensored version, where Library names one."
          checked={!!props.value.preferUncensored}
          onChange={(preferUncensored) => props.onChange({ preferUncensored })}
        />
      </Show>
      <ModelRow
        {...props}
        name="textModel"
        label="Text Model"
        hint="New chats and prompt writing start on this model."
        models={texts()}
        comesTo={ready(automatic)}
        studio={chosen("textModel")}
      />
      <Show when={engines().length > 1}>
        <Row
          label="Upscale Model"
          hint="Upscales run on this model."
          stack
          onDefault={
            props.value.upscaleEngine ? () => props.onChange({ upscaleEngine: "" }) : undefined
          }
        >
          <Select
            hideLabel
            label="Upscale Model"
            value={props.value.upscaleEngine ?? ""}
            options={[
              { value: "", label: `Automatic · ${engines()[0]!.name}` },
              ...engines().map((e) => ({ value: e.id, label: e.name })),
            ]}
            onChange={(upscaleEngine) => props.onChange({ upscaleEngine })}
          />
        </Row>
      </Show>
      <VideoLengthRow account value={props.value} onChange={props.onChange} />
      <ModelRow
        {...props}
        name="videoModel"
        label="Video Model"
        hint="New videos and Animate start on this model."
        models={media.known("video")}
        classes={classes.rows("video")}
        comesTo={start("video")}
        studio={chosen("videoModelFast")}
      />
    </>
  );
}

/** One default model's row. Unset, it names the model it comes to: Studio's default, else its best ready one. */
function ModelRow(
  props: AccountProps & {
    name: "editModel" | "imageModel" | "textModel" | "videoModel";
    label: string;
    hint: string;
    models: MediaModel[];
    classes?: MediaModel[];
    comesTo?: string;
    /** Administration › Models chose it. */
    studio?: boolean;
  },
) {
  const modelName = useModelName();
  const name = (id: string) =>
    props.models.find((m) => m.id === id)?.name ?? SPEEDS[id] ?? modelName(id);
  const unset = () => {
    const how = props.studio ? "Default" : "Automatic";
    const model = props.comesTo && name(props.comesTo);
    // A gateway's router, named Auto, chooses by the work itself, so it names no model.
    return model && model !== "Auto" ? `${how} · ${model}` : how;
  };
  return (
    <Row
      label={props.label}
      hint={props.hint}
      stack
      onDefault={props.value[props.name] ? () => props.onChange({ [props.name]: "" }) : undefined}
    >
      <ModelSelect
        label={props.label}
        models={props.models}
        classes={props.classes}
        value={props.value[props.name] || undefined}
        unset={unset()}
        onChange={(id) => props.onChange({ [props.name]: id ?? "" })}
      />
    </Row>
  );
}

/** A person's own defaults over Studio's, as an administrator sets them. */
export const DefaultsGroup = (props: AccountProps & { title: string }) => (
  <Group title={props.title}>
    <AccountRows value={props.value} uncensored={props.uncensored} onChange={props.onChange} />
  </Group>
);
