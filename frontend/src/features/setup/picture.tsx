import { onSettled, Show } from "solid-js";

import { hasPlugin, useMe } from "../../queries/account/settings";
import { useMediaModels } from "../../queries/models/models";
import { useModelClasses } from "../../queries/models/work";
import { TextArea } from "../../ui/fields/text-field";
import { ErrorMessage } from "../../ui/marks/error-message";
import { Group } from "../../ui/rows/group";
import { Row } from "../../ui/rows/row";
import { composer, draft, switchKind, updateDraft } from "../composer/draft/draft";
import { error, useGenerate } from "../composer/submit/submit";
import { NothingYet } from "../gallery/grid/nothing-yet";
import { ModelSelect } from "../models/model-select";
import { Step, type StepProps } from "./step";

const SAMPLE = "A lighthouse on a rocky headland at dusk, warm light in its windows, calm sea";

const TITLE = "Make a First Picture";
const HINT =
  "Describe a picture and choose any ready image model. Studio opens Images so you can watch it generate.";

/** Without an image model, as while Radiance isn't answering, there is nothing to make yet. */
export function PictureStep(props: StepProps) {
  const media = useMediaModels();
  return (
    <Show
      when={media.loaded("image").length > 0}
      fallback={
        <Step
          title={TITLE}
          hint="Connect Radiance with at least one image model to test generation here — you can head straight to Images now."
          direction={props.direction}
          back={props.back}
          action="Done"
          onAction={() => void props.close("/images")}
        >
          <NothingYet label="Image Models" />
        </Step>
      }
    >
      <FirstPicture {...props} />
    </Show>
  );
}

/** The composer's own draft and run, so the picture starts here and Images shows it being made. */
function FirstPicture(props: StepProps) {
  const me = useMe();
  const media = useMediaModels(),
    classes = useModelClasses();
  const generate = useGenerate();
  onSettled(() => {
    switchKind("image");
    if (!composer.image.prompt) updateDraft({ prompt: SAMPLE });
  });
  const models = () => media.loaded("image");
  const selectedModel = () => draft().model || generate.current()?.id;
  const run = async () => {
    // Its prompt goes as written, as there is nowhere here to review one Enhance rewrote.
    if (await generate.run(true)) await props.close("/images");
  };
  return (
    <Step
      title={TITLE}
      hint={HINT}
      direction={props.direction}
      back={props.back}
      action="Generate"
      pending={generate.pending()}
      disabled={!draft().prompt.trim()}
      onAction={() => void run()}
      onSkip={() => void props.close("/images")}
    >
      <TextArea
        label="Prompt"
        rows={4}
        placeholder="Describe an image…"
        value={draft().prompt}
        onChange={(prompt) => updateDraft({ prompt })}
      />
      <Show when={error()}>{(why) => <ErrorMessage>{why()}</ErrorMessage>}</Show>
      <Group>
        <Row
          label="Model"
          hint={
            hasPlugin(me, "cloud")
              ? "Pick any ready local or cloud image model."
              : "Pick any ready image model."
          }
          stack
        >
          <ModelSelect
            label="Model"
            models={models()}
            classes={classes.rows("image")}
            value={selectedModel()}
            unset="Automatic"
            onChange={(id) => updateDraft({ model: id ?? "" })}
          />
        </Row>
      </Group>
    </Step>
  );
}
