import type { StoreMedia } from "../../../api/types.gen";
import { useItemChoices } from "../../../app/items/item-choices";
import { useSubmit } from "../../../queries/jobs/jobs";
import { useCloudModels, useModels } from "../../../queries/models/models";
import { askedFor, shortened, stepped } from "../../composer/draft/prompt-steps";
import { OFF } from "../../composer/prompt/enhance";
import type { Fix } from "../dialogs/dialogs";
import { type Options } from "./item-jobs";
import { plain } from "./rerun";
import { softness } from "./softness";

/** Repairs the masked part of a picture on `model`, which takes a mask, as a new version of it; false when Studio refused it. */
export function useFix(options: Options) {
  const submit = useSubmit(),
    choices = useItemChoices(),
    cloud = useCloudModels(),
    models = useModels();
  return (m: StoreMedia, model: string, { prompt, mask, fault }: Fix) =>
    submit
      .mutate({
        kind: "image",
        model,
        provider: cloud.data?.some((c) => c.id === model) ? "cloud" : "radiance",
        parentId: m.id,
        action: "edit",
        fault,
        request: plain({
          prompt,
          mask,
          // Only a model whose card takes a feather gets one.
          feather: models.data?.find((x) => x.id === model)?.capabilities.feather
            ? softness(m)
            : undefined,
          // The words are the instruction the model needs, so nothing rewrites them.
          enhance: OFF,
          enhanceAddOns: [],
          history: stepped(
            {
              prompt: m.prompt,
              negative: m.settings.negative ?? "",
              history: askedFor(m.prompt, m.settings.negative),
            },
            { step: "fixed", detail: shortened(fault) },
            { prompt },
          ),
          references: [{ id: m.id, role: "reference" }],
          count: 1,
          loras: model === choices.editModel(m) ? choices.loras(m, "edit") : undefined,
        }),
      })
      .then(
        (j) => {
          options.onJob?.(j);
          return true;
        },
        () => false,
      );
}
