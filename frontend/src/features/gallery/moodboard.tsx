import { useNavigate } from "@solidjs/router";
import { useMutation } from "@tanstack/solid-query";
import { ScanSearch, WandSparkles } from "lucide";
import { createEffect, createSignal, lazy, Loading, Match, Show, Switch } from "solid-js";

import { api } from "../../api/client";
import type { ChatMoodboard, DreamProjectInput, StoreMedia } from "../../api/types.gen";
import { noop } from "../../queries/client";
import { useLoraTitle } from "../../queries/library";
import { useModelName } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { LoadingState } from "../../ui/empty";
import { ErrorMessage } from "../../ui/error-message";
import { Labelled } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { galleryToAdd, useAddSources } from "../browse/add-to-project";
import { composeDraft } from "../composer/draft";
import { aspectOf } from "../composer/profile";
import { ThumbStrip } from "../viewer/thumb-strip";
import { board, boarding, setBoarding } from "./dialogs";
import { useFindSimilar } from "./find-similar";

const ProjectForm = lazy(() =>
  import("../dream/project-form").then((m) => ({ default: m.ProjectForm })),
);

/** A board's draft for the composer: its new prompt with the model, shape and LoRAs behind the look. */
function compose(found: ChatMoodboard, prompt: string) {
  const [w, h] = (found.size ?? "").split("x").map(Number);
  composeDraft("image", {
    prompt,
    model: found.model,
    ...(w && h ? { size: found.size, aspect: aspectOf(w, h) } : {}),
    loras: (found.loras ?? []).map(({ name, strength }) => ({ name, strength, enabled: true })),
  });
}

/** Moodboard: the look a few selected images share, and what to do with it. */
export function Moodboard() {
  const navigate = useNavigate();
  const me = useMe();
  const modelName = useModelName();
  const loraTitle = useLoraTitle();
  const addSources = useAddSources();
  const findSimilar = useFindSimilar();
  const read = useMutation(() => ({
    mutationFn: (items: StoreMedia[]) =>
      api.request("POST /api/plugins/chat/assistant/moodboard", {
        body: { ids: items.map((m) => m.id) },
      }),
    meta: { inlineError: true },
  }));
  const [prompt, setPrompt] = createSignal(() => read.data?.prompt ?? "");
  const [project, setProject] = createSignal<DreamProjectInput>();
  createEffect(board, (items) => void (items.length && read.mutate(items).catch(noop)));
  const close = () => setBoarding(false);
  const recipe = (found: ChatMoodboard) =>
    [
      modelName(found.model),
      ...(found.loras ?? []).map((l) => `${loraTitle(l.name)} ${l.strength}`),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      <Sheet
        open={boarding()}
        onOpenChange={setBoarding}
        title={read.data?.name || "Moodboard"}
        placement="right"
        footer={
          <DialogFooter>
            <Button
              variant="tertiary"
              onClick={() =>
                findSimilar("image", board(), read.data?.name || "This Moodboard", close)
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
                  close();
                  setProject({
                    name: found.name,
                    enabled: true,
                    brief: {
                      description: found.brief,
                      styles: found.look,
                      loras: found.loras?.map((l) => l.name),
                    },
                    constraints: {},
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
                close();
                navigate("/create");
              }}
            >
              Open in Composer
            </Button>
          </DialogFooter>
        }
      >
        <div class="space-y-4">
          <div class="overflow-x-auto">
            <ThumbStrip ids={board().map((m) => m.id)} />
          </div>
          <Switch>
            <Match when={read.isPending}>
              <LoadingState label="Finding the look" />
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
      <Show when={project()}>
        {(draft) => (
          <Loading fallback={null}>
            <ProjectForm
              project={draft()}
              onClose={() => setProject(undefined)}
              onCreated={(p) => void addSources(p, galleryToAdd(board()))}
            />
          </Loading>
        )}
      </Show>
    </>
  );
}
