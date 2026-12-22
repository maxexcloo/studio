import { Bookmark, ExternalLink, Images, Library, ListPlus } from "lucide";
import { createEffect, createSignal, For, Show } from "solid-js";

import type { CivitaiItem, CivitaiModelFile } from "../../api/types.gen";
import { civitaiQueries } from "../../data/plugins/civitai/queries";
import { bytes, count, dayLabel } from "../../lib/format";
import { useCivitaiModel, useCivitaiSavedMedia } from "../../queries/browse";
import { queryClient, ready, reportError } from "../../queries/client";
import { isAdmin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Chip } from "../../ui/chips";
import { CopyButton } from "../../ui/copy-button";
import { DetailSection } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Progress } from "../../ui/progress";
import { Facts, Row } from "../../ui/row";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { toast } from "../../ui/toast";
import { useInstalls, type Handoff } from "./civitai-actions";
import { InstallButton, useInstall } from "./civitai-install";
import { civitaiPage, civitaiVersion } from "./civitai-link";
import { openLists, useSaved } from "./civitai-lists";
import type { Mine } from "./civitai-mine";
import { installable, showOnly, typeName } from "./civitai-options";
import { PromptMark, Sample } from "./civitai-tiles";
import { InlineGallery } from "./inline-gallery";
import { Pending } from "./pending";

const scan = (f: CivitaiModelFile) =>
  f.pickleScanResult === "Danger" || f.virusScanResult === "Danger"
    ? "Flagged by scan"
    : f.pickleScanResult === "Success" && f.virusScanResult === "Success"
      ? "Scanned"
      : "Not scanned";

/** A model to open, at one of its versions if named. */
export type Opened = { id: number; name: string; version?: number };

/**
 * A model's page: its version and whether this Studio runs it, Install, its samples, trigger words,
 * facts in plain words and description. Its files' names and hashes show only with Library's Files &
 * Variants on.
 */
export function CivitaiModel(props: {
  open?: Opened;
  mine: Mine;
  handoff: Handoff;
  onClose: () => void;
  /** Opens the version's samples in the viewer. */
  onSamples: (items: () => CivitaiItem[], at: number) => void;
}) {
  const model = useCivitaiModel(() => props.open?.id),
    saved = useSaved(),
    me = useMe(),
    installs = useInstalls();
  const data = () => {
    const m = ready(model);
    return m?.id === props.open?.id ? m : undefined;
  };
  const [version, setVersion] = createSignal<number>();
  createEffect(
    () => props.open,
    (opened) => void setVersion(opened?.version),
  );
  const versions = () => data()?.modelVersions ?? [];
  const current = () => civitaiVersion(versions(), props.mine.takers, version());
  const file = () => current()?.files?.find((f) => f.install);
  const install = useInstall(() => current()?.id);
  const ref = () => ({ kind: "model" as const, id: data()!.id, name: data()!.name });
  const takers = () => props.mine.takers(current()?.baseModel ?? "").map((t) => t.name);
  const entry = () => props.mine.lora(current()?.libraryId);
  /** Another version of the same base model that is installed, which an update replaces. */
  const older = () =>
    versions().find(
      (v) =>
        v.id !== current()?.id &&
        v.baseModel === current()?.baseModel &&
        props.mine.lora(v.libraryId)?.installed,
    )?.libraryId;
  const outdated = () => !!older();
  const runs = () => {
    const served = props.mine.served(data()!.id);
    if (served) return `Running here as ${served}`;
    if (installable(data()!.type))
      return takers().length
        ? `Works with ${new Set(takers()).size > 2 ? count(new Set(takers()).size, "model") : [...new Set(takers())].join(" & ")}`
        : "No model here runs it";
    return "Studio installs LoRAs only";
  };
  /** A version this Studio already has, as its tiles say it. */
  const inLibrary = (v: { libraryId?: string; imported: boolean }) =>
    props.mine.lora(v.libraryId)?.installed ? "Installed" : v.imported && "In Library";
  const sampleList = () => current()?.images ?? [];
  // The first sample's shape holds the box, so paging and loading move nothing.
  const shape = () => {
    const first = sampleList()[0];
    return Math.min(2, Math.max(0.75, (first && first.width / first.height) || 1));
  };
  const samples = () => sampleList().flatMap((i) => (i.id ? [i.id] : []));
  // Read with the page, so a sample opens with how it was made.
  const full = useCivitaiSavedMedia(samples);
  const openSample = async (id: number) => {
    const read = await queryClient
      .fetchQuery(civitaiQueries.savedMedia(samples()))
      .catch(reportError);
    if (!read) return;
    const at = read.findIndex((i) => i.id === id);
    if (at < 0) return void toast.error("This sample is no longer on Civitai");
    props.onSamples(() => ready(full) ?? read, at);
  };
  const leave = (patch: Parameters<typeof showOnly>[0]) => {
    showOnly(patch);
    props.onClose();
  };
  return (
    <Sheet
      open={!!props.open}
      onOpenChange={(o) => !o && props.onClose()}
      title={data()?.name ?? props.open?.name ?? "Model"}
      placement="right"
      tall
      actions={
        <Show when={data()}>
          <Button
            variant="ghost"
            label={saved.of(ref()) ? "Saved" : "Save"}
            aria-pressed={saved.of(ref()) ? "true" : "false"}
            onClick={() => saved.toggle(ref())}
          >
            <Icon of={Bookmark} class={{ "fill-current": !!saved.of(ref()) }} />
          </Button>
          <Button variant="ghost" label="Save to List" onClick={() => openLists([ref()])}>
            <Icon of={ListPlus} />
          </Button>
          <Button
            variant="ghost"
            label="Open on Civitai"
            onClick={() => open(civitaiPage(data()!.source!, data()!.nsfw), "_blank", "noreferrer")}
          >
            <Icon of={ExternalLink} />
          </Button>
        </Show>
      }
    >
      <Show when={data()} fallback={<Pending what="the model" query={model} />}>
        {(m) => (
          <div class="flex flex-col gap-3 pb-4 text-sm">
            <div class="flex items-center gap-2">
              <Select
                label="Version"
                class="min-w-0 flex-1"
                value={String(current()?.id ?? "")}
                options={versions().map((v) => ({
                  value: String(v.id),
                  label: [v.name, v.baseModel, inLibrary(v)].filter(Boolean).join(" · "),
                }))}
                onChange={(v) => setVersion(Number(v))}
              />
              <Show
                when={entry()?.installed && current()?.libraryId}
                fallback={
                  <Show
                    when={
                      installable(m().type) && installs() && !current()?.earlyAccess && current()
                    }
                  >
                    {(v) => (
                      <InstallButton
                        version={v().id}
                        replaces={older()}
                        label={outdated() ? "Update" : "Install"}
                      />
                    )}
                  </Show>
                }
              >
                {(id) => (
                  <Button
                    variant="secondary"
                    class="shrink-0"
                    onClick={() => props.handoff.inLibrary(id())}
                  >
                    <Icon of={Library} />
                    Show in Library
                  </Button>
                )}
              </Show>
            </div>
            <Show when={install.download()}>
              {(d) => (
                <div class="space-y-1">
                  <Show when={d().state === "downloading"}>
                    <Progress value={install.percent()} label={`Downloading ${m().name}`} />
                  </Show>
                  <p class={["text-xs tabular-nums", d().error ? "text-danger" : "text-muted"]}>
                    {d().error ??
                      (d().state === "done"
                        ? "Downloaded. Adding to Library…"
                        : `${bytes(d().received)} of ${bytes(d().total ?? 0)}`)}
                  </p>
                </div>
              )}
            </Show>
            <p class="text-muted">
              {[typeName(m().type), runs(), outdated() && "An older version is installed"]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <Show when={current()?.images?.length}>
              <div
                class="relative max-h-[60svh] shrink-0 overflow-hidden rounded-tile bg-default"
                style={{ "aspect-ratio": String(shape()) }}
              >
                <InlineGallery
                  slides={sampleList().map((i) => ({
                    key: `sample:${i.url}`,
                    kind: i.type === "video" ? "video" : "image",
                    video: i.type === "video" ? { file: i.url, poster: i.thumbnail } : undefined,
                  }))}
                  onOpen={(at) => sampleList()[at]?.id && void openSample(sampleList()[at]!.id)}
                >
                  {(at) => (
                    <>
                      <Sample
                        thumbnail={sampleList()[at()]?.thumbnail}
                        url={sampleList()[at()]?.url}
                        still={sampleList()[at()]?.type !== "video"}
                      />
                      <Show
                        when={
                          sampleList()[at()]?.hasPositivePrompt &&
                          sampleList()[at()]?.type !== "video"
                        }
                      >
                        <span class="absolute right-(--tile-inset) bottom-(--tile-inset)">
                          <PromptMark />
                        </span>
                      </Show>
                    </>
                  )}
                </InlineGallery>
              </div>
            </Show>
            <Button
              variant="secondary"
              onClick={() =>
                leave({
                  tab: "images",
                  version: { id: current()!.id, name: `${m().name} ${current()!.name}` },
                })
              }
            >
              <Icon of={Images} />
              More Images
            </Button>
            <Show when={current()?.trainedWords?.length}>
              <DetailSection
                title="Trigger Words"
                copy={{ text: current()!.trainedWords!.join(", "), label: "Copy Trigger Words" }}
              >
                <div class="flex flex-wrap gap-2">
                  <For each={current()!.trainedWords}>
                    {(w) => (
                      <CopyButton
                        text={w}
                        label={w}
                        variant="secondary"
                        class="h-auto! max-w-full min-w-0 py-1.5 text-left whitespace-normal"
                      >
                        <span class="min-w-0 break-words">{w}</span>
                      </CopyButton>
                    )}
                  </For>
                </div>
              </DetailSection>
            </Show>
            <div class="tabular-nums">
              <Facts
                rows={[
                  ["Base Model", current()?.baseModel],
                  [
                    "File",
                    file() &&
                      [file()!.metadata.format, bytes(file()!.sizeKB * 1024), scan(file()!)]
                        .filter(Boolean)
                        .join(" · "),
                  ],
                  ["Licence", m().licence ?? "No restrictions listed"],
                  [
                    "Published",
                    current()?.publishedAt && dayLabel(Date.parse(current()!.publishedAt!)),
                  ],
                  ["Downloads", m().stats?.downloadCount.toLocaleString("en-AU")],
                  ["Likes", m().stats?.thumbsUpCount.toLocaleString("en-AU")],
                ]}
              />
              <Show when={m().creator}>
                {(c) => (
                  <Row dense label="Creator">
                    <Chip onClick={() => leave({ tab: "models", creator: c().username })}>
                      {c().username}
                    </Chip>
                  </Row>
                )}
              </Show>
            </div>
            <Show when={isAdmin(me) && current()?.files?.length}>
              <DetailSection title="Files">
                <Facts
                  rows={current()!.files!.map((f) => [
                    bytes(f.sizeKB * 1024),
                    [f.name, f.hashes.SHA256].filter(Boolean).join(" · "),
                  ])}
                />
              </DetailSection>
            </Show>
            <Show when={m().tags?.length}>
              <DetailSection title="Tags">
                <div class="flex flex-wrap gap-2">
                  <For each={m().tags} keyed={(t) => t}>
                    {(t) => <Chip onClick={() => leave({ tab: "models", tag: t() })}>{t()}</Chip>}
                  </For>
                </div>
              </DetailSection>
            </Show>
            <Show when={m().description}>
              <DetailSection title="Description">
                <p class="break-words whitespace-pre-line text-muted">{m().description}</p>
              </DetailSection>
            </Show>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
