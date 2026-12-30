import { Show } from "solid-js";

import { modelState } from "../../../data/models/models";
import { whole } from "../../../lib/values/format";
import { useLibraryModels } from "../../../queries/library";
import { KINDS, useModels, type Model } from "../../../queries/models";
import { Labelled } from "../../../ui/rows/group";
import { Facts } from "../../../ui/rows/row";

const yes = (v: unknown) => (v ? "Yes" : "No");

/** What Radiance's card says of a model, read-only above the defaults Studio keeps. */
export function ModelCard(props: { id: string }) {
  const models = useModels();
  const cards = useLibraryModels();
  const model = () => models.data?.find((m) => m.id === props.id);
  const context = () =>
    (cards.data ?? [])
      .map((row) => row.model as unknown as { id: string; max_model_len?: number })
      .find((c) => c.id === props.id)?.max_model_len;
  const rows = (m: Model): [string, string | undefined][] => {
    const c = m.capabilities;
    const steps = c.fixedSteps || c.defaultSteps;
    const length = c.length;
    return [
      ["Type", KINDS[c.kind]],
      ["Status", modelState(m.state)[0]],
      ...((c.kind === "image"
        ? [
            ["Edit", yes(c.edit)],
            ["References", c.references ? String(c.references) : undefined],
            ["Steps", steps ? `${steps}${c.fixedSteps ? " (Fixed)" : ""}` : undefined],
            ["Guidance", c.guidance ? String(c.guidance) : "None"],
            ["Negative Prompt", yes(c.negative)],
            ["Transparent", c.transparent ? "Yes" : undefined],
          ]
        : c.kind === "video"
          ? [
              [
                "Length",
                length?.fps
                  ? `${(length.minFrames / length.fps).toFixed(1)}–${(length.maxFrames / length.fps).toFixed(1)} s at ${Math.round(length.fps)} fps`
                  : undefined,
              ],
              ["Start Frame", yes(c.startFrame)],
            ]
          : c.kind === "chat"
            ? [
                ["Reads Images", yes(c.vision)],
                ["Context", context() ? `${whole(context()!)} Tokens` : undefined],
              ]
            : []) as [string, string | undefined][]),
    ];
  };
  return (
    <Show when={model()}>
      {(m) => (
        <Labelled label="Radiance">
          <dl class="divide-y divide-separator">
            <Facts rows={rows(m())} />
          </dl>
        </Labelled>
      )}
    </Show>
  );
}
