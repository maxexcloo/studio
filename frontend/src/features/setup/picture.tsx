import { onSettled, Show } from "solid-js";

import { useMediaModels } from "../../queries/models";
import { ErrorMessage } from "../../ui/error-message";
import { Group } from "../../ui/group";
import { Row } from "../../ui/row";
import { TextArea } from "../../ui/text-field";
import { composer, draft, switchKind, updateDraft } from "../composer/draft";
import { modelLabel } from "../composer/profile";
import { error, useGenerate } from "../composer/submit";
import { NothingYet } from "../gallery/nothing-yet";
import { Step, type StepProps } from "./step";

const SAMPLE = "A lighthouse on a rocky headland at dusk, warm light in its windows, calm sea";

/** The composer's own draft and run, so the picture starts here and Images shows it being made. */
export function PictureStep(props: StepProps) {
  const media = useMediaModels();
  const generate = useGenerate();
  onSettled(() => {
    switchKind("image");
    if (!composer.image.prompt) updateDraft({ prompt: SAMPLE });
  });
  const ready = () => media.loaded("image").length > 0;
  const run = async () => {
    // Its prompt goes as written, as there is nowhere here to review one Enhance rewrote.
    if (await generate.run(true)) await props.close("/images");
  };
  return (
    <Step
      title="Make a First Picture"
      hint="Describe it, and Images shows it as it is made."
      back={props.back}
      action={ready() ? "Generate" : "Done"}
      pending={generate.pending()}
      disabled={ready() && !draft().prompt.trim()}
      onAction={() => void (ready() ? run() : props.close("/images"))}
      onSkip={ready() ? () => void props.close("/images") : undefined}
    >
      <Show when={ready()} fallback={<NothingYet label="Image Models" />}>
        <TextArea
          label="Prompt"
          rows={4}
          placeholder="Describe an image…"
          value={draft().prompt}
          onChange={(prompt) => updateDraft({ prompt })}
        />
        <Show when={error()}>{(why) => <ErrorMessage>{why()}</ErrorMessage>}</Show>
        <Group>
          <Row label="Model">
            <span class="truncate text-sm text-muted">
              {generate.current() && modelLabel(generate.current()!, media.loaded("image"))}
            </span>
          </Row>
        </Group>
      </Show>
    </Step>
  );
}
