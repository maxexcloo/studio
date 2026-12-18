import { Bookmark, BookmarkCheck, Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { CivitaiModelFile } from "../../api/types.gen";
import { copy } from "../../lib/clipboard";
import { bytes, count } from "../../lib/format";
import { useCivitaiBookmark, useCivitaiInstall, useCivitaiModel } from "../../queries/browse";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { DetailSection } from "../../ui/detail-section";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Facts, Row } from "../../ui/row";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { useFilesShown } from "../library/parts";
import { typeName } from "./civitai-options";
import { Thumb } from "./civitai-tiles";

// Studio adds LoRAs from Civitai; Radiance serves its own converted checkpoints.
const addable = (type: string) => ["LORA", "LoCon"].includes(type);
// The file Studio adds: the primary one, else the first.
const weights = (files: CivitaiModelFile[] = []) => files.find((f) => f.primary) ?? files[0];

/**
 * A model's page: its version, Add to Library, its facts in plain words, trigger words, description
 * and pictures. Its files, names and hashes show only with Library's Files & Variants on.
 */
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
    bookmark = useCivitaiBookmark(),
    filesShown = useFilesShown();
  const [version, setVersion] = createSignal("");
  const current = () =>
    data()?.modelVersions?.find((v) => v.name === version()) ?? data()?.modelVersions?.[0];
  const facts = () => {
    const m = data()!,
      size = weights(current()?.files)?.sizeKB,
      stats = m.stats;
    return [
      ["Type", typeName(m.type)],
      ["Base Model", current()?.baseModel],
      ["Size", size && bytes(size * 1024)],
      ["Creator", m.creator?.username],
      [
        "Licence",
        [
          m.allowCommercialUse ? "Commercial use" : "No commercial use",
          m.allowDerivatives ? "derivatives allowed" : "no derivatives",
          m.allowNoCredit ? "no credit needed" : "credit the creator",
        ].join(" · "),
      ],
      ["Downloads", stats?.downloadCount.toLocaleString("en-AU")],
      ["Likes", stats?.thumbsUpCount.toLocaleString("en-AU")],
      [
        "Rating",
        stats?.ratingCount &&
          `${stats.rating.toFixed(1)} from ${count(stats.ratingCount, "rating")}`,
      ],
    ] as const;
  };
  return (
    <Sheet
      open={props.id !== undefined}
      onOpenChange={(o) => {
        if (!o) {
          setVersion("");
          install.reset();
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
            <div class="flex flex-wrap gap-2">
              <Show when={current()?.imported || addable(m().type)}>
                <Button
                  disabled={current()?.imported || install.isPending || !!install.data}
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
              </Show>
              <Button
                variant="secondary"
                onClick={() => props.onImages({ id: current()!.id, name: current()!.name })}
              >
                Images
              </Button>
              <Button
                variant="secondary"
                label={props.saved ? "Remove Bookmark" : "Bookmark"}
                onClick={() => bookmark.mutate({ id: m().id, on: !props.saved })}
              >
                <Icon of={props.saved ? BookmarkCheck : Bookmark} />
              </Button>
            </div>
            <Show when={install.data}>
              <p class="text-muted">Downloading; it joins Library when it finishes.</p>
            </Show>
            <div class="tabular-nums">
              <Row dense label="Version">
                <Select
                  label="Version"
                  class="w-48"
                  value={current()?.name ?? ""}
                  options={(m().modelVersions ?? []).map((v) => v.name)}
                  onChange={setVersion}
                />
              </Row>
              <Facts rows={facts()} />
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
            <Show when={filesShown() && current()?.files?.length}>
              <DetailSection title="Files">
                <Facts
                  rows={current()!.files!.map((f) => [
                    bytes(f.sizeKB * 1024),
                    [f.name, f.hashes.SHA256].filter(Boolean).join(" · "),
                  ])}
                />
              </DetailSection>
            </Show>
            <Show when={m().description}>
              <p class="text-muted">{m().description}</p>
            </Show>
            <div class="grid grid-cols-3 gap-1.5">
              <For each={current()?.images}>
                {(i) => (
                  <div class="aspect-square overflow-hidden rounded-md bg-default">
                    <Thumb src={i.thumbnail} />
                  </div>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
