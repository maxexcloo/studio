import { useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import { ScanSearch, WandSparkles } from "lucide";
import { createSignal, Match, onSettled, Show, Switch } from "solid-js";

import { api } from "../../../api/client";
import type { AssistantMoodboard, StoreMedia } from "../../../api/types.gen";
import { openNewProject } from "../../../app/openers/new-project";
import { ThumbStrip } from "../../../app/viewer/strip-row";
import { afterPaint } from "../../../lib/screen/after-paint";
import { strengthFirst } from "../../../lib/values/format";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { noop } from "../../../queries/client/client";
import { useLoraTitle } from "../../../queries/library/library";
import { useModelName } from "../../../queries/models/models";
import { Button } from "../../../ui/buttons/button";
import { TextArea } from "../../../ui/fields/text-field";
import { DialogFooter } from "../../../ui/layers/modal";
import { Sheet } from "../../../ui/layers/sheet";
import { LoadingState } from "../../../ui/marks/empty";
import { ErrorMessage } from "../../../ui/marks/error-message";
import { Icon } from "../../../ui/marks/icon";
import { Labelled } from "../../../ui/rows/group";
import { composeDraft } from "../../composer/draft/draft";
import { aspectOf } from "../../models/profile";
import { galleryToAdd, useAddSources } from "../send/add-to-project";
import { useFindSimilar } from "../send/show-results";

/** A board's draft for the composer: its new prompt with the model, shape and LoRAs behind the look. */
function compose(found: AssistantMoodboard, prompt: string) {
  const [w, h] = (found.size ?? "").split("x").map(Number);
  composeDraft("image", {
    prompt,
    model: found.model,
    ...(w && h ? { size: found.size, aspect: aspectOf(w, h) } : {}),
    loras: (found.loras ?? []).map(({ name, strength }) => ({ name, strength, enabled: true })),
  });
}

/** Moodboard: the look a few selected images share, and what to do with it. */
export function Moodboard(props: { open: boolean; items: StoreMedia[]; onClose: () => void }) {
  const navigate = useNavigate();
  const me = useMe();
  const modelName = useModelName();
  const loraTitle = useLoraTitle();
  const addSources = useAddSources();
  const findSimilar = useFindSimilar();
  const read = useMutation(() => ({
    mutationFn: () =>
      api.request("POST /api/assistant/moodboard", {
        body: { ids: props.items.map((m) => m.id) },
      }),
    meta: { inlineError: true },
  }));
  const [prompt, setPrompt] = createSignal(() => read.data?.prompt ?? "");
  // Once it shows: a mutation under way holds back what was written with it, the opening included.
  onSettled(() => afterPaint(() => void read.mutate().catch(noop)));
  const recipe = (found: AssistantMoodboard) =>
    [
      modelName(found.model),
      ...(found.loras ?? []).map((l) => strengthFirst(loraTitle(l.name), l.strength)),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      <Sheet
        open={props.open}
        onOpenChange={(open) => !open && props.onClose()}
        title={read.data?.name || "Moodboard"}
        placement="right"
        footer={
          <DialogFooter>
            <Button
              variant="tertiary"
              onClick={() =>
                findSimilar(
                  "image",
                  props.items,
                  read.data?.name || "This Moodboard",
                  props.onClose,
                )
              }
            >
              <Icon of={ScanSearch} />
              Similar
            </Button>
            <Show when={hasPlugin(me, "dream")}>
              <Button
                variant="secondary"
                disabled={!read.data}
                onClick={() => {
                  const found = read.data!;
                  const { items } = props;
                  props.onClose();
                  openNewProject({
                    draft: {
                      name: found.name,
                      enabled: true,
                      brief: {
                        description: found.brief,
                        styles: found.look,
                        loras: found.loras?.map((l) => l.name),
                      },
                      constraints: {},
                    },
                    onCreated: (p) => void addSources(p, galleryToAdd(items)),
                  });
                }}
              >
                <Icon of={WandSparkles} />
                Dream From This…
              </Button>
            </Show>
            <Button
              disabled={!read.data || !prompt().trim()}
              onClick={() => {
                compose(read.data!, prompt().trim());
                props.onClose();
                navigate("/create");
              }}
            >
              Open in Composer
            </Button>
          </DialogFooter>
        }
      >
        <div class="space-y-4">
          <ThumbStrip ids={props.items.map((m) => m.id)} />
          <Switch>
            <Match when={read.isPending}>
              <LoadingState label="Finding the Look" />
            </Match>
            <Match when={read.error}>{(e) => <ErrorMessage>{e().message}</ErrorMessage>}</Match>
            <Match when={read.data}>
              {(found) => (
                <>
                  <Labelled label="What They Share">
                    <p class="text-sm">{found().brief}</p>
                    <p class="text-sm text-muted">{found().look}</p>
                  </Labelled>
                  <Show when={recipe(found())}>
                    {(made) => (
                      <Labelled label="Made With">
                        <p class="text-sm">{made()}</p>
                      </Labelled>
                    )}
                  </Show>
                  <TextArea label="New Prompt" value={prompt()} onChange={setPrompt} rows={5} />
                </>
              )}
            </Match>
          </Switch>
        </div>
      </Sheet>
    </>
  );
}
