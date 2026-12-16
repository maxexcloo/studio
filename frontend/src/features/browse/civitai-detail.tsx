import { Bookmark, BookmarkCheck, Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { useCivitaiBookmark, useCivitaiInstall, useCivitaiModel } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";

/** A model's page: versions, trigger words, licence, samples and Add to Library. */
export function CivitaiModel(props: {
  id?: number;
  /** The name the listing already shows, titling the sheet while the model loads. */
  name?: string;
  saved: boolean;
  onClose: () => void;
  /** Lists the chosen version's images. */
  onImages: (version: { id: number; name: string }) => void;
}) {
  const model = useCivitaiModel(() => props.id),
    data = () => (model.isSuccess ? model.data : undefined),
    install = useCivitaiInstall(),
    bookmark = useCivitaiBookmark();
  const [version, setVersion] = createSignal("");
  const current = () =>
    data()?.modelVersions?.find((v) => v.name === version()) ?? data()?.modelVersions?.[0];
  const licence = () =>
    [
      data()?.allowCommercialUse ? "Commercial use" : "No commercial use",
      data()?.allowDerivatives ? "derivatives allowed" : "no derivatives",
      data()?.allowNoCredit ? "no credit needed" : "credit the creator",
    ].join(" · ");
  return (
    <Sheet
      open={props.id !== undefined}
      onOpenChange={(o) => {
        if (!o) {
          setVersion("");
          props.onClose();
        }
      }}
      title={data()?.name ?? props.name ?? "Model"}
      placement="right"
      tall
    >
      <Show
        when={data()}
        fallback={
          <div class="flex justify-center py-16">
            <Spinner />
          </div>
        }
      >
        {(m) => (
          <div class="flex flex-col gap-4 pb-4 text-sm">
            <p class="text-muted">
              {m().type === "LORA" ? "LoRA" : m().type} by {m().creator?.username}
            </p>
            <div class="flex flex-wrap items-end gap-2">
              <Select
                label="Version"
                class="w-36"
                value={current()?.name ?? ""}
                options={(m().modelVersions ?? []).map((v) => v.name)}
                onChange={setVersion}
              />
              <Button
                disabled={current()?.imported || install.isPending}
                onClick={() => install.mutate(current()!.id)}
              >
                {current()?.imported ? (
                  "In Library"
                ) : install.isPending ? (
                  <Spinner />
                ) : (
                  "Add to Library"
                )}
              </Button>
              <Button
                variant="secondary"
                onClick={() => props.onImages({ id: current()!.id, name: current()!.name })}
              >
                Images
              </Button>
              <Button
                variant="tertiary"
                label={props.saved ? "Remove Bookmark" : "Bookmark"}
                onClick={() => bookmark.mutate({ id: m().id, on: !props.saved })}
              >
                <Icon of={props.saved ? BookmarkCheck : Bookmark} />
              </Button>
            </div>
            <Show when={install.data}>
              <p class="text-muted">
                Downloading {install.data!.name}; Library › Files shows its progress.
              </p>
            </Show>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt class="text-muted">Base</dt>
              <dd>{current()?.baseModel}</dd>
              <dt class="text-muted">Licence</dt>
              <dd>{licence()}</dd>
              <dt class="text-muted">Mature</dt>
              <dd>{m().nsfw ? "Yes" : "No"}</dd>
              <Show when={m().stats}>
                {(st) => (
                  <>
                    <dt class="text-muted">Downloads</dt>
                    <dd>{st().downloadCount.toLocaleString("en-AU")}</dd>
                    <dt class="text-muted">Likes</dt>
                    <dd>{st().thumbsUpCount.toLocaleString("en-AU")}</dd>
                    <Show when={st().ratingCount}>
                      <dt class="text-muted">Rating</dt>
                      <dd>
                        {st().rating.toFixed(1)} from {count(st().ratingCount, "rating")}
                      </dd>
                    </Show>
                  </>
                )}
              </Show>
              <Show when={current()?.trainedWords?.length}>
                <dt class="text-muted">Triggers</dt>
                <dd class="flex flex-wrap gap-1">
                  <For each={current()!.trainedWords}>
                    {(w) => (
                      <Chip onClick={() => copy(w)}>
                        {w}
                        <Icon of={Copy} class="size-3" />
                      </Chip>
                    )}
                  </For>
                </dd>
              </Show>
            </dl>
            <p class="text-muted">{m().description}</p>
            <div class="grid grid-cols-2 gap-2">
              <For each={current()?.images ?? m().modelVersions?.[0]?.images}>
                {(i) => (
                  <img
                    src={i.thumbnail}
                    alt=""
                    loading="lazy"
                    style={{ "aspect-ratio": `${i.width} / ${i.height}` }}
                    class="w-full rounded-md bg-default object-cover"
                  />
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
