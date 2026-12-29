import type { JSX } from "@solidjs/web";
import { For, Show, untrack } from "solid-js";

import { MAX_IMAGE_COUNT } from "../../../api/types.gen";
import { firstReady } from "../../../data/models";
import { useAutomaticTextModel } from "../../../queries/assistant";
import { ready } from "../../../queries/client";
import {
  type MediaModel,
  useMediaModels,
  useModelName,
  useModelSpeeds,
} from "../../../queries/models";
import { useStudioDefaults } from "../../../queries/settings";
import {
  classKey,
  MODEL_KEYS,
  uncensoredKey,
  useModelClasses,
  type WorkModelKey,
  type WorkOverrides,
} from "../../../queries/work";
import { Group } from "../../../ui/group";
import { SPEEDS } from "../../../ui/menu-items";
import { Row } from "../../../ui/row";
import { Select } from "../../../ui/select";
import { ModelSelect } from "../model-select";
import { useChatModelLists } from "./config-choices";

type ModelKey = "editModel" | WorkModelKey | ReturnType<typeof uncensoredKey<WorkModelKey>>;
const COUNTS = [0, 1, 2, 3, 4, 8, 16, 32, MAX_IMAGE_COUNT];
const SECONDS = [0, 5, 8, 10, 15];
const seconds = (n: number) => `${n} Seconds`;
/** The choices, with a value set elsewhere (the API, an older choice) kept so the select shows it. */
const withCurrent = (list: number[], value?: number) =>
  value && !list.includes(value) ? [...list, value].sort((a, b) => a - b) : list;

type ModelProps = {
  value: WorkOverrides;
  onChange: (patch: WorkOverrides) => void;
  account?: boolean;
  /** The signed-in account's own, whose presets only it can choose. */
  own?: boolean;
  /** Leaves out the counts and lengths. */
  modelsOnly?: boolean;
  /** Extra image rows placed right after Image Model so image settings stay grouped A–Z. */
  afterImages?: JSX.Element;
};

/** What these rows come to: an account's own over Studio's, or Studio's alone; the uncensored ones only with `uncensored`. */
function useChosen(props: ModelProps, uncensored = false) {
  const studio = useStudioDefaults();
  return (): WorkOverrides => {
    const own = Object.entries(props.value).filter(([, v]) => v);
    const all = { ...(props.account ? studio.data : {}), ...Object.fromEntries(own) };
    return uncensored
      ? all
      : { ...all, ...Object.fromEntries(MODEL_KEYS.map((key) => [uncensoredKey(key), ""])) };
  };
}

/**
 * What new work starts with, A–Z, under the same names for Studio and for one account: the
 * models, Radiance's and the cloud's as the composer lists them, and the counts and lengths. An
 * account's unset value follows Studio's; Studio's means Fast for images, the first ready video
 * model, one image and the model's own length. Image, Edit and Video Model may be Fast or Quality, which the rows of those
 * names choose a model for. Only an account has an Edit Model, which Automatic picks to suit each picture.
 */
export function DefaultRows(props: ModelProps) {
  const media = useMediaModels();
  const studio = useStudioDefaults();
  const classes = useModelClasses();
  const chosen = useChosen(props);
  // 0 is unset, shown with what it comes to: an account's is `Default` where Studio sets a value,
  // and otherwise `Automatic`, as Studio's own and the model rows are.
  const unsetNumber = (
    studioValue: number | undefined,
    name: (n: number) => string,
    studioLabel: string,
  ) => (props.account && studioValue ? `Default · ${name(studioValue)}` : studioLabel);
  return (
    <>
      <Show when={props.account && !props.modelsOnly}>
        <ModelRow
          {...props}
          name="editModel"
          label="Edit Model"
          hint="Edits start on this model."
          models={media.known("image").filter((m) => m.caps.edit)}
          classes={classes.rows("edit", chosen())}
        />
      </Show>
      <Show when={!props.modelsOnly}>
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
              label: n ? String(n) : unsetNumber(studio.data?.imageCount, String, "Automatic · 1"),
            }))}
            onChange={(v) => props.onChange({ imageCount: Number(v) })}
          />
        </Row>
      </Show>
      <ModelRow
        {...props}
        name="imageModel"
        label="Image Model"
        hint="New images start on this model: Fast as ~1K drafts, others at full size."
        models={media.known("image")}
        classes={classes.rows("image", chosen())}
        automatic={
          classes.rows("image", chosen())[0]?.comesTo ?? firstReady(media.known("image"))?.id
        }
      />
      <ClassRows {...props} kind="image" />
      {props.afterImages}
      <TextModelRow {...props} />
      <Show when={!props.modelsOnly}>
        <Row
          label="Video Length"
          hint="How long a video runs unless the composer sets a length."
          stack
          onDefault={
            props.value.videoSeconds ? () => props.onChange({ videoSeconds: 0 }) : undefined
          }
        >
          <Select
            hideLabel
            label="Video Length"
            value={String(props.value.videoSeconds ?? 0)}
            options={withCurrent(SECONDS, props.value.videoSeconds).map((n) => ({
              value: String(n),
              label: n
                ? seconds(n)
                : unsetNumber(studio.data?.videoSeconds, seconds, "Automatic · Model's Own"),
            }))}
            onChange={(v) => props.onChange({ videoSeconds: Number(v) })}
          />
        </Row>
      </Show>
      <ModelRow
        {...props}
        name="videoModel"
        label="Video Model"
        hint="New videos and Animate start on this model."
        models={media.known("video")}
        classes={classes.rows("video", chosen())}
        automatic={firstReady(media.known("video"))?.id}
      />
      <ClassRows {...props} kind="video" />
    </>
  );
}

/**
 * The uncensored models that go before the defaults above, A–Z under the same names, for an account
 * that may use them. Unset, each names what stands in: Studio's uncensored one for an account, else
 * the standard default.
 */
function UncensoredRows(props: ModelProps) {
  const media = useMediaModels();
  const classes = useModelClasses();
  const chosen = useChosen(props, true);
  return (
    <>
      <ModelRow
        {...props}
        name="imageModelUncensored"
        label="Image Model"
        hint="New images try this before the standard Image Model."
        models={media.known("image")}
        classes={classes.rows("image", chosen())}
        automatic={chosen().imageModel || "fast"}
      />
      <ClassRows {...props} kind="image" uncensored />
      <TextModelRow {...props} uncensored />
      <ModelRow
        {...props}
        name="videoModelUncensored"
        label="Video Model"
        hint="New videos and Animate try this before the standard Video Model."
        models={media.known("video")}
        classes={classes.rows("video", chosen())}
        automatic={chosen().videoModel || firstReady(media.known("video"))?.id}
      />
      <ClassRows {...props} kind="video" uncensored />
    </>
  );
}

/** The box of the uncensored defaults, beside the standard ones; shown only where they may be used. */
export const UncensoredGroup = (props: ModelProps) => (
  <Group title="Uncensored">
    <UncensoredRows {...props} />
  </Group>
);

/** The models Fast and Quality come to for an output; without a choice Studio picks one that is ready. */
function ClassRows(props: ModelProps & { kind: "image" | "video"; uncensored?: boolean }) {
  const media = useMediaModels(),
    speeds = useModelSpeeds();
  const chosen = useChosen(props);
  return (
    <Show when={!props.modelsOnly}>
      <For each={Object.keys(SPEEDS)}>
        {(speed) => {
          const name = SPEEDS[speed]!;
          const standard = classKey(
            untrack(() => props.kind),
            speed,
          );
          const key = untrack(() => props.uncensored) ? uncensoredKey(standard) : standard;
          const automatic = () =>
            (props.uncensored && chosen()[standard]) || ready(speeds)?.[props.kind]?.[speed];
          return (
            <ModelRow
              {...props}
              name={key}
              label={`${props.kind === "video" ? "Video" : "Image"} Model: ${name}`}
              hint={
                props.uncensored
                  ? `${name} ${props.kind}s try this before the standard ${name} model.`
                  : `${name} ${props.kind}s run on this model.`
              }
              models={media
                .known(props.kind)
                .filter((m) => m.cloud || m.caps.speed === speed || m.id === props.value[key])}
              automatic={automatic()}
              none={!!ready(speeds) && !automatic()}
            />
          );
        }}
      </For>
    </Show>
  );
}

/** One default model's row. Unset, it names the model it comes to: Studio's default for an account, else `automatic`. */
function ModelRow(
  props: ModelProps & {
    name: ModelKey;
    label: string;
    hint: string;
    models: MediaModel[];
    classes?: MediaModel[];
    automatic?: string;
    /** Nothing stands in while unset, as for Fast without a fast model. */
    none?: boolean;
  },
) {
  const modelName = useModelName();
  const studio = useStudioDefaults();
  const studioModel = () =>
    (props.account && props.name !== "editModel" && studio.data?.[props.name]) || "";
  const uncensored = () => props.name.endsWith("Uncensored");
  // Studio's uncensored model goes before even the account's own standard one, which reads as a
  // mistake unless its row says so.
  const hint = () =>
    uncensored() && studioModel()
      ? `${props.hint} Studio's does too until one is chosen here.`
      : props.hint;
  const unset = () => {
    const chosen = studioModel();
    if (chosen) return line("Default", name(chosen));
    if (props.none) return "None";
    const model = props.automatic && name(props.automatic);
    // A gateway's router, named Auto, chooses by the work itself, so it names no model.
    return line("Automatic", model === "Auto" ? undefined : model);
  };
  const line = (how: string, model?: string) => (model ? `${how} · ${model}` : how);
  const name = (id: string) =>
    [...(props.classes ?? []), ...props.models].find((m) => m.id === id)?.name ??
    SPEEDS[id] ??
    modelName(id);
  return (
    <Row
      label={props.label}
      hint={hint()}
      stack
      onDefault={props.value[props.name] ? () => props.onChange({ [props.name]: "" }) : undefined}
    >
      <ModelSelect
        label={uncensored() ? `Uncensored ${props.label}` : props.label}
        models={props.models}
        classes={props.classes}
        value={props.value[props.name] || undefined}
        unset={unset()}
        onChange={(id) => props.onChange({ [props.name]: id ?? "" })}
      />
    </Row>
  );
}

/** The text model's row, of the text models: Radiance's, the cloud's while Cloud runs, and their presets. */
function TextModelRow(props: ModelProps & { uncensored?: boolean }) {
  const chat = useChatModelLists();
  const chosen = useChosen(props);
  const automatic = useAutomaticTextModel();
  const models = () => [...chat.local(), ...chat.cloud()];
  return (
    <ModelRow
      {...props}
      name={props.uncensored ? "textModelUncensored" : "textModel"}
      label="Text Model"
      hint={
        props.uncensored
          ? "New chats and prompt writing try this before the standard Text Model."
          : "New chats and prompt writing start on this model."
      }
      models={[...models(), ...chat.presets(models(), props.own)]}
      automatic={(props.uncensored && chosen().textModel) || ready(automatic)}
    />
  );
}

/** A person's own defaults over Studio's, as an administrator sets them. */
export const DefaultsGroup = (props: {
  title: string;
  value: WorkOverrides;
  onChange: (patch: WorkOverrides) => void;
}) => (
  <Group title={props.title}>
    <DefaultRows account value={props.value} onChange={props.onChange} />
  </Group>
);
