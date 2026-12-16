import { Bookmark, BookmarkCheck, Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { copy } from "../../lib/clipboard";
import { count } from "../../lib/format";
import { useCivitaiBookmark, useCivitaiInstall, useCivitaiModel } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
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
            <div>
              <Row dense label="Base">
                {current()?.baseModel}
              </Row>
              <Row dense label="Licence">
                {licence()}
              </Row>
              <Row dense label="Mature">
                {m().nsfw ? "Yes" : "No"}
              </Row>
              <Show when={m().stats}>
                {(st) => (
                  <>
                    <Row dense label="Downloads">
                      {st().downloadCount.toLocaleString("en-AU")}
                    </Row>
                    <Row dense label="Likes">
                      {st().thumbsUpCount.toLocaleString("en-AU")}
                    </Row>
                    <Show when={st().ratingCount}>
                      <Row dense label="Rating">
                        {st().rating.toFixed(1)} from {count(st().ratingCount, "rating")}
                      </Row>
                    </Show>
                  </>
                )}
              </Show>
              <Show when={current()?.trainedWords?.length}>
                <Row dense label="Triggers">
                  <div class="flex flex-wrap justify-end gap-1">
                    <For each={current()!.trainedWords}>
                      {(w) => (
                        <Chip onClick={() => copy(w)}>
                          {w}
                          <Icon of={Copy} class="size-3" />
                        </Chip>
                      )}
                    </For>
                  </div>
                </Row>
              </Show>
            </div>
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
